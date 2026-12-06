import { confirmedByPods } from '../crew/agentPods';
import { NEXT_STEPS } from '../definitions';
import * as vscode from 'vscode';
import { connect, type Connection } from '../connection';
import { CREW_LABEL, toAgent } from '../crew/details';
import type { DeployCommands } from '../deploy/commands';
import { pickChannel } from '../deploy/commands';
import { isDeployable, type DeployChannel, type DeployRequest } from '../deploy/deployer';
import { channelOptions, existingCrew, ownershipWarnings, releaseOf, type TargetState } from '../deploy/plan';
import { readTarget } from '../deploy/target';
import type { FitnessCommands } from '../fitness/commands';
import { sleep as abortableSleep } from '../gitops/follow';
import { listCrews, type CrewSummary } from '../k8s/crews';
import { chooseMoot } from '../moot/choose';
import { confirmDeploy, mootNameIn } from '../deploy/confirmDeploy';
import { crewTitle } from '../crew/displayName';
import type { CrewLinter } from '../lint/linter';
import { identify } from '../source/identity';
import { behindUpstream, staleMessage } from '../source/staleCheckout';
import { listKind } from '../source/live';
import type { Exec } from '../source/render';
import { sourceOf, type SourceEntry, type SourceService } from '../source/service';
import { confirmModal } from '../views/confirm';
import type { DeploymentNode, SourceNode, SourceTreeProvider } from '../views/sourceTree';
import { waitUntilReady, type CrewReadiness, type WaitOutcome } from './ready';
import { showError } from '../views/notify';
import { pickSource } from '../views/pickSource';
import { stateFrom, stateText, type CrewState, type LoopMemory, type LoopStates } from './state';
import { said } from '../views/said';

/** The chat, as the inner loop uses it: ask a crew, or ask its last question again. */
export interface ChatActions {
  ask(crew: CrewSummary): Promise<void>;
  reaskLast(crew: CrewSummary): Promise<void>;
}

export interface DevLoopDeps {
  sources: Pick<SourceTreeProvider, 'entries' | 'known' | 'loadDeployments' | 'refresh'>;
  service: Pick<SourceService, 'kinds'>;
  deploy: Pick<DeployCommands, 'apply'>;
  fitness: Pick<FitnessCommands, 'runFitness'>;
  linter: Pick<CrewLinter, 'lintCommand' | 'lintOnSave'>;
  memory: LoopMemory;
  states: LoopStates;
  chat: ChatActions;
  /** Shows a live crew in the Moots view. */
  revealLive: (crew: CrewSummary) => Promise<void>;
  exec: Exec;
  connectTo?: () => Connection;
  /** How the readiness wait pauses between reads; tests pass a quick one. */
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
}

/** A command's argument: a Crew Sources node, a file, or nothing (the active editor's crew). */
export type LoopTarget = SourceNode | vscode.Uri | undefined;

type Deployable = SourceEntry & { crewName: string };

/** The next steps the status bar offers, by what the loop knows about the crew. */
export type ActionId = 'deploy' | 'redeploy' | 'ask' | 'fitness' | 'reveal' | 'lint' | 'namespace' | 'refresh';

const NEXT: Record<CrewState['kind'], ActionId[]> = {
  'not-deployed': ['deploy', 'lint', 'namespace'],
  changed: ['redeploy', 'lint', 'ask', 'fitness', 'namespace'],
  'in-sync': ['ask', 'fitness', 'reveal', 'lint', 'namespace'],
  unknown: ['refresh', 'deploy', 'lint', 'namespace'],
};

const LABELS: Record<ActionId, string> = {
  deploy: '$(cloud-upload) Deploy to a Moot...',
  redeploy: '$(sync) Redeploy',
  ask: '$(comment-discussion) Ask',
  fitness: '$(beaker) Run Fitness',
  reveal: '$(eye) Show in the Moots view',
  lint: '$(checklist) Lint',
  namespace: '$(edit) Change the Moot Redeploy Uses...',
  refresh: '$(refresh) Check the state again',
};

