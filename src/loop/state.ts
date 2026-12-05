import * as vscode from 'vscode';
import { summarize } from '../source/drift';
import type { SourceEntry } from '../source/service';
import type { DeploymentNode, SourceNode } from '../views/sourceTree';

/** Where a crew source stands against its deployment (the one Redeploy goes to). */
export type CrewState =
  | { kind: 'not-deployed' }
  | { kind: 'in-sync'; deployment: DeploymentNode }
  | { kind: 'changed'; deployment: DeploymentNode }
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

/** A source's state as its row says it: one or two plain words. */
export function stateWords(state: CrewState): string {
  return state.kind === 'changed' ? `Differs from ${state.deployment.deployment.namespace}` : WORDS[state.kind];
}

/** What differs between a deployed source and the cluster, in one line: the first few objects and the field that differs in each. */
export function differsDetail(state: CrewState): string | undefined {
  if (state.kind !== 'changed') return undefined;
  const changed = (state.deployment.drift ?? []).filter((d) => d.state !== 'in-sync');
  const named = changed.slice(0, 3).map((d) => (d.paths[0] ? `${d.kind} ${d.name}: ${d.paths[0]}` : `${d.kind} ${d.name} is ${d.state}`));
  const more = changed.length > 3 ? `; and ${changed.length - 3} more` : '';
  return named.join('; ') + more;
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

/** The state of a source from its loaded deployments and their drift, or from why none loaded. */
export function stateFrom(nodes: SourceNode[], redeployNamespace?: string): CrewState {
  const deployment = redeployTarget(nodes.filter((n): n is DeploymentNode => n.kind === 'deployment'), redeployNamespace);
  if (!deployment) {
    const problem = nodes.find((n) => n.kind === 'message' && n.icon !== 'circle-slash');
    return problem?.kind === 'message' ? { kind: 'unknown', reason: problem.detail ?? problem.text } : { kind: 'not-deployed' };
  }
  if (deployment.error) return { kind: 'unknown', reason: deployment.error };
  return summarize(deployment.drift ?? []) === 'in sync' ? { kind: 'in-sync', deployment } : { kind: 'changed', deployment };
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
    if (!before || stateText(before) !== stateText(state)) this.changed.fire(root);
  }

  /** Marks a deployed source changed at once, when one of its files is saved; the drift check that follows has the last word. */
  markChanged(root: string): void {
    const state = this.states.get(root);
    if (state?.kind === 'in-sync') this.set(root, { kind: 'changed', deployment: state.deployment });
  }
}
