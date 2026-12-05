import type { AgentInfo } from '../crew/details';
import type { CrewSummary } from '../k8s/crews';
import { canAnswer, notReconciled } from '../k8s/crewState';
import { ANNOTATIONS } from '../source/deployments';

/** A deployed crew as the cluster reports it now: its Crew and its Agents. */
export interface CrewReadiness {
  crew?: CrewSummary;
  /** Undefined when the cluster does not serve Agents; the Crew alone then decides. */
  agents?: AgentInfo[];
}

export type ReadyState = 'ready' | 'waiting' | 'settled' | 'failed';

export interface ReadyVerdict {
  state: ReadyState;
  /** What the crew is doing, in plain words, for the progress notification. */
  message: string;
}

/** Phases that end a wait: the operator gave up on the object until something changes. */
const FAILED = new Set(['Error', 'Failed']);

/** What failed in a crew, in a few words: an agent in a failed phase, or the Crew itself; undefined when nothing did. */
export function failedReason(crew: CrewSummary, agents: AgentInfo[] = []): string | undefined {
  const agent = agents.find((a) => FAILED.has(a.phase ?? ''));
  if (agent) return `Agent ${agent.name} is ${agent.phase}`;
  if (!FAILED.has(crew.phase)) return undefined;
  const detail = crew.message ? `: ${crew.message}` : '';
  return `Crew ${crew.name} is ${crew.phase}${detail}`;
}

/**
 * Whether a freshly deployed crew is ready. It is once the operator has seen this
 * deploy (its revision record names the deployed-at time CrewForge stamped; operators
 * without the record skip this), the Crew reports ready, and every one of its agents
 * does, as many as the Crew counts. An agent or Crew in a failed phase ends the wait.
 */
export function readiness(r: CrewReadiness): ReadyVerdict {
  const { crew, agents = [] } = r;
  if (!crew) return { state: 'waiting', message: 'Waiting for the Crew to appear' };
  const failed = failedReason(crew, agents);
  if (failed) return { state: 'failed', message: failed };
  if (!observed(crew)) return { state: 'waiting', message: 'Waiting for the operator to see this deploy' };
  if (!r.agents) return notReconciled(crew) ? { state: 'waiting', message: `Crew ${crew.phase}` } : { state: 'ready', message: 'Crew ready' };
  return agentsVerdict(crew, agents);
}

/** Where one agent stands: ready, waiting on a state the cluster explains (it will not change by waiting here), or still starting. */
export type AgentState = { kind: 'ready' } | { kind: 'waiting'; words: string } | { kind: 'starting'; words: string };

const WAITING_ON: [RegExp, string][] = [
  [/unschedulable/i, 'unschedulable'],
  [/imagepull|errimage|invalidimage/i, 'cannot pull its image'],
  [/accelerator|waitingforcapacity/i, 'waiting for an accelerator'],
];

/** One agent's state from its phase and whether its crew waits for an accelerator; a phase CrewForge does not know is still starting. */
export function agentState(agent: AgentInfo, crewWaitsForAccelerator = false): AgentState {
  if (agent.ready) return { kind: 'ready' };
  const known = WAITING_ON.find(([pattern]) => pattern.test(agent.phase ?? ''));
  if (known) return { kind: 'waiting', words: known[1] };
  if (crewWaitsForAccelerator) return { kind: 'waiting', words: 'waiting for an accelerator' };
  return { kind: 'starting', words: agent.phase && !/^(unknown|pending)$/i.test(agent.phase) ? agent.phase.toLowerCase() : 'starting' };
}

/** "curator waiting for an accelerator", "curator and sage ...", or "4 agents ..." when the words cover every agent. */
function groupLine(names: string[], words: string, all: boolean): string {
  if (all && names.length > 1) return `${names.length} agents ${words}`;
  const who = names.length > 2 ? `${names.slice(0, 2).join(', ')} and ${names.length - 2} more` : names.join(' and ');
  return `${who} ${words}`;
}

/** The agents that are not ready, grouped by what each is doing: "curator waiting for an accelerator; sage starting". */
export function pendingLine(agents: AgentInfo[], states: AgentState[]): string {
  const groups = new Map<string, string[]>();
  states.forEach((s, i) => {
    if (s.kind !== 'ready') groups.set(s.words, [...(groups.get(s.words) ?? []), agents[i].name]);
  });
  return [...groups].map(([words, names]) => groupLine(names, words, names.length === agents.length)).join('; ');
}

/**
 * Ready when the Crew is and all its agents are, as many as it counts. Settled when every agent is ready or waits on a state the
 * cluster explains (an accelerator, a pod that cannot be scheduled or pulled): waiting longer here changes nothing.
 */
function agentsVerdict(crew: CrewSummary, agents: AgentInfo[]): ReadyVerdict {
  const capacity = canAnswer(crew);
  const accelerator = !capacity.ok && capacity.kind === 'capacity';
  const states = agents.map((a) => agentState(a, accelerator));
  const ready = states.filter((s) => s.kind === 'ready').length;
  const expected = Math.max(crew.agents ?? 0, agents.length, 1);
  const reconciled = !notReconciled(crew);
  const pending = pendingLine(agents, states) || (reconciled ? '' : `the crew is ${crew.phase.toLowerCase()}`);
  const rest = pending ? `; ${pending}` : '';
  const line = `${ready} of ${expected} agents ready${rest}`;
  if (reconciled && ready === expected) return { state: 'ready', message: line };
  const explained = agents.length === expected && states.every((s) => s.kind !== 'starting');
  return { state: explained ? 'settled' : 'waiting', message: line };
}

/** True when the operator's revision record shows the deploy stamped on the Crew, or keeps no record. */
function observed(crew: CrewSummary): boolean {
  const stamped = crew.annotations?.[ANNOTATIONS.deployedAt];
  if (!stamped || crew.revisions === undefined) return true;
  return crew.revisions[0]?.deployedAt === stamped;
}


export interface WaitDeps {
  read: () => Promise<CrewReadiness>;
  sleep: (ms: number, signal: AbortSignal) => Promise<void>;
  report: (text: string) => void;
  now?: () => number;
}

export type WaitOutcome = { outcome: 'ready' | 'settled' | 'failed' | 'stopped' | 'gave-up'; message: string };

/** How a wait ends on this read, or undefined to keep waiting: ready, failed, or an explained state seen on two reads in a row. */
function endOf(state: ReadyState, settled: number): 'ready' | 'failed' | 'settled' | undefined {
  if (state === 'ready' || state === 'failed') return state;
  return settled >= 2 ? 'settled' : undefined;
}

/**
 * Follows a deployed crew until it is ready, it fails, or the developer stops. The
 * limit is a safety net for a crew that never settles, not the way a wait ends.
 */
export async function waitUntilReady(deps: WaitDeps, signal: AbortSignal, intervalMs = 3_000, limitMs = 15 * 60_000): Promise<WaitOutcome> {
  const clock = deps.now ?? Date.now;
  const started = clock();
  let last = 'Waiting for the crew';
  let settled = 0;
  while (!signal.aborted && clock() - started < limitMs) {
    const verdict = readiness(await deps.read());
    last = verdict.message;
    deps.report(last);
    // A wait ends on state: ready, failed, or the same explained state on two reads in a row (one read can be a moment between pods).
    settled = verdict.state === 'settled' ? settled + 1 : 0;
    const outcome = endOf(verdict.state, settled);
    if (outcome) return { outcome, message: last };
    await deps.sleep(intervalMs, signal);
  }
  return { outcome: signal.aborted ? 'stopped' : 'gave-up', message: last };
}