export function nextActions(state: CrewState): ActionId[] {
  return NEXT[state.kind];
}

const ASK = 'Ask';
const RUN = 'Run Fitness';
const REASK = 'Re-ask last question';
const RERUN = 'Rerun fitness';
const DEPLOY = 'Deploy to a Moot...';

/**
 * The inner loop: deploy a source to a namespace, redeploy it there with one click, wait until the
 * crew is ready, and ask it or run its fitness; on save, lint the crew and mark it
 * changed since deploy; redeploy, then ask again or rerun fitness. It never touches git.
 */
export class DevLoop {
  private readonly connectTo: () => Connection;

  constructor(private readonly deps: DevLoopDeps) {
    this.connectTo = deps.connectTo ?? (() => connect());
  }

  /** The source a command acts on: the node's, the file's, the active editor's, or the one the developer picks. */
  async entryFor(target?: LoopTarget): Promise<SourceEntry | undefined> {
    if (target && 'entry' in target) return target.entry;
    const entries = await this.deps.sources.entries();
    const file = target instanceof vscode.Uri ? target.fsPath : vscode.window.activeTextEditor?.document.uri.fsPath;
    const found = file ? sourceOf(entries, file) : undefined;
    return found ?? pickSource(entries, 'Which crew source?', 'No crew charts or bundles in this workspace');
  }

  /**
   * Deploys to a namespace the developer picks (the last one, else `crew-<name>`, is
   * offered), remembers it for Redeploy, and waits until the crew is ready. A crew already
   * deployed may go to another namespace too; each deployment shows under its source.
   */
  deployToNamespace(target?: LoopTarget): Promise<void> {
    return this.shipTo(target, (entry, last, connection) => askMoot(entry, connection, last), true);
  }

  /** Deploys to the Moot the caller names, such as the Moot a Moot's own Deploy a Crew Source Here acts on, without asking which. */
  deployToMoot(target: LoopTarget | undefined, namespace: string): Promise<void> {
    return this.shipTo(target, async () => namespace, true);
  }

  /** Redeploys to the namespace the source was last deployed to from here (asked when there is none) and waits until the crew is ready. */
  redeploy(target?: LoopTarget): Promise<void> {
    return this.shipTo(target, async (entry, last, connection) => last ?? (await askMoot(entry, connection)));
  }

  /**
   * Deploys the target's source to the namespace `pick` settles on, given the one Redeploy goes to; none stops.
   * `chooseChannel` makes the channel a step of the deploy (Deploy to Moot); a Redeploy keeps the source's own channel.
   */
  private async shipTo(target: LoopTarget | undefined, pick: (entry: Deployable, last: string | undefined, connection: Connection) => Promise<string | undefined>, chooseChannel = false): Promise<void> {
    const entry = deployable(await this.entryFor(target));
    if (!entry) return;
    // One cluster for the whole deploy: the one the pick names, whatever the context becomes while a question is open.
    const connection = this.connectTo();
    const namespace = await pick(entry, this.deps.memory.redeployNamespace(entry.source.root), connection);
    if (!namespace) return;
    await this.ship(connection, entry, namespace, chooseChannel);
  }

  /** Lints the source's chart and every object it renders; findings go to the Problems panel. */
  async lint(target?: LoopTarget): Promise<void> {
    const entry = await this.entryFor(target);
    if (entry) await this.deps.linter.lintCommand(entry);
  }

  /** Opens the chat with the source's deployment (the one Redeploy goes to). */
  async ask(target?: LoopTarget): Promise<void> {
    const entry = deployable(await this.entryFor(target));
    const node = entry && (await this.deploymentOf(entry));
    if (node) await this.deps.chat.ask(node.deployment.crew);
  }

