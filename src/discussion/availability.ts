import { CREW_LABEL, toAgent, type AgentInfo } from '../crew/details';
import { listCrews } from '../k8s/crews';
import { canAnswer } from '../k8s/crewState';
import { KubeError, type KubeTransport } from '../k8s/request';
import type { Doors } from './door';
import { listKind, type KubemootKind } from '../source/live';
import { failedReason, type CrewReadiness } from '../loop/ready';
import { unreachableReason } from '../views/errors';

/**
 * Whether a crew can take a question now, and if not, why, in a few words for the chat
 * input: not ready, waiting for an accelerator, in an error state, or out of reach.
 */
export type CrewAvailability = { state: 'ready' } | { state: 'not-ready' | 'error' | 'unreachable'; reason: string };

/** A crew's availability from its Crew, its agents, and whether its gateway has a running endpoint. */
export function availabilityOf(r: CrewReadiness & { gateway?: boolean }): CrewAvailability {
  if (!r.crew) return { state: 'not-ready', reason: 'The crew is not deployed here any more' };
  const error = failedReason(r.crew, r.agents);
  if (error) return { state: 'error', reason: `The crew is in an error state: ${error}` };
  const answer = canAnswer(r.crew);
  if (!answer.ok) return { state: 'not-ready', reason: answer.kind === 'capacity' ? answer.reason : `The crew is not ready: ${answer.reason}` };
  const notReady = agentsReason(r.agents);
  if (notReady) return { state: 'not-ready', reason: `The crew is not ready: ${notReady}` };
  if (r.gateway === false) return { state: 'unreachable', reason: "Can't reach the crew's gateway" };
  return { state: 'ready' };
}

/** Why a crew that can answer has no agent to do it; `agents` is undefined when they could not be read. */
function agentsReason(agents?: AgentInfo[]): string | undefined {
  if (agents?.length === 0) return 'it has no agents yet';
  return agents && !agents.some((a) => a.ready) ? 'no agent is ready yet' : undefined;
}

/** The availability of a crew whose cluster could not be read. */
export function unreachable(err: unknown): CrewAvailability {
  return { state: 'unreachable', reason: unreachableReason(err) };
}

/**
 * Reads a crew's availability from the cluster: its Crew, its Agents, and the endpoints
 * of the door that answers for it: the Service of the namespace's Moot door, or, in a namespace
 * with no Moot, its own gateway Service (`<crew>-discussion`). An account that may not read
 * Agents or Endpoints is judged on what it can read.
 */
export async function readAvailability(client: KubeTransport, kinds: Map<string, KubemootKind>, namespace: string, crew: string, doors?: Doors): Promise<CrewAvailability> {
  try {
    const found = (await listCrews(client, [namespace])).find((c) => c.name === crew);
    const [agents, gateway] = await Promise.all([agentsOf(client, kinds, namespace, crew), gatewayUp(client, namespace, crew, doors)]);
    return availabilityOf({ crew: found, agents, gateway });
  } catch (err) {
    return unreachable(err);
  }
}

async function agentsOf(client: KubeTransport, kinds: Map<string, KubemootKind>, namespace: string, crew: string): Promise<AgentInfo[] | undefined> {
  const kind = kinds.get('Agent');
  if (!kind) return undefined;
  try {
    return (await listKind(client, kind, namespace)).filter((a) => a.metadata.labels?.[CREW_LABEL] === crew).map(toAgent);
  } catch {
    return undefined;
  }
}

interface Endpoints {
  subsets?: { addresses?: unknown[] }[];
}

/** The Service that answers for the crew: the Moot's door when the namespace has one, else the crew's own gateway. A Moot with no door address yet answers for nobody. */
async function doorService(namespace: string, crew: string, doors?: Doors): Promise<string | undefined> {
  if (!doors) return `${crew}-discussion`;
  try {
    return (await doors.service(namespace, crew)).service;
  } catch (err) {
    // A cluster that cannot be read says nothing of the door; an address CrewForge will not use is a door it cannot reach.
    if (err instanceof KubeError) throw err;
    return undefined;
  }
}

/** True when the door's Service has a ready address; undefined when the account may not tell. */
async function gatewayUp(client: KubeTransport, namespace: string, crew: string, doors?: Doors): Promise<boolean | undefined> {
  try {
    const service = await doorService(namespace, crew, doors);
    if (service === undefined) return false;
    const body = JSON.parse(await client.request('GET', `/api/v1/namespaces/${encodeURIComponent(namespace)}/endpoints/${encodeURIComponent(service)}`)) as Endpoints;
    return (body.subsets ?? []).some((s) => (s.addresses ?? []).length > 0);
  } catch (err) {
    return err instanceof KubeError && err.status === 404 ? false : undefined;
  }
}
