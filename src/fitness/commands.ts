import * as vscode from 'vscode';
import { connect, type Connection } from '../connection';
import type { Deployment } from '../source/deployments';
import type { Manifest } from '../source/manifests';
import type { SourceService } from '../source/service';
import type { SourceNode } from '../views/sourceTree';
import { confirmModal } from '../views/confirm';
import type { KubeTransport } from '../k8s/request';
import type { KubemootKind } from '../source/live';
import type { FitnessActivity } from './controls';
import { isRunning, listRuns, runReport, runsInProgress, startRun } from './fitness';
import { said } from '../views/said';
import { listMoots } from '../k8s/moot';
import type { CrewSummary } from '../k8s/crews';

const RUN = 'Run Fitness';
const EXPORT_FIRST = 'Export Memory First...';

/** What a run does to the crew's memory, in the words the confirmation shows. */
export function memoryClearedWarning(crew: string, moot: string): string {
  return `This deletes all of crew ${crew}'s memory in Moot ${moot} before every trial. It is not restored.`;
}

/** Run a crew's fitness from the Crew Sources view, and read a run's report. */
export class FitnessCommands {
  constructor(
    private readonly service: SourceService,
    private readonly afterStart: () => void,
    private readonly connectTo: () => Connection = () => connect(),
    private readonly activity?: FitnessActivity,
    /** Opens the crew's memory page, where it can be exported first. */
    private readonly openMemory?: (crew: CrewSummary) => void,
  ) {}

  /**
   * Starts a fitness run against a deployment: the definition named `preferred` when the
   * source still has it (a rerun), else the one the developer picks. Resolves to the
   * definition started, or undefined when none was.
   */
  async runFitness(node?: SourceNode, preferred?: string): Promise<string | undefined> {
    if (node?.kind !== 'deployment' && node?.kind !== 'fitness') return undefined;
    const { entry, deployment } = node;
    const definitions = await this.service.fitnessDefinitions(entry, deployment.namespace);
    if (definitions.length === 0) {
      await offerScenario(entry.source.label, node);
      return undefined;
    }
    const connection = this.connectTo();
    const kinds = await this.service.kinds(connection.client);
    if (await this.refuseWhileRunning(connection.client, kinds, deployment)) return undefined;
    const definition = definitions.find((d) => d.metadata.name === preferred) ?? (await this.pick(definitions, deployment));
    if (!definition || !(await this.start(connection.client, kinds, deployment, definition))) return undefined;
    return definition.metadata.name;
  }

  /**
   * Starts a run of a definition built elsewhere, such as a suite of the scenarios a live
   * crew carries, after the same checks as any run. Resolves to the name of the run
   * started, or undefined when none was.
   */
  async runDefinition(deployment: Deployment, definition: Manifest): Promise<string | undefined> {
    const connection = this.connectTo();
    const kinds = await this.service.kinds(connection.client);
    if (await this.refuseWhileRunning(connection.client, kinds, deployment)) return undefined;
    return this.start(connection.client, kinds, deployment, definition);
  }

  /** Refuses, saying why, when a fitness run of this crew is in progress. */
  private async refuseWhileRunning(client: KubeTransport, kinds: Map<string, KubemootKind>, deployment: Deployment): Promise<boolean> {
    const mine = (await listRuns(client, kinds, deployment.namespace, deployment.crew.name)).filter(isRunning);
    this.activity?.record(deployment.namespace, deployment.crew.name, mine);
    if (mine.length === 0) return false;
    void vscode.window.showInformationMessage(`A fitness run of ${deployment.crew.name} is in progress (${mine.map((r) => r.name).join(', ')}). Wait for it, or stop it from its Fitness dashboard, before starting another.`);
    return true;
  }

  /** Starts a run after warning about runs of other crews on the shared accelerators; the run's name, or undefined when the developer declines. */
  private async start(client: KubeTransport, kinds: Map<string, KubemootKind>, deployment: Deployment, definition: Manifest): Promise<string | undefined> {
    if (!(await this.confirmMemoryCleared(client, deployment))) return undefined;
    const busy = await runsInProgress(client, kinds, deployment.namespace);
    if (busy.length && !(await this.confirmBusy(busy.map((r) => `${r.namespace}/${r.name}`)))) return undefined;
    const name = await startRun(client, kinds, deployment.namespace, definition);
    this.activity?.started(deployment.namespace, deployment.crew.name, name);
    said(`Started ${name} in ${deployment.namespace}. Its Fitness dashboard follows it.`);
    this.afterStart();
    return name;
  }

  /**
   * A fitness run deletes the crew's memory before every trial, so nothing starts without the person saying so. Export Memory
   * First opens the memory page and starts nothing; the run is asked for again once the copy is made.
   */
  private async confirmMemoryCleared(client: KubeTransport, deployment: Deployment): Promise<boolean> {
    const crew = deployment.crew.name;
    const moot = (await listMoots(client, [deployment.namespace]))[0]?.name ?? deployment.namespace;
    const answer = await vscode.window.showWarningMessage(`Run fitness on crew ${crew} in Moot ${moot}?`, { modal: true, detail: memoryClearedWarning(crew, moot) }, RUN, ...(this.openMemory ? [EXPORT_FIRST] : []));
    if (answer === EXPORT_FIRST) this.openMemory?.(deployment.crew);
    return answer === RUN;
  }

  private async pick(definitions: Manifest[], deployment: Deployment): Promise<Manifest | undefined> {
    const choice = await vscode.window.showQuickPick(
      definitions.map((d) => ({ label: d.metadata.name, description: d.kind, definition: d })),
      { placeHolder: `Run which fitness against ${deployment.crew.name} in ${deployment.namespace}?` },
    );
    return choice?.definition;
  }

  async showRun(node?: SourceNode): Promise<void> {
    if (node?.kind !== 'run') return;
    const { run } = node;
    await vscode.commands.executeCommand('crewforge.openText', { path: `/${run.namespace}/${run.crew}/runs/${run.name}.md`, text: runReport(run), language: 'markdown' });
  }

  private async confirmBusy(runs: string[]): Promise<boolean> {
    const message = `A fitness run is already in progress (${runs.join(', ')}). Crews share the accelerators, so two runs at once measure contention, not the crew. Start anyway?`;
    return confirmModal(message, 'Start anyway');
  }
}

/** Says a crew has no scenario to run, and offers to add one on the Add Fitness Scenario form. */
async function offerScenario(label: string, node: SourceNode): Promise<void> {
  const add = 'Add a scenario';
  const answer = await vscode.window.showInformationMessage(`${label} has no fitness scenario to run yet.`, add);
  if (answer === add) await vscode.commands.executeCommand('crewforge.addScenario', node);
}
