import { enabledOn, SOURCE_OBJECT_ACTIONS } from '../actionModel';
import { ACTIONS, kindTerm } from '../definitions';
import { compare } from '../source/drift';
import type { Located } from '../source/locate';
import type { Manifest, ShownFormat } from '../source/manifests';
import type { KubeTransport } from '../k8s/request';
import { renderDiffTab, renderLiveTab, renderSourceTab, tabBar, type CrewTab, type Missing } from './crewTabs';
import { actionBar, badge, escape, facts, heading, note, section, type ButtonSpec } from './html';
import { renderRuntime, runtimeOrError, type RuntimeTarget } from './runtime';

/** What a leaf object's page is about: the object's kind and name, and what its tree row left to the page. */
export interface ObjectTarget {
  kind: string;
  name: string;
  /** The Moot's space the live object is in; empty for a cluster-scoped object, undefined when it is not deployed anywhere. */
  namespace?: string;
  /** The row's short status, as the tree shows it. */
  status?: string;
  /** What the row used to say after the name (role, order, model facts), now the page's account. */
  description?: string;
  /** The longer account: why the object is listed and its facts, one per line. */
  detail: string;
}

/** What a leaf object's page shows, read once per render. */
export interface ObjectView {
  target: ObjectTarget;
  /** The objects the crew's source renders under this kind and name, where each starts in its files. */
  located?: Located[];
  /** Why there is no source to show. */
  noSource?: string;
  live?: Manifest;
  /** Why the live object is not shown: not deployed, a kind the cluster does not serve, or a failed read. */
  noLive?: string;
}

/** The tabs of a leaf's page: Runtime is the pods an Agent runs, so only an Agent has it. */
export function objectTabs(kind: string): CrewTab[] {
  return kind === 'Agent' ? ['overview', 'source', 'live', 'runtime', 'diff'] : ['overview', 'source', 'live', 'diff'];
}

/** The runtime target of a leaf: only an Agent has one, in the Moot's space it runs in. */
export function runtimeTarget(t: ObjectTarget): RuntimeTarget | undefined {
  return t.kind === 'Agent' && t.namespace ? { kind: 'Agent', name: t.name, namespace: t.namespace } : undefined;
}

const RUN_KINDS = new Set(['CrewFitness', 'CrewFitnessSuite']);

/** The page's buttons: the source object's action set, greyed with its reason when the object has no file in a source. */
export function objectButtons(v: ObjectView): ButtonSpec[] {
  const hasFile = (v.located ?? []).some((l) => l.file);
  const context = hasFile ? 'declared-object:' : 'declared';
  const titles: Record<string, string> = ACTIONS;
  const why = v.noSource ?? (RUN_KINDS.has(v.target.kind) ? 'A fitness run is made when Run Fitness starts it, so no source file holds it. The scenario it ran is in the fitness folder of the crew source.' : 'No source file declares this object.');
  const specs = SOURCE_OBJECT_ACTIONS.actions.map((a): ButtonSpec => ({ action: a.page ?? a.command, label: a.label, title: (a.page && titles[a.page]) || '', disabled: enabledOn(a, context) ? undefined : why, primary: a.page === 'editSource' }));
  return [...specs, { action: 'refresh', label: 'Refresh', title: ACTIONS.refreshPage }];
}

/** The Overview: what the object is, its status and its account. */
export function renderObjectOverview(v: ObjectView): string {
  const t = v.target;
  const rows: [string, string | undefined][] = [
    ['Kind', t.kind],
    ['Name', t.name],
    ['Moot', t.namespace || undefined],
    ['Status', t.status],
    ['Summary', t.description],
  ];
  const account = t.detail.split('\n').filter(Boolean).map((line) => `<p>${escape(line)}</p>`).join('');
  const gone = t.status === 'Missing' ? note(`${t.kind} ${t.name} is missing: the crew refers to it, and the cluster does not have it.`) : '';
  return `${gone}${section('Details', facts(rows))}${section('About', account || note('Nothing more is known about this object.'))}`;
}

/** The Source tab: the objects the source renders under this kind and name, each opening its file. */
export function renderObjectSource(v: ObjectView): string {
  if (v.noSource) return renderSourceTab({ why: v.noSource });
  const found = v.located ?? [];
  if (found.length === 0) return renderSourceTab({ why: `The source renders no ${v.target.kind} named ${v.target.name}.` });
  return renderSourceTab(found);
}

/** The Diff tab: the source's object against the live one, or why they cannot be compared. */
export function renderObjectDiff(v: ObjectView): string {
  if (v.noSource) return renderDiffTab({ why: v.noSource });
  if (v.noLive && !v.live) return renderDiffTab({ why: v.noLive });
  const rendered = (v.located ?? []).map((l) => l.manifest);
  return renderDiffTab(compare(rendered, v.live ? [v.live] : []));
}

/** The Live tab: the object as the cluster holds it, in the chosen format. */
export function renderObjectLive(v: ObjectView, raw: boolean, format: ShownFormat): string {
  const missing: Missing = { why: v.noLive ?? 'The object is not live.' };
  return renderLiveTab(v.live ? [v.live] : missing, raw, format);
}

/** The Runtime tab of an Agent: its pods, read-only. */
export async function renderObjectRuntime(v: ObjectView, client: KubeTransport): Promise<string> {
  const target = runtimeTarget(v.target);
  if (!target) return note(v.target.kind === 'Agent' ? 'The Agent is not deployed, so nothing runs for it.' : 'Only an Agent runs pods of its own.');
  return renderRuntime(await runtimeOrError(client, target), target);
}

/** Ready is good; every other status is plain. */
const statusTone = (status: string): 'good' | 'plain' => (status === 'Ready' ? 'good' : 'plain');

/** A leaf's page: its name, status, the action set, the tabs, and the shown tab. */
export function renderObjectPage(v: ObjectView, tab: CrewTab = 'overview', body?: string): string {
  const t = v.target;
  const status = t.status ? ' ' + badge(t.status, statusTone(t.status), 'How the object stands.') : '';
  const title = heading('h1', escape(t.name) + status, kindTerm(t.kind));
  return [title, note(t.kind), actionBar(objectButtons(v)), tabBar(tab, objectTabs(t.kind)), body ?? renderObjectOverview(v)].join('');
}