  /** The target source's deployment Redeploy goes to, or undefined after saying why there is none. */
  async redeployTargetOf(target?: LoopTarget): Promise<DeploymentNode | undefined> {
    const entry = deployable(await this.entryFor(target));
    return entry && this.deploymentOf(entry);
  }

  /** Runs a fitness definition against the source's deployment; `rerun` starts the last one again without asking. */
  async runFitness(target?: LoopTarget, rerun = false): Promise<void> {
    const entry = deployable(await this.entryFor(target));
    const node = entry && (await this.deploymentOf(entry));
    if (!entry || !node) return;
    const root = entry.source.root;
    const started = await this.deps.fitness.runFitness(node, rerun ? this.deps.memory.lastFitness(root) : undefined);
    if (started) await this.deps.memory.setLastFitness(root, started);
  }

  /** The status bar's menu: the next steps for the crew in its current state. */
  async actions(target?: LoopTarget): Promise<void> {
    const entry = deployable(await this.entryFor(target));
    if (!entry) return;
    const state = this.deps.states.get(entry.source.root) ?? (await this.refreshState(entry));
    const choice = await vscode.window.showQuickPick(
      nextActions(state).map((id) => ({ label: LABELS[id], description: NEXT_STEPS[id], id })),
      { placeHolder: `${entry.crewName}: ${stateText(state)}` },
    );
    if (choice) await this.run(choice.id, entry, state);
  }

  private run(id: ActionId, entry: Deployable, state: CrewState): Promise<void> {
    const node: SourceNode = { kind: 'source', entry };
    const handlers: Record<ActionId, () => Promise<unknown>> = {
      deploy: () => this.deployToNamespace(node),
      redeploy: () => this.redeploy(node),
      ask: () => this.ask(node),
      fitness: () => this.runFitness(node),
      reveal: () => ('deployment' in state ? this.deps.revealLive(state.deployment.deployment.crew) : Promise.resolve()),
      lint: () => this.lint(node),
      namespace: () => this.changeNamespace(entry),
      refresh: () => this.refreshState(entry),
    };
    return handlers[id]().then(() => undefined);
  }

  /** Reads the source's deployments and drift again and records where it stands. */
  async refreshState(entry: SourceEntry): Promise<CrewState> {
    const nodes = await this.deps.sources.loadDeployments(entry);
    const state = stateFrom(nodes, this.deps.memory.redeployNamespace(entry.source.root));
    this.deps.states.set(entry.source.root, state);
    return state;
  }

  /** A crew file was saved: mark the crew changed since deploy, then lint it and check its drift once saves settle. */
  onSaved(file: string): void {
    const entry = sourceOf(this.deps.sources.known, file);
    if (!entry?.crewName) return;
    this.deps.states.markChanged(entry.source.root);
    this.deps.linter.lintOnSave(entry, () => {
      this.deps.sources.refresh();
      void this.refreshState(entry);
    });
  }

  private async changeNamespace(entry: Deployable): Promise<void> {
    const namespace = await askMoot(entry, this.connectTo(), this.deps.memory.redeployNamespace(entry.source.root));
    if (!namespace) return;
    await this.deps.memory.setRedeployNamespace(entry.source.root, namespace);
    await this.refreshState(entry);
  }

  /** The source's deployment Redeploy goes to, or a message saying why there is none. */
  private async deploymentOf(entry: Deployable): Promise<DeploymentNode | undefined> {
    const state = await this.refreshState(entry);
    if ('deployment' in state) return state.deployment;
    if (state.kind === 'unknown') {
      void vscode.window.showErrorMessage(`CrewForge cannot tell where ${entry.crewName} is deployed: ${state.reason}`);
      return undefined;
    }
    void vscode.window.showInformationMessage(`${entry.crewName} is not deployed in ${this.connectTo().context}. Deploy it to a Moot first.`, DEPLOY).then((choice) => {
      if (choice === DEPLOY) void this.deployToNamespace({ kind: 'source', entry });
    });
    return undefined;
  }

