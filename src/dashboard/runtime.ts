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

interface PodObject {
  metadata?: { name?: string; labels?: Record<string, string>; ownerReferences?: { name?: string }[] };
  status?: { phase?: string; containerStatuses?: { name?: string; ready?: boolean; restartCount?: number }[] };
}

/** Whether a pod belongs to the object (every pod of a Moot's own namespace is the Moot's): a Kubemoot crew label, a label or owner with the object's name, or a name that starts with it. */
export function runsFor(pod: PodObject, target: RuntimeTarget): boolean {
  if (target.kind === 'Moot') return true;
  const labels = pod.metadata?.labels ?? {};
  if (target.kind === 'Crew') return labels[CREW_LABEL] === target.name;
  return namedFor(pod, target.name);
}

/** A pod whose name starts with the object's name, or whose label or owner is that name. */
function namedFor(pod: PodObject, name: string): boolean {
  const owned = (pod.metadata?.ownerReferences ?? []).some((o) => o.name === name);
  return (pod.metadata?.name ?? '').startsWith(name + '-') || Object.values(pod.metadata?.labels ?? {}).includes(name) || owned;
}

/** The pods of a namespace the object runs, as rows. */
export function parsePods(body: string, target: RuntimeTarget): PodRow[] {
  const items = (JSON.parse(body) as { items?: PodObject[] }).items ?? [];
  return items
    .filter((p) => runsFor(p, target))
    .map((p) => ({
      name: p.metadata?.name ?? '',
      phase: p.status?.phase ?? 'Unknown',
      containers: (p.status?.containerStatuses ?? []).map((c) => ({ name: c.name ?? '', ready: c.ready === true, restarts: c.restartCount ?? 0 })),
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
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
  const pods = parsePods(await client.request('GET', `/api/v1/namespaces/${ns}/pods`), target);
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

/**
 * The seam where Grafana panels are embedded once the dashboard seam lands: a function from what the page shows to the markup
 * of the matching panels, or undefined to use the plain view below. Nothing is embedded yet, so this answers undefined.
 */
export function grafanaPanels(_target: RuntimeTarget): string | undefined {
  return undefined;
}

/** The Runtime tab: pods with their containers, usage and restarts, then recent events; read-only. */
export function renderRuntime(view: RuntimeView | { error: string }, target: RuntimeTarget): string {
  if ('error' in view) return `<p class="error">${escape('Cannot read what ' + target.name + ' runs: ' + view.error)}</p>`;
  const panels = grafanaPanels(target);
  if (panels) return panels;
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
