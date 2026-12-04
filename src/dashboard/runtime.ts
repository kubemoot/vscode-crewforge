import { checkName } from '../k8s/paths';
import { KubeError, type KubeTransport } from '../k8s/request';
import { CREW_LABEL } from '../crew/related';
import { errorText } from '../views/errors';
import { badge, escape, note, section, table } from './html';
import { readEvents, renderEvents, type EventRow } from './describe';

/** One container of a pod: whether it is ready, how often it restarted, and what it uses when the metrics API says. */
export interface ContainerRow {
  name: string;
  ready: boolean;
  restarts: number;
  cpu?: string;
  memory?: string;
}

/** One pod the object runs: its phase and containers. */
export interface PodRow {
  name: string;
  phase: string;
  containers: ContainerRow[];
}

/** What the Runtime tab shows: the pods, whether usage was available, and recent events. */
export interface RuntimeView {
  pods: PodRow[];
  /** False when the cluster serves no metrics API, or this account may not read it. */
  metrics: boolean;
  events: EventRow[];
}

/** What the Runtime tab reads for: an object by kind and name, and the namespace it runs in. */
export interface RuntimeTarget {
  kind: string;
  name: string;
  namespace: string;
}

interface OwnerRef {
  kind?: string;
  name?: string;
}

interface PodObject {
  metadata?: { name?: string; labels?: Record<string, string>; ownerReferences?: OwnerRef[] };
  status?: { phase?: string; containerStatuses?: { name?: string; ready?: boolean; restartCount?: number }[] };
}

/** Who owns each workload of a namespace, by `Kind/name`: the links of the chain Pod -> ReplicaSet -> Deployment -> object. */
export type OwnerIndex = Map<string, OwnerRef[]>;

/** The label the operator puts on an Agent's pods; its value is the Agent's name. */
export const AGENT_LABEL = 'kubemoot.ai/agent';

/** How far up an owner chain a pod is followed: Pod, ReplicaSet, Deployment, and the object itself leave room to spare. */
const CHAIN_DEPTH = 5;

/** Whether an owner chain starting at the pod's owners reaches the object. */
function chainReaches(owners: OwnerRef[], target: RuntimeTarget, index: OwnerIndex, depth = 0): boolean {
  if (depth >= CHAIN_DEPTH) return false;
  return owners.some((o) => (o.kind === target.kind && o.name === target.name) || chainReaches(index.get(`${o.kind}/${o.name}`) ?? [], target, index, depth + 1));
}

/**
 * Whether a pod belongs to the object, by what the operator declares and never by how a pod is named: every pod of a Moot's own
 * namespace is the Moot's; a Crew's pods carry the crew label; an Agent's carry the agent label, or are owned by it through a
 * Deployment or StatefulSet (the owner-reference chain, read from the namespace's workloads).
 */
export function runsFor(pod: PodObject, target: RuntimeTarget, index: OwnerIndex = new Map()): boolean {
  if (target.kind === 'Moot') return true;
  const labels = pod.metadata?.labels ?? {};
  if (target.kind === 'Crew') return labels[CREW_LABEL] === target.name;
  if (target.kind === 'Agent' && labels[AGENT_LABEL] === target.name) return true;
  return chainReaches(pod.metadata?.ownerReferences ?? [], target, index);
}