  private async ship(connection: Connection, entry: Deployable, namespace: string, chooseChannel = false): Promise<void> {
    const target = await readTarget(connection.client, namespace);
    const request = await this.request(entry, target, chooseChannel, connection);
    if (!request) return;
    await this.deps.memory.setRedeployNamespace(entry.source.root, namespace);
    const redeploy = existingCrew(target, entry.crewName) !== undefined;
    try {
      await this.deps.deploy.apply(connection, request, false);
    } finally {
      await this.refreshState(entry);
    }
    const where = await placeOf(connection, entry, namespace);
    const result = await this.waitForCrew(connection, namespace, entry.crewName, where);
    await this.refreshState(entry);
    await this.report(entry, where, result, redeploy);
  }

  /** The deploy request, after checking the namespace can take this crew and confirming anything to confirm. */
  private async request(entry: Deployable, target: TargetState, chooseChannel: boolean, connection: Connection): Promise<DeployRequest | undefined> {
    const channel = await this.channelFor(entry, target, chooseChannel);
    if (!channel) return undefined;
    // A deploy ends in one question naming the crew, the Moot, the cluster and the channel, asked after both are chosen; a Redeploy goes where it went before.
    if (chooseChannel && !(await confirmDeploy(connection, entry.crewName, target.namespace, channel))) return undefined;
    const identity = await identify(entry.source, this.deps.exec);
    const behind = await behindUpstream(this.deps.exec, entry.source.root);
    const warnings = [...(behind ? [staleMessage(entry.source.label, behind)] : []), ...ownershipWarnings(identity, entry.crewName, target)];
    if (warnings.length && !(await confirmModal(warnings.join('\n\n'), 'Deploy anyway'))) return undefined;
    return { entry, identity, namespace: target.namespace, channel, release: releaseOf(target, entry.crewName) };
  }

  /**
   * The channel to deploy through. In Deploy to Moot it is a step: asked when more than one can carry this source into
   * the Moot, taken when there is only one, and explained when there is none. A Redeploy keeps the source's own
   * channel (Helm for a chart, kubectl for a bundle) without a question.
   */
  private async channelFor(entry: Deployable, target: TargetState, chooseChannel: boolean): Promise<DeployChannel | undefined> {
    const options = channelOptions(entry.source, entry.crewName, target);
    const own = entry.source.kind === 'helm' ? 'helm' : 'bundle';
    const usable = options.filter((o) => o.enabled && isDeployable(o.channel) && (chooseChannel || o.channel === own));
    if (usable.length === 0) {
      const why = options.find((o) => !o.enabled)?.reason ?? 'no channel can carry it';
      void vscode.window.showInformationMessage(`${entry.crewName} cannot go to ${target.namespace}: ${why}. Pick another Moot with Deploy to Moot.`);
      return undefined;
    }
    return usable.length === 1 ? (usable[0].channel as DeployChannel) : pickChannel(usable);
  }

