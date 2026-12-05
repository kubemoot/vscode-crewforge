import { checkName } from '../k8s/paths';
import { KubeError, type KubeTransport } from '../k8s/request';
import { CREW_LABEL } from '../crew/related';
import { errorText } from '../views/errors';
import { ACTIONS } from '../definitions';
import { badge, escape, note, section, table } from './html';
import { readEvents, renderEvents, type EventRow } from './describe';

/** One container of a pod: its image, whether it is ready, how often it restarted, its state, and what it uses when the metrics API says. */
export interface ContainerRow {
  name: string;
  image: string;
  ready: boolean;
  restarts: number;
  /** What the container is doing in kubectl's words: Running, Waiting: ImagePullBackOff, Terminated: Completed. */
  state: string;
  /** Whether an earlier run of the container left logs worth reading (it restarted). */
  previous: boolean;
  cpu?: string;
  memory?: string;
}

/** One pod the object runs, with the columns `kubectl get pods` shows and its containers. */
export interface PodRow {
  name: string;
  namespace: string;
  /** Ready containers over all containers, as `1/2`. */
  ready: string;
  /** What kubectl's STATUS column shows: Running, ImagePullBackOff, Completed, Init:0/1, Terminating. */
  status: string;
  restarts: number;
  /** When the pod was created, ISO 8601; the page shows it as an age. */
  created?: string;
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

interface ContainerState {
  waiting?: { reason?: string };
  running?: object;
  terminated?: { reason?: string; exitCode?: number; signal?: number };
}

interface ContainerStatus {
  name?: string;
  image?: string;
  ready?: boolean;
  restartCount?: number;
  state?: ContainerState;
}

interface PodObject {
  metadata?: { name?: string; namespace?: string; labels?: Record<string, string>; ownerReferences?: OwnerRef[]; creationTimestamp?: string; deletionTimestamp?: string };
  spec?: { containers?: { name?: string; image?: string }[] };
  status?: { phase?: string; reason?: string; initContainerStatuses?: ContainerStatus[]; containerStatuses?: ContainerStatus[] };
}

/** The reason a terminated container gives, as kubectl words it: the reason, else Signal:n, else ExitCode:n. */
function terminatedReason(t: NonNullable<ContainerState['terminated']>): string {
  if (t.reason) return t.reason;
  return t.signal ? `Signal:${t.signal}` : `ExitCode:${t.exitCode ?? 0}`;
}

/** One init container's STATUS word, or undefined when it has finished cleanly. */
function initWord(c: ContainerStatus, i: number, total: number): string | undefined {
  const t = c.state?.terminated;
  if (t) return t.exitCode === 0 ? undefined : `Init:${terminatedReason(t)}`;
  const waiting = c.state?.waiting?.reason;
  return waiting && waiting !== 'PodInitializing' ? `Init:${waiting}` : `Init:${i}/${total}`;
}

/** What `kubectl get pods` shows in STATUS for the init containers, or undefined when they are all done. */
function initStatus(pod: PodObject): string | undefined {
  const inits = pod.status?.initContainerStatuses ?? [];
  return inits.map((c, i) => initWord(c, i, inits.length)).find((word) => word !== undefined);
}

/** The STATUS word of the container kubectl lets win: the first that waits or ended, reading from the last. */
function containersWord(statuses: ContainerStatus[]): string | undefined {
  let word: string | undefined;
  for (const c of [...statuses].reverse()) {
    if (c.state?.waiting?.reason) word = c.state.waiting.reason;
    else if (c.state?.terminated) word = terminatedReason(c.state.terminated);
  }
  return word;
}

/** The pod's own reason, else its phase. */
function baseStatus(pod: PodObject): string {
  return pod.status?.reason || pod.status?.phase || 'Unknown';
}

/** What `kubectl get pods` shows in STATUS: the pod's reason or phase, then init containers, then the first container that waits or ended badly, then Terminating. */
export function podStatus(pod: PodObject): string {
  if (pod.metadata?.deletionTimestamp) return pod.status?.reason === 'NodeLost' ? 'Unknown' : 'Terminating';
  return initStatus(pod) ?? containersWord(pod.status?.containerStatuses ?? []) ?? baseStatus(pod);
}

/** One container's state in words: Running, Waiting: ImagePullBackOff, Terminated: Completed. */
function stateWords(c: ContainerStatus | undefined): string {
  if (!c?.state) return 'Waiting';
  if (c.state.running) return 'Running';
  if (c.state.terminated) return `Terminated: ${terminatedReason(c.state.terminated)}`;
  return c.state.waiting?.reason ? `Waiting: ${c.state.waiting.reason}` : 'Waiting';
}

/** An age's two largest units, as kubectl writes them: the second shows only when it is not zero. */
function twoUnits(big: number, unit: string, rest: number, restUnit: string): string {
  const tail = rest ? rest + restUnit : '';
  return big + unit + tail;
}

/** An age as kubectl writes it: 45s, 5m30s, 2h5m, 3d4h, 2y100d. */
export function age(created: string | undefined, now: number = Date.now()): string {
  const at = created ? Date.parse(created) : Number.NaN;
  if (Number.isNaN(at)) return '';
  const s = Math.max(0, Math.floor((now - at) / 1000));
  const m = Math.floor(s / 60);
  const h = Math.floor(m / 60);
  const d = Math.floor(h / 24);
  const steps: [boolean, () => string][] = [
    [s < 120, () => `${s}s`],
    [m < 10, () => twoUnits(m, 'm', s % 60, 's')],
    [h < 3, () => `${m}m`],
    [h < 8, () => twoUnits(h, 'h', m % 60, 'm')],
    [h < 48, () => `${h}h`],
    [d < 8, () => twoUnits(d, 'd', h % 24, 'h')],
    [d < 365 * 2, () => `${d}d`],
  ];
  return (steps.find(([fits]) => fits)?.[1] ?? (() => twoUnits(Math.floor(d / 365), 'y', d % 365, 'd')))();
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
    .map(podRow)
    .sort((a, b) => a.name.localeCompare(b.name));
}

function containerRow(name: string, status: ContainerStatus | undefined, image: string): ContainerRow {
  const restarts = status?.restartCount ?? 0;
  return { name, image: status?.image || image, ready: status?.ready === true, restarts, state: stateWords(status), previous: restarts > 0 };
}

/** Ready containers over all containers, as kubectl's READY column. */
function readyCount(containers: ContainerRow[]): string {
  return `${containers.filter((c) => c.ready).length}/${containers.length}`;
}

function containersOf(p: PodObject): ContainerRow[] {
  const statuses = p.status?.containerStatuses ?? [];
  const declared = p.spec?.containers ?? [];
  const names = (declared.length ? declared : statuses).map((c) => c.name ?? '');
  return names.map((name) => containerRow(name, statuses.find((c) => c.name === name), declared.find((c) => c.name === name)?.image ?? ''));
}

function podRow(p: PodObject): PodRow {
  const containers = containersOf(p);
  return {
    name: p.metadata?.name ?? '',
    namespace: p.metadata?.namespace ?? '',
    ready: readyCount(containers),
    status: podStatus(p),
    restarts: containers.reduce((sum, c) => sum + c.restarts, 0),
    created: p.metadata?.creationTimestamp,
    containers,
  };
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

/** The Runtime tab: pods as `kubectl get pods` shows them, each opening to its containers with a Logs action; read-only. */
export function renderRuntime(view: RuntimeView | { error: string }, target: RuntimeTarget, now: number = Date.now()): string {
  if ('error' in view) return `<p class="error">${escape('Cannot read what ' + target.name + ' runs: ' + view.error)}</p>`;
  const rows = view.pods.map((p) => [escape(p.namespace), podCell(p), escape(p.ready), statusBadge(p.status), escape(p.restarts), escape(age(p.created, now))]);
  const usage = view.metrics ? '' : note('Usage is unavailable: this cluster serves no metrics API, or this account may not read it.');
  const pods = section('Pods', table(['NAMESPACE', 'NAME', 'READY', 'STATUS', 'RESTARTS', 'AGE'], rows, 'No pods found for ' + target.name + '.'));
  return `${note('Read-only: what the object runs, read from the cluster. Open a pod to see its containers and read their logs.')}${usage}${pods}${renderEvents(view.events)}`;
}

const GOOD_STATUS = /^(Running|Completed|Succeeded)$/;

function statusBadge(status: string): string {
  return badge(status, GOOD_STATUS.test(status) ? 'good' : 'warn', 'What kubectl get pods shows in STATUS for this pod.');
}

/** The pod's name as a row that opens to its containers. */
function podCell(p: PodRow): string {
  const containers = p.containers.map((c) => containerLine(p, c)).join('');
  const inside = containers ? `<table class="containers"><thead><tr><th>Container</th><th>Image</th><th>Ready</th><th>Restarts</th><th>State</th><th>CPU</th><th>Memory</th><th></th></tr></thead><tbody>${containers}</tbody></table>` : note('No containers reported yet.');
  return `<details data-key="pod:${escape(p.namespace)}/${escape(p.name)}"><summary>${escape(p.name)}</summary>${inside}</details>`;
}

function containerLine(p: PodRow, c: ContainerRow): string {
  const arg = (previous: boolean) => escape(JSON.stringify({ namespace: p.namespace, pod: p.name, container: c.name, previous }));
  const logs = `<button type="button" class="link" data-action="logs" data-arg="${arg(false)}" title="${escape(ACTIONS.logs)}">Logs</button>`;
  const before = c.previous ? ` <button type="button" class="link" data-action="logs" data-arg="${arg(true)}" title="${escape(ACTIONS.previousLogs)}">Previous</button>` : '';
  const cells = [escape(c.name), escape(c.image), c.ready ? 'yes' : 'no', escape(c.restarts), escape(c.state), escape(c.cpu ?? ''), escape(c.memory ?? ''), logs + before];
  return '<tr>' + cells.map((cell) => `<td>${cell}</td>`).join('') + '</tr>';
}

/** How many lines of a container's log the document shows. */
export const LOG_TAIL_LINES = 500;

/** The API path of one container's log: the last LOG_TAIL_LINES lines, of the previous run when asked. */
export function logsPath(pod: { namespace: string; pod: string; container: string; previous?: boolean }): string {
  const ns = checkName('namespace', pod.namespace);
  const query = `container=${encodeURIComponent(pod.container)}&tailLines=${LOG_TAIL_LINES}${pod.previous ? '&previous=true' : ''}`;
  return `/api/v1/namespaces/${ns}/pods/${encodeURIComponent(pod.pod)}/log?${query}`;
}

/** Reads the runtime for a page, or the reason it could not be read. */
export async function runtimeOrError(client: KubeTransport, target: RuntimeTarget): Promise<RuntimeView | { error: string }> {
  try {
    return await readRuntime(client, target);
  } catch (err) {
    return { error: errorText(err) };
  }
}
