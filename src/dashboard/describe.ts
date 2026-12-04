import { checkName } from '../k8s/paths';
import type { KubeTransport } from '../k8s/request';
import type { CrewCondition } from '../k8s/crews';
import { badge, escape, moment, note, section, table } from './html';

/** One event about an object, as `kubectl describe` lists it. */
export interface EventRow {
  type: string;
  reason: string;
  message: string;
  count: number;
  at?: string;
}

/** How many recent events a page lists. */
export const EVENT_LIMIT = 20;

/** The object an account of events is about; an empty namespace is a cluster-scoped object. */
export interface EventTarget {
  kind: string;
  name: string;
  namespace: string;
}

/** The events API path for an object, filtered on the server by what the event is about. */
export function eventsPath(target: EventTarget): string {
  const selector = encodeURIComponent(`involvedObject.kind=${target.kind},involvedObject.name=${checkName('object name', target.name)}`);
  const base = target.namespace ? `/api/v1/namespaces/${checkName('namespace', target.namespace)}/events` : '/api/v1/events';
  return `${base}?fieldSelector=${selector}`;
}

interface EventObject {
  type?: string;
  reason?: string;
  message?: string;
  count?: number;
  lastTimestamp?: string;
  eventTime?: string;
  metadata?: { creationTimestamp?: string };
}

/** Events newest first, at most EVENT_LIMIT of them. */
export function parseEvents(body: string): EventRow[] {
  const items = (JSON.parse(body) as { items?: EventObject[] }).items ?? [];
  return items
    .map((e): EventRow => ({ type: e.type ?? 'Normal', reason: e.reason ?? '', message: e.message ?? '', count: e.count ?? 1, at: e.lastTimestamp ?? e.eventTime ?? e.metadata?.creationTimestamp }))
    .sort((a, b) => (b.at ?? '').localeCompare(a.at ?? ''))
    .slice(0, EVENT_LIMIT);
}

/** The recent events of an object. */
export async function readEvents(client: KubeTransport, target: EventTarget): Promise<EventRow[]> {
  return parseEvents(await client.request('GET', eventsPath(target)));
}

/** The Events section of an Overview or Runtime tab. */
export function renderEvents(events: EventRow[]): string {
  const rows = events.map((e) => [badge(e.type, e.type === 'Warning' ? 'warn' : 'plain', 'Normal events record what happened; Warning events record a problem.'), escape(e.reason), escape(e.message), escape(e.count), escape(moment(e.at) ?? '')]);
  return section('Events', table(['Type', 'Reason', 'Message', 'Count', 'Last seen'], rows, 'No recent events.'));
}

/** The Conditions section: each condition with its status, reason and message. */
export function renderConditions(conditions: CrewCondition[] = []): string {
  const rows = conditions.map((c) => [escape(c.type), badge(c.status, c.status === 'True' ? 'good' : 'warn', c.status === 'True' ? 'This condition holds.' : 'This condition does not hold.'), escape(c.reason ?? ''), escape(c.message ?? '')]);
  return section('Conditions', table(['Condition', 'Status', 'Reason', 'Message'], rows, 'No conditions reported.'));
}

/** A related object listed on an Overview: what it is and how it relates. */
export interface RelatedRow {
  kind: string;
  name: string;
  note?: string;
}

/** The Related objects section; says so when there are none. */
export function renderRelated(related: RelatedRow[]): string {
  if (related.length === 0) return section('Related objects', note('Nothing else is related to this object.'));
  return section('Related objects', table(['Kind', 'Name', 'Why'], related.map((r) => [escape(r.kind), escape(r.name), escape(r.note ?? '')]), 'None'));
}
