import type { ConnectionInfo } from '../connectionInfo';
import { CREW_LABEL, toAgent } from '../crew/details';
import { titleOf } from '../crew/displayName';
import type { CrewSummary } from '../k8s/crews';
import type { KubeTransport } from '../k8s/request';
import { listKind, type KubemootKind } from '../source/live';
import { provenanceOf } from '../source/provenance';
import { ACTIONS, HEADINGS, TERMS } from '../definitions';
import { mootState, type MootSummary } from '../k8s/moot';
import { groupByNamespace } from '../views/treeModel';
import { tabBar, type CrewTab } from './crewTabs';
import { badge, buttons, crewPhaseBadge, heading, escape, moment, note, readyTone, SELECT_CONTEXT_BUTTON, table, type ButtonSpec } from './html';

/** One deployed crew as the overview lists it. */
export interface OverviewRow {
  crew: CrewSummary;
  agentsReady?: number;
  agentsTotal?: number;
  lastDeploy?: string;
  /** The question of a turn running now in an open chat. */
  active?: string;
  /** How many problems CrewForge's recent saved turns with the crew hold. */
  problems: number;
}

export interface OverviewView {
  connection: ConnectionInfo;
  rows: OverviewRow[];
  /** The Moots the account may view, so a Moot with no crews is listed too. */
  moots?: MootSummary[];
  error?: string;
}

/** Ready and total agents per crew, by `namespace/crew`, one Agent list per namespace; undefined for a namespace that cannot be read. */
export async function agentCounts(client: KubeTransport, kinds: Map<string, KubemootKind>, namespaces: string[]): Promise<Map<string, { ready: number; total: number }>> {
  const counts = new Map<string, { ready: number; total: number }>();
  const kind = kinds.get('Agent');
  if (!kind) return counts;
  await Promise.all(
    [...new Set(namespaces)].map(async (namespace) => {
      const agents = await listKind(client, kind, namespace).catch(() => []);
      for (const a of agents) {
        const key = `${namespace}/${a.metadata.labels?.[CREW_LABEL] ?? ''}`;
        const c = counts.get(key) ?? { ready: 0, total: 0 };
        c.total++;
        if (toAgent(a).ready) c.ready++;
        counts.set(key, c);
      }
    }),
  );
  return counts;
}

/** When a crew was last deployed: CrewForge's stamp, else the operator's revision record, else its creation. */
export function lastDeployOf(crew: CrewSummary): string | undefined {
  return provenanceOf(crew).deployedAt ?? crew.revisions?.[0]?.deployedAt ?? crew.created;
}

/**
 * The Moots view's page: the Moots and their crews first, the thing a person came for; the connection
 * is one compact line, with the full facts behind the Connection Info button.
 */
export function renderOverview(v: OverviewView, tab: CrewTab = 'overview'): string {
  const title = heading('h1', 'Moots', HEADINGS.Moots);
  const compact = `<p class="muted connection">${escape(connectionLine(v.connection))}</p>`;
  const select: ButtonSpec[] = v.connection.unreachable ? [{ ...SELECT_CONTEXT_BUTTON, primary: true }] : [];
  const top = buttons([
    ...select,
    { action: 'refresh', label: 'Refresh', title: ACTIONS.refreshCrews },
    { action: 'connection', label: 'Connection Info', title: ACTIONS.connection },
  ]);
  const head = `${title}${compact}${top}${tabBar(tab, OVERVIEW_TABS)}`;
  if (tab === 'runtime') return `${head}${note('The Runtime tab shows the Grafana overview panels once the dashboard seam lands. Open a Moot for the pods it runs.')}`;
  if (v.connection.unreachable) return `${head}${unreachableText(v.connection)}${note('No Moots are listed until CrewForge can reach the cluster.')}`;
  const error = v.error ? `<p class="error">${escape('Cannot list the crews: ' + v.error)}</p>` : '';
  return `${head}${error}${mootSections(v)}`;
}

/** The tabs of the Moots page. */
export const OVERVIEW_TABS: readonly CrewTab[] = ['overview', 'runtime'];

/** Each Moot with its crews, Moots by name; a Moot with no crews says so. */
function mootSections(v: OverviewView): string {
  const groups = groupByNamespace(v.rows.map((r) => r.crew), v.moots ?? []);
  if (groups.length === 0) return note('No Moots or crews in what this kubeconfig can see.');
  const byCrew = new Map(v.rows.map((r) => [`${r.crew.namespace}/${r.crew.name}`, r]));
  return groups
    .map((g) => {
      const name = g.moot?.name ?? g.namespace;
      const state = g.moot ? badge(mootState(g.moot), readyTone(g.moot.ready), 'How the operator reports this Moot.') : badge('Starting', 'warn', 'The operator has not reported this Moot yet.');
      const open = `<button type="button" class="link" data-action="openMoot" data-arg="${escape(g.namespace)}" title="Open the page of the Moot ${escape(name)}">${escape(name)}</button>`;
      const rows = g.crews.map((c) => rowCells(byCrew.get(c.namespace + '/' + c.name) as OverviewRow));
      return `<section>${heading('h2', open + ' ' + state, TERMS.mootResource)}${withoutEmptyColumns(HEAD, rows)}</section>`;
    })
    .join('');
}

/** A Moot's crew table without the columns that are empty for every crew; the Crew and Status columns always stay. */
export function withoutEmptyColumns(head: string[], rows: string[][]): string {
  const keep = head.map((_, i) => i < 2 || rows.some((r) => (r[i] ?? '').trim() !== ''));
  return table(head.filter((_, i) => keep[i]), rows.map((r) => r.filter((_, i) => keep[i])), 'No crews in this Moot yet.');
}

const HEAD = ['Crew', 'Status', 'Agents ready', 'Last deploy', 'Activity'];

/** The one line of connection the page keeps on top: where it reads from, and the Kubernetes version when known. */
export function connectionLine(c: ConnectionInfo): string {
  if (!c.context) return 'Not connected';
  return c.kubernetes ? `Reading from ${c.context} \u00b7 Kubernetes ${c.kubernetes}` : `Reading from ${c.context}`;
}

/** Why the cluster cannot be reached, in the words the connection gives, with the raw error after it. */
function unreachableText(c: ConnectionInfo): string {
  const detail = c.unreachableDetail ? `: ${c.unreachableDetail}` : '';
  return `<p class="error">${escape((c.unreachable ?? '') + detail)}</p>`;
}

/** The Activity cell: the problems found in recent turns, else that a turn is answering now. */
function activityCell(r: OverviewRow): string {
  if (r.problems) return badge(`${r.problems} problems`, 'bad', 'Problems found in recent saved turns with this crew; open the crew to read them.');
  return escape(r.active ? 'Answering now' : '');
}

/** The technical name beside a display name people read; nothing when the two are the same. */
function technicalName(crew: CrewSummary): string {
  return titleOf(crew) === crew.name ? '' : ' <span class="muted">' + escape(crew.name) + '</span>';
}

function rowCells(r: OverviewRow): string[] {
  const { crew } = r;
  const agents = r.agentsTotal === undefined ? '' : `${r.agentsReady ?? 0}/${r.agentsTotal}`;
  const id = `${crew.namespace}/${crew.name}`;
  const openTip = `Open the page of the ${crew.name} crew`;
  const activity = activityCell(r);
  return [
    `<button type="button" class="link" data-action="open" data-arg="${escape(id)}" title="${escape(openTip)}">${escape(titleOf(crew))}</button>${technicalName(crew)}`,
    crewPhaseBadge(crew),
    escape(agents),
    escape(moment(r.lastDeploy) ?? ''),
    activity,
  ];
}