  /** Follows the crew until its Crew and agents are ready, with progress the developer can cancel. */
  private async waitForCrew(connection: Connection, namespace: string, crew: string, where: Place): Promise<WaitOutcome & { crew?: CrewSummary }> {
    const { client } = connection;
    const kinds = await this.deps.service.kinds(client);
    let latest: CrewSummary | undefined;
    const read = async (): Promise<CrewReadiness> => {
      latest = (await listCrews(client, [namespace])).find((c) => c.name === crew);
      const agentKind = kinds.get('Agent');
      if (!agentKind) return { crew: latest };
      const agents = await listKind(client, agentKind, namespace);
      return { crew: latest, agents: await confirmedByPods(client, namespace, agents.filter((a) => a.metadata.labels?.[CREW_LABEL] === crew).map(toAgent)) };
    };
    const title = `Deploying crew ${where.crew} to Moot ${where.moot}`;
    const outcome = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title, cancellable: true }, (progress, token) => {
      const stop = new AbortController();
      token.onCancellationRequested(() => stop.abort());
      return waitUntilReady({ read, sleep: this.deps.sleep ?? abortableSleep, report: (message) => progress.report({ message }) }, stop.signal);
    });
    return { ...outcome, crew: latest };
  }

  private async report(entry: Deployable, where: Place, result: WaitOutcome & { crew?: CrewSummary }, redeploy: boolean): Promise<void> {
    const reached = result.outcome === 'ready' || result.outcome === 'settled';
    if (!reached || !result.crew) return notReady(`Crew ${where.crew} in Moot ${where.moot}`, result);
    const crew = result.crew;
    await this.deps.revealLive(crew);
    const text = `Crew ${where.crew} ${redeploy ? 'redeployed' : 'deployed'} to Moot ${where.moot}: ${endedLine(result.message)}`;
    const offers = redeploy ? [REASK, RERUN] : [ASK, RUN];
    const actions = result.outcome === 'ready' ? offers : [];
    void vscode.window.showInformationMessage(text, ...actions).then((choice) => this.follow(choice, entry, crew));
  }

  /** What the developer picked from the notification after a deploy. */
  private async follow(choice: string | undefined, entry: Deployable, crew: CrewSummary): Promise<void> {
    const node: SourceNode = { kind: 'source', entry };
    const next: Record<string, () => Promise<void>> = {
      [ASK]: () => this.deps.chat.ask(crew),
      [RUN]: () => this.runFitness(node),
      [REASK]: () => this.deps.chat.reaskLast(crew),
      [RERUN]: () => this.runFitness(node, true),
    };
    try {
      await next[choice ?? '']?.();
    } catch (err) {
      void showError(err);
    }
  }
}

/** The crew and Moot a deploy names, each by the name people read with the Kubernetes name beside it when they differ. */
interface Place {
  crew: string;
  moot: string;
}

async function placeOf(connection: Connection, entry: Deployable, namespace: string): Promise<Place> {
  const title = crewTitle({ entry });
  return { crew: title === entry.crewName ? title : `${title} (${entry.crewName})`, moot: await mootNameIn(connection, namespace) };
}

/** Where a deploy ended, in words: every agent ready, or how many are ready and what the rest wait on. */
export function endedLine(message: string): string {
  const m = /^(\d+) of (\d+) agents ready(?:; (.*))?$/.exec(message);
  if (!m) return message;
  const [, ready, expected, pending] = m;
  if (!pending) return Number(expected) === 1 ? '1 agent ready' : `${expected} agents ready`;
  return ready === '0' ? pending : `${ready} of ${expected} agents ready; ${pending}`;
}

function notReady(where: string, result: WaitOutcome): void {
  if (result.outcome === 'failed') void vscode.window.showErrorMessage(`${where} did not come up: ${result.message}. See its agents in the Moots view.`);
  else if (result.outcome === 'stopped') said(`Stopped waiting. ${where} keeps deploying; the Moots view shows its state.`);
  else void vscode.window.showWarningMessage(`${where} is not ready yet: ${result.message}. See its agents in the Moots view.`);
}

/** The source when it renders a Crew; otherwise says why it cannot be deployed. */
function deployable(entry?: SourceEntry): Deployable | undefined {
  if (!entry) return undefined;
  if (entry.crewName) return entry as Deployable;
  void vscode.window.showErrorMessage(`CrewForge: ${entry.source.label} cannot be deployed: ${entry.error ?? 'it renders no Crew'}.`);
  return undefined;
}


/** Asks which Moot to deploy to (the last one first; New Moot... starts from `crew-<name>`); CrewForge remembers it for Redeploy. */
function askMoot(entry: Deployable, connection: Connection, current?: string): Promise<string | undefined> {
  return chooseMoot(connection, `Deploy ${entry.crewName} to which Moot?`, current);
}
