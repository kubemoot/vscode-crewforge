import { enabledOn, MOOT_ACTIONS, mootContext, type ActionDef } from '../actionModel';
import { ACTIONS } from '../definitions';
import type { CrewSummary } from '../k8s/crews';
import { plainStatus } from '../k8s/crewState';
import { mootState, type MootObject, type MootSummary } from '../k8s/moot';
import { titleOf } from '../crew/displayName';
import type { Manifest, ShownFormat } from '../source/manifests';
import { renderConditions, renderEvents, renderRelated, type EventRow } from './describe';
import { Html, actionBar, badge, escape, facts, heading, moment, note, section, table, readyTone, type ButtonSpec } from './html';
import { renderLiveTab, tabBar, type CrewTab } from './crewTabs';
import { renderRuntime, runtimeOrError, type RuntimeTarget } from './runtime';
import type { KubeTransport } from '../k8s/request';
import type { IdentityView } from '../identity/crewIdentity';
import { identityLine } from '../identity/line';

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
  /** Why the events are not shown: no permission to read them, or the read failed. */
  eventsNote?: string;
  /** Why the Moot could not be read, in words. */
  error?: string;
  /** Who CrewForge acts as at the Moot's door. */
  identity?: IdentityView;
  /** The Moot this page showed is no longer on the cluster: it was deleted. */
  gone?: boolean;
}

/** Why a Moot action is not available: the Moot object or its crews are missing. */
function mootWhy(v: Pick<MootView, 'object' | 'crews'>, page: string): string {
  const noObject = 'The operator has not made this Moot yet, so there is no manifest to change or delete.';
  const noCrews = 'This Moot has no crews yet.';
  if (v.object?.metadata?.deletionTimestamp) return 'The operator is deleting this Moot, its crews and its data.';
  if (page === 'edit' || page === 'delete') return v.object ? noCrews : noObject;
  return noCrews;
}

/** Why a button is greyed: the table's condition for the Moot's state, and for Sign In that the door asks for a sign-in and there is none. */
function disabledReason(v: Pick<MootView, 'object' | 'crews' | 'identity'>, a: ActionDef, context: string): string | undefined {
  if (a.page === 'signIn') return identityLine(v.identity)?.signIn ? undefined : signInWhy(v.identity);
  return enabledOn(a, context) ? undefined : mootWhy(v, a.page ?? '');
}

/** Why Sign In is not available: there is nothing to sign in to, or the sign-in is already made. */
function signInWhy(identity?: IdentityView): string {
  if (!identity) return 'CrewForge has not read how this Moot checks who is asking.';
  if (identity.mode === 'kubernetes') return 'This Moot takes Kubernetes tokens, so there is nothing to sign in to.';
  if (identity.mode === 'blocked') return 'CrewForge cannot sign in to this Moot: its sign-in is not usable.';
  return 'You are already signed in.';
}

/** The Moot's page buttons: its action set, Ask as the primary one, an action the table does not enable here greyed with its reason as text. */
export function mootButtons(v: Pick<MootView, 'object' | 'crews' | 'identity'>): ButtonSpec[] {
  const context = mootContext(v.object !== undefined, v.crews.length, v.object?.metadata?.deletionTimestamp !== undefined);
  const titles: Record<string, string> = ACTIONS;
  const specs = MOOT_ACTIONS.actions.map((a): ButtonSpec => ({ action: a.page ?? a.command, label: a.label, title: (a.page && titles[a.page]) || '', disabled: disabledReason(v, a, context), primary: a.primary }));
  return [...specs, { action: 'refresh', label: 'Refresh', title: ACTIONS.refreshPage }];
}

function stateBadge(v: MootView): string {
  if (v.gone) return badge('Deleted', 'warn', 'This Moot is no longer on the cluster.');
  if (v.object?.metadata?.deletionTimestamp) return badge('Deleting', 'warn', 'The operator is removing this Moot, its crews and its data.');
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

/** The door's address as plain text with a Copy button, never a link: it is an address for a client to use. */
function doorValue(address: string): Html {
  return new Html(`${escape(address)} <button type="button" class="link" data-action="copyDoor" title="Copy the door address">Copy</button>`);
}

const signIn = (issuer?: string): string => (issuer ? `people sign in at ${issuer}` : 'Kubernetes tokens');

/** The Events section: the events, or why there are none to show. */
function eventsSection(v: MootView): string {
  return v.eventsNote ? section('Events', note(v.eventsNote)) : renderEvents(v.events, v.summary?.conditions);
}

/** The Overview tab: a describe-style account of the Moot: its door and sign-in, its crews, conditions, and events. */
export function renderMootOverview(v: MootView): string {
  if (v.error) return `<p class="error">${escape('Cannot read the Moot ' + v.name + ': ' + v.error)}</p>`;
  const s = v.summary;
  const head = facts([
    ['Door', s?.doorAddress ? doorValue(s.doorAddress) : 'not up yet'],
    ['Sign-in', signIn(s?.issuer)],
    ['Name pattern for its space', v.object?.spec?.namespacePattern],
    ['Created', moment(s?.created)],
  ]);
  const events = eventsSection(v);
  const related = renderRelated(v.crews.map((c) => ({ kind: 'Crew', name: titleOf(c), note: 'runs in this Moot' })));
  const learn = `<p class="muted">The name ${escape(v.name)} is a Kubernetes name and cannot be changed. <button type="button" class="link" data-action="learnNames" title="Opens the Kubernetes page on names">Learn more about names</button></p>`;
  return `${section('Crews', crewsTable(v.crews))}${section('Details', head + learn)}${renderConditions(s?.conditions)}${events}${related}`;
}

/** A Moot's page: its name and state, the action set, the tabs, and the shown tab. */
export function renderMootPage(v: MootView, tab: CrewTab = 'overview', body?: string): string {
  const title = heading('h1', escape(v.name) + ' ' + stateBadge(v), undefined);
  if (v.gone) return title + note(`The Moot ${v.name} was deleted from ${v.context}, with its crews and its data.`);
  const where = note('In ' + v.context);
  const line = identityLine(v.identity);
  const who = line ? note(line.text) : '';
  return [title, where, who, actionBar(mootButtons(v)), tabBar(tab, MOOT_TABS), body ?? renderMootOverview(v)].join('');
}

/** The manifest of the Moot's one object, as the Live tab shows it; none until the operator has made it. */
export function mootLiveObjects(v: MootView): Manifest[] {
  if (!v.object) return [];
  return [{ apiVersion: 'kubemoot.ai/v1alpha1', kind: 'Moot', metadata: { name: v.name, ...(v.object.metadata ?? {}) }, spec: v.object.spec, status: v.object.status } as unknown as Manifest];
}

/** The manifest the Live tab shows for a Moot, which has the one object. */
export function mootLiveBody(v: MootView, raw: boolean, format: ShownFormat): string {
  if (!v.object) return note('The operator has not made this Moot object yet.');
  return renderLiveTab(mootLiveObjects(v), raw, format);
}

/** The Runtime tab of a Moot: the pods of its own namespace, read-only. */
export async function mootRuntimeBody(v: MootView, client: KubeTransport): Promise<string> {
  const namespace = v.summary?.namespace;
  if (!namespace) return note('The operator has not set up this Moot yet, so nothing runs for it.');
  const target: RuntimeTarget = { kind: 'Moot', name: v.name, namespace };
  return renderRuntime(await runtimeOrError(client, target), target);
}