/** The pods of a namespace the object runs, as rows. */
export function parsePods(body: string, target: RuntimeTarget, index: OwnerIndex = new Map()): PodRow[] {
  const items = (JSON.parse(body) as { items?: PodObject[] }).items ?? [];
  return items
    .filter((p) => runsFor(p, target, index))
    .map((p) => ({
      name: p.metadata?.name ?? '',
      phase: p.status?.phase ?? 'Unknown',
      containers: (p.status?.containerStatuses ?? []).map((c) => ({ name: c.name ?? '', ready: c.ready === true, restarts: c.restartCount ?? 0 })),
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** The workload kinds whose owner references link a pod to the object: each with its apps/v1 list and the kind its items carry. */
const WORKLOADS = [
  { kind: 'ReplicaSet', path: 'replicasets' },
  { kind: 'Deployment', path: 'deployments' },
  { kind: 'StatefulSet', path: 'statefulsets' },
];

/** Who owns each workload of a namespace; a workload list this account may not read leaves its links out (the label rules still apply). */
export async function readOwners(client: KubeTransport, namespace: string): Promise<OwnerIndex> {
  const index: OwnerIndex = new Map();
  await Promise.all(
    WORKLOADS.map(async ({ kind, path }) => {
      try {
        const items = (JSON.parse(await client.request('GET', `/apis/apps/v1/namespaces/${namespace}/${path}`)) as { items?: PodObject[] }).items ?? [];
        for (const item of items) index.set(`${kind}/${item.metadata?.name}`, item.metadata?.ownerReferences ?? []);
      } catch (err) {
        if (!(err instanceof KubeError)) throw err;
      }
    }),
  );
  return index;
}

/** Usage by `pod/container` from the metrics API's PodMetricsList. */
export function parseUsage(body: string): Map<string, { cpu?: string; memory?: string }> {
  const usage = new Map<string, { cpu?: string; memory?: string }>();
  const items = (JSON.parse(body) as { items?: { metadata?: { name?: string }; containers?: { name?: string; usage?: { cpu?: string; memory?: string } }[] }[] }).items ?? [];
  for (const pod of items) for (const c of pod.containers ?? []) usage.set(`${pod.metadata?.name}/${c.name}`, { cpu: c.usage?.cpu, memory: c.usage?.memory });
  return usage;
}

/**
 * Reads the pods an object runs, their usage when the metrics API answers, and the object's recent events. Read-only: CrewForge
 * reads these non-CRD resources and never changes them. A missing or refused metrics API is a state ("usage unavailable"), not an error.
 */
export async function readRuntime(client: KubeTransport, target: RuntimeTarget): Promise<RuntimeView> {
  const ns = checkName('namespace', target.namespace);
  const owners = target.kind === 'Moot' || target.kind === 'Crew' ? new Map() : await readOwners(client, ns);
  const pods = parsePods(await client.request('GET', `/api/v1/namespaces/${ns}/pods`), target, owners);
  let usage = new Map<string, { cpu?: string; memory?: string }>();
  let metrics = true;
  try {
    usage = parseUsage(await client.request('GET', `/apis/metrics.k8s.io/v1beta1/namespaces/${ns}/pods`));
  } catch (err) {
    if (!(err instanceof KubeError)) throw err;
    metrics = false;
  }
  const withUsage = pods.map((p) => ({ ...p, containers: p.containers.map((c) => ({ ...c, ...usage.get(`${p.name}/${c.name}`) })) }));
  const events = await readEvents(client, target).catch((): EventRow[] => []);
  return { pods: withUsage, metrics, events };
}

/** The Runtime tab: pods with their containers, usage and restarts, then recent events; read-only. */
export function renderRuntime(view: RuntimeView | { error: string }, target: RuntimeTarget): string {
  if ('error' in view) return `<p class="error">${escape('Cannot read what ' + target.name + ' runs: ' + view.error)}</p>`;
  const rows = view.pods.flatMap((p) => p.containers.length ? p.containers.map((c, i) => containerRow(p, c, i === 0)) : [[escape(p.name), badge(p.phase, 'warn', 'The pod has no containers reported yet.'), '', '', '', '']]);
  const usage = view.metrics ? '' : note('Usage is unavailable: this cluster serves no metrics API, or this account may not read it.');
  const pods = section('Pods', table(['Pod', 'Phase', 'Container', 'Restarts', 'CPU', 'Memory'], rows, 'No pods found for ' + target.name + '.'));
  return `${note('Read-only: what the object runs, read from the cluster.')}${usage}${pods}${renderEvents(view.events)}`;
}

function containerRow(pod: PodRow, c: ContainerRow, first: boolean): string[] {
  const phase = badge(pod.phase, pod.phase === 'Running' ? 'good' : 'warn', 'The pod phase Kubernetes reports.');
  return [first ? escape(pod.name) : '', first ? phase : '', escape(c.name), escape(c.restarts), escape(c.cpu ?? ''), escape(c.memory ?? '')];
}

/** Reads the runtime for a page, or the reason it could not be read. */
export async function runtimeOrError(client: KubeTransport, target: RuntimeTarget): Promise<RuntimeView | { error: string }> {
  try {
    return await readRuntime(client, target);
  } catch (err) {
    return { error: errorText(err) };
  }
}
