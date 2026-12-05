import * as vscode from 'vscode';
import { summarize } from '../source/drift';
import { chartVersionBanner } from '../source/normalize';
import { provenanceOf } from '../source/provenance';
import type { SourceEntry } from '../source/service';
import type { DeploymentNode, SourceNode } from '../views/sourceTree';

/** Where a crew source stands against its deployment (the one Redeploy goes to). */
export type CrewState =
  | { kind: 'not-deployed' }
  | { kind: 'in-sync'; deployment: DeploymentNode; all?: DeploymentNode[] }
  | { kind: 'changed'; deployment: DeploymentNode; all?: DeploymentNode[]; /** The chart version warning, when the source's version differs from the deployed one. */ version?: string }
  | { kind: 'unknown'; reason: string };

const TEXT: Record<CrewState['kind'], string> = {
  'not-deployed': 'not deployed',
  'in-sync': 'in sync',
  changed: 'changed',
  unknown: 'state unknown',
};

const WORDS: Record<CrewState['kind'], string> = {
  'not-deployed': 'Not deployed',
  'in-sync': 'Deployed',
  changed: 'differs from the cluster',
  unknown: 'Unknown',
};

/** Where a deployed source runs, in Moot words: "Moot oguide", or "2 Moots". */
function whereDeployed(state: Extract<CrewState, { deployment: DeploymentNode }>): string {
  const all = state.all?.length ? state.all : [state.deployment];
  const names = [...new Set(all.map((d) => d.deployment.namespace))];
  return names.length === 1 ? `Moot ${names[0]}` : `${names.length} Moots`;
}

/** A source's state as its row says it, in Moot words: "Not deployed", "Deployed to Moot oguide", "Deployed to 2 Moots", each with ", edited" when the source differs. */
export function stateWords(state: CrewState): string {
  if (!('deployment' in state)) return WORDS[state.kind];
  return `Deployed to ${whereDeployed(state)}${state.kind === 'changed' ? ', edited' : ''}`;
}

/** The objects that differ, by kind: "Crew, 2 PromptModules". */
function objectsDiffering(state: Extract<CrewState, { kind: 'changed' }>): { count: number; named: string } {
  const changed = (state.deployment.drift ?? []).filter((d) => d.state !== 'in-sync');
  const kinds = new Map<string, number>();
  for (const d of changed) kinds.set(d.kind, (kinds.get(d.kind) ?? 0) + 1);
  const named = [...kinds].map(([kind, n]) => (n === 1 ? kind : `${n} ${kind}s`)).join(', ');
  return { count: changed.length, named };
}

/** Why the source differs, for the row's tooltip: the objects that differ from what runs, and the chart version when that differs. */
export function differsDetail(state: CrewState): string | undefined {
  if (state.kind !== 'changed') return undefined;
  const { count, named } = objectsDiffering(state);
  const verb = count === 1 ? 'object differs' : 'objects differ';
  const objects = count > 0 ? `${count} ${verb} from what runs in Moot ${state.deployment.deployment.namespace}: ${named}` : undefined;
  return [state.version, objects].filter(Boolean).join('. ');
}

/** The state in a few words, with the namespace when deployed: "deployed in crew-demo, changed". */
export function stateText(state: CrewState): string {
  return 'deployment' in state ? `deployed in ${state.deployment.deployment.namespace}, ${TEXT[state.kind]}` : TEXT[state.kind];
}

/**
 * The deployment the inner loop works on: the one in the namespace Redeploy goes to, else
 * one that names this source, else the first.
 */
export function redeployTarget(deployments: DeploymentNode[], redeployNamespace?: string): DeploymentNode | undefined {
  return deployments.find((d) => d.deployment.namespace === redeployNamespace) ?? deployments.find((d) => d.deployment.linked) ?? deployments[0];
}

/** The chart version warning when the source's version differs from the deployed one; a 0.0.0 source is the placeholder and never differs. */
function versionDifference(deployment: DeploymentNode): string | undefined {
  const deployed = deployment.deployment.crew ? provenanceOf(deployment.deployment.crew).chartVersion : undefined;
  return chartVersionBanner(deployment.entry?.chart?.version, deployed);
}

/** The state of a source from its loaded deployments and their drift, or from why none loaded. */
export function stateFrom(nodes: SourceNode[], redeployNamespace?: string): CrewState {
  const deployment = redeployTarget(nodes.filter((n): n is DeploymentNode => n.kind === 'deployment'), redeployNamespace);
  if (!deployment) {
    const problem = nodes.find((n) => n.kind === 'message' && n.icon !== 'circle-slash');
    return problem?.kind === 'message' ? { kind: 'unknown', reason: problem.detail ?? problem.text } : { kind: 'not-deployed' };
  }
  if (deployment.error) return { kind: 'unknown', reason: deployment.error };
  const all = nodes.filter((n): n is DeploymentNode => n.kind === 'deployment');
  const version = versionDifference(deployment);
  return summarize(deployment.drift ?? []) === 'in sync' && !version ? { kind: 'in-sync', deployment, all } : { kind: 'changed', deployment, all, version };
}

/**
 * Reads the state of every source that renders a crew and has none yet (every one with `again`, so a removed
 * deployment stops showing as deployed), so each source's line says where it stands; a read that fails leaves that source without a state.
 */
export function readEveryState(entries: SourceEntry[], states: Pick<LoopStates, 'get'>, read: (entry: SourceEntry) => Promise<unknown>, again = false): Promise<unknown[]> {
  const unread = entries.filter((e) => e.crewName && (again || !states.get(e.source.root)));
  return Promise.all(unread.map((e) => read(e).catch(() => undefined)));
}

/** The workspace-state key prefix under which each source's Redeploy namespace is stored. */
const NAMESPACE_KEY = 'crewforge.devNamespace';

/** What the loop remembers for each source in the workspace: the namespace Redeploy goes to, and its last fitness run. */
export class LoopMemory {
  constructor(private readonly memento: vscode.Memento) {}

  redeployNamespace(root: string): string | undefined {
    return this.memento.get<string>(`${NAMESPACE_KEY}:${root}`);
  }

  setRedeployNamespace(root: string, namespace: string): Thenable<void> {
    return this.memento.update(`${NAMESPACE_KEY}:${root}`, namespace);
  }

  lastFitness(root: string): string | undefined {
    return this.memento.get<string>(`crewforge.lastFitness:${root}`);
  }

  setLastFitness(root: string, definition: string): Thenable<void> {
    return this.memento.update(`crewforge.lastFitness:${root}`, definition);
  }
}

/** The state of each crew source, by folder, for the status bar and the Crew Sources view. */
export class LoopStates {
  private readonly states = new Map<string, CrewState>();
  private readonly changed = new vscode.EventEmitter<string>();
  /** Fires with a source folder whose state changed. */
  readonly onDidChange = this.changed.event;

  get(root: string): CrewState | undefined {
    return this.states.get(root);
  }

  set(root: string, state: CrewState): void {
    const before = this.states.get(root);
    this.states.set(root, state);
    if (!before || stateText(before) !== stateText(state) || stateWords(before) !== stateWords(state) || differsDetail(before) !== differsDetail(state)) this.changed.fire(root);
  }

  /** Marks a deployed source changed at once, when one of its files is saved; the drift check that follows has the last word. */
  markChanged(root: string): void {
    const state = this.states.get(root);
    if (state?.kind === 'in-sync') this.set(root, { kind: 'changed', deployment: state.deployment });
  }
}
