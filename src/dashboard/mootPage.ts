import { MOOT_ACTIONS } from '../actionModel';
import { ACTIONS } from '../definitions';
import type { CrewSummary } from '../k8s/crews';
import { plainStatus } from '../k8s/crewState';
import { mootState, type MootObject, type MootSummary } from '../k8s/moot';
import { titleOf } from '../crew/displayName';
import type { Manifest, ShownFormat } from '../source/manifests';
import { renderConditions, renderEvents, renderRelated, type EventRow } from './describe';
import { actionBar, badge, escape, facts, heading, moment, note, section, table, readyTone, type ButtonSpec } from './html';
import { renderLiveTab, tabBar, type CrewTab } from './crewTabs';
import { renderRuntime, runtimeOrError, type RuntimeTarget } from './runtime';
import type { KubeTransport } from '../k8s/request';

/** The tabs of a Moot's page. */
export const MOOT_TABS: readonly CrewTab[] = ['overview', 'live', 'runtime'];

/** What a Moot's page shows. */
export interface MootView {
  name: string;
  /** The Moot as the cluster holds it; absent for a Moot the operator has not made yet. */
  object?: MootObject;
  summary?: MootSummary;
  crews: CrewSummary[];
  context: string;
  events: EventRow[];
  /** Why the Moot could not be read, in words. */
  error?: string;
}

/** The Moot's page buttons: its action set, Ask as the primary one, an unavailable action greyed with its reason as text. */
export function mootButtons(v: Pick<MootView, 'object' | 'crews'>): ButtonSpec[] {
  const noObject = 'The operator has not made this Moot yet, so there is no manifest to change or delete.';
  const noCrews = 'This Moot has no crews yet.';
  const why: Record<string, string | undefined> = {
    ask: v.crews.length ? undefined : noCrews,
    memory: v.crews.length ? undefined : noCrews,
    edit: v.object ? undefined : noObject,
    delete: v.object ? undefined : noObject,
  };
  const titles: Record<string, string> = ACTIONS;
  const specs = MOOT_ACTIONS.actions.map((a): ButtonSpec => ({ action: a.page ?? a.command, label: a.label, title: (a.page && titles[a.page]) || '', disabled: why[a.page ?? ''], primary: a.primary }));
  return [...specs, { action: 'refresh', label: 'Refresh', title: ACTIONS.refreshPage }];
}

function stateBadge(v: MootView): string {
  if (!v.summary) return badge('Starting', 'warn', 'The operator has not reported this Moot yet.');
  return badge(mootState(v.summary), readyTone(v.summary.ready), 'How the operator reports this Moot.');
}

function crewsTable(crews: CrewSummary[]): string {
  const rows = crews.map((c) => {
    const { text } = plainStatus(c);
    const id = escape(c.namespace + '/' + c.name);
    const open = `<button type="button" class="link" data-action="openCrew" data-arg="${id}" title="Open the page of ${escape(titleOf(c))}">${escape(titleOf(c))}</button>`;
    return [open, badge(text, readyTone(text === 'Ready'), 'How the crew stands.')];
  });
  return table(['Crew', 'Status'], rows, 'No crews in this Moot yet.');
}

/** The Overview tab: a describe-style account of the Moot: its door and sign-in, its crews, conditions, and events. */
export function renderMootOverview(v: MootView): string {
  if (v.error) return `<p class="error">${escape('Cannot read the Moot ' + v.name + ': ' + v.error)}</p>`;
  const s = v.summary;
  const head = facts([
    ['Door', s?.doorAddress ?? 'not up yet'],
    ['Sign-in', s?.issuer ? `people sign in at ${s.issuer}` : 'Kubernetes tokens'],
    ['namespacePattern', v.object?.spec?.namespacePattern],
    ['Created', moment(s?.created)],
  ]);
  const related = renderRelated(v.crews.map((c) => ({ kind: 'Crew', name: titleOf(c), note: 'runs in this Moot' })));
  return `${section('Crews', crewsTable(v.crews))}${section('Details', head)}${renderConditions(s?.conditions)}${renderEvents(v.events)}${related}`;
}

/** A Moot's page: its name and state, the action set, the tabs, and the shown tab. */
export function renderMootPage(v: MootView, tab: CrewTab = 'overview', body?: string): string {
  const title = heading('h1', escape(v.name) + ' ' + stateBadge(v), undefined);
  const where = note('In ' + v.context);
  return [title, where, actionBar(mootButtons(v)), tabBar(tab, MOOT_TABS), body ?? renderMootOverview(v)].join('');
}

/** The manifest the Live tab shows for a Moot, which has the one object. */
export function mootLiveBody(v: MootView, raw: boolean, format: ShownFormat): string {
  if (!v.object) return note('The operator has not made this Moot object yet.');
  const manifest = { apiVersion: 'kubemoot.ai/v1alpha1', kind: 'Moot', metadata: { name: v.name, ...(v.object.metadata ?? {}) }, spec: v.object.spec, status: v.object.status } as unknown as Manifest;
  return renderLiveTab([manifest], raw, format);
}

/** The Runtime tab of a Moot: the pods of its own namespace, read-only. */
export async function mootRuntimeBody(v: MootView, client: KubeTransport): Promise<string> {
  const namespace = v.summary?.namespace;
  if (!namespace) return note('The operator has not set up this Moot yet, so nothing runs for it.');
  const target: RuntimeTarget = { kind: 'Moot', name: v.name, namespace };
  return renderRuntime(await runtimeOrError(client, target), target);
}
