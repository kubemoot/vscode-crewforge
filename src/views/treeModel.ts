import type * as vscode from 'vscode';
import type { CrewCondition, CrewSummary } from '../k8s/crews';
import { mootState, type MootSummary } from '../k8s/moot';
import { capacityLine, plainStatus, retentionLines } from '../k8s/crewState';
import { TERMS } from '../definitions';
import { titleOf } from '../crew/displayName';

export interface NamespaceGroup {
  namespace: string;
  crews: CrewSummary[];
  /** The namespace's Moot, when it has one. */
  moot?: MootSummary;
}

/** Crews in namespace order, then by the name people read, then by technical name: the flat list's order. */
export function sortCrews(crews: CrewSummary[]): CrewSummary[] {
  return [...crews].sort((a, b) => a.namespace.localeCompare(b.namespace) || byTitle(a, b));
}

const byTitle = (a: CrewSummary, b: CrewSummary) => titleOf(a).localeCompare(titleOf(b)) || a.name.localeCompare(b.name);

/**
 * Groups crews by namespace, namespaces in name order, crews by the name people read, then by
 * technical name. A namespace that has a Moot shows it, and a namespace with a Moot and no crew is a group of its own.
 */
export function groupByNamespace(crews: CrewSummary[], moots: MootSummary[] = []): NamespaceGroup[] {
  const groups = new Map<string, CrewSummary[]>();
  for (const crew of crews) {
    const list = groups.get(crew.namespace) ?? [];
    list.push(crew);
    groups.set(crew.namespace, list);
  }
  // A Moot with no namespace yet stands under its own name, as Starting.
  const keyOf = (m: MootSummary): string => m.namespace || m.name;
  for (const moot of moots) if (!groups.has(keyOf(moot))) groups.set(keyOf(moot), []);
  const byNamespace = new Map(moots.map((m) => [keyOf(m), m]));
  return [...groups.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([namespace, list]) => ({ namespace, crews: [...list].sort(byTitle), ...(byNamespace.has(namespace) ? { moot: byNamespace.get(namespace) } : {}) }));
}

/** One line of the Ask picker: a namespace with its Moot, then the crews under it. */
export type AskPickEntry = { kind: 'namespace'; label: string } | { kind: 'crew'; crew: CrewSummary };

/** What a Moot's heading in the Ask picker says: the Moot's own name and how it stands; a namespace with no Moot listed is shown by its name. */
export function askPickHeading(group: NamespaceGroup): string {
  if (!group.moot) return group.namespace;
  return `${group.moot.name} · Moot ${mootState(group.moot)}`;
}

/** The Ask picker's lines as the dashboard's selector orders them: each namespace with its Moot, then its crews. */
export function askPickEntries(crews: CrewSummary[], moots: MootSummary[]): AskPickEntry[] {
  return groupByNamespace(crews, moots)
    .filter((group) => group.crews.length > 0)
    .flatMap((group): AskPickEntry[] => [{ kind: 'namespace', label: askPickHeading(group) }, ...group.crews.map((crew): AskPickEntry => ({ kind: 'crew', crew }))]);
}

/** The longest status line a tooltip carries: one short line, never a scrolling account. */
export const TOOLTIP_MAX = 100;

/** A line cut at `max` characters on a word boundary, with an ellipsis mark of three dots when it was cut. */
export function shortLine(text: string, max = TOOLTIP_MAX): string {
  const line = text.split('\n')[0].trim();
  if (line.length <= max) return line;
  const cut = line.slice(0, max - 3);
  const space = cut.lastIndexOf(' ');
  return `${(space > 20 ? cut.slice(0, space) : cut).trimEnd()}...`;
}

/** A row's tooltip: the first line of what there is to say, cut short. The page a click opens has the rest. */
export function rowTip(text: string): string {
  return shortLine(text);
}

/**
 * Gives a row its one-line hover and its screen reader label: the hover is name, kind and status (never a sentence of
 * engineering detail, which the row's page holds), and the label is the row's name and status. A message keeps its own text, cut short.
 */
export function finishRow(item: vscode.TreeItem, kind?: string): vscode.TreeItem {
  const name = typeof item.label === 'string' ? item.label : (item.label?.label ?? '');
  const status = typeof item.description === 'string' ? item.description : '';
  const after = status ? `: ${status}` : '';
  if (kind) item.tooltip = shortLine(`${name} (${kind})${after}`);
  // A Moot and a crew can share a name and a status; the screen reader label says which one the row is.
  const named = kind === 'Moot' || kind === 'Crew' ? `${kind} ${name}` : name;
  item.accessibilityInformation = { label: status ? `${named}, ${status}` : named };
  return item;
}

/** What the Moot row says beside its name: how it stands, in one or two words. */
export function mootDescription(moot: MootSummary): string {
  return mootState(moot);
}

/** The hover text of a Moot: one short status line; the page a click opens has the rest. */
export function mootTooltip(moot: MootSummary): string {
  const not = moot.conditions.find((c) => c.type === 'Ready' && c.status !== 'True')?.message;
  return shortLine(not && !moot.ready ? `${moot.name}: ${mootState(moot)}. ${not}` : `${moot.name}: ${mootState(moot)}`);
}

/**
 * The line beside a crew's name in the tree: how it stands in one or two plain words
 * ("Ready", "Waiting for an accelerator"). In the flat list the crew's Moot comes first.
 */
export function crewDescription(crew: CrewSummary, moot?: string): string {
  return [moot, plainStatus(crew).text].filter(Boolean).join(' \u00b7 ');
}

/** The hover text of a crew: one short status line. */
export function crewTooltip(crew: CrewSummary): string {
  const { text, reason } = plainStatus(crew);
  return shortLine(reason ? `${titleOf(crew)}: ${text}. ${reason}` : `${titleOf(crew)}: ${text}`);
}

/** A crew's phase as the page badge words it: plain words, not the operator's phase names. */
export function crewPhaseWords(crew: CrewSummary): string {
  return plainStatus(crew).text;
}


/** The full account of a crew as lines, for the page a click opens: its state, metadata, capacity, labels and conditions. */
export function crewDetailLines(crew: CrewSummary): string[] {
  const display = titleOf(crew);
  const lines = [display === crew.name ? '' : display, `${crew.namespace}/${crew.name}`, TERMS.crew, `Phase: ${crew.phase}${crew.ready ? ' (ready)' : ''}`];
  if (crew.coordinator) lines.push(`Coordinator: ${crew.coordinator}`);
  if (crew.message) lines.push(crew.message);
  if (crew.description) lines.push(`Description: ${crew.description}`);
  if (crew.created) lines.push(`Created: ${crew.created}`);
  return [...lines.filter(Boolean), ...capacityLines(crew), ...mapLines('Labels', crew.labels), ...conditionLines(crew.conditions)];
}

function capacityLines(crew: CrewSummary): string[] {
  return [capacityLine(crew), ...retentionLines(crew)].filter((l): l is string => l !== undefined);
}

function mapLines(title: string, map: Record<string, string> = {}): string[] {
  const entries = Object.entries(map).sort(([a], [b]) => a.localeCompare(b));
  return entries.length ? [`${title}:`, ...entries.map(([k, v]) => `  ${k}=${v}`)] : [];
}

/** The conditions of an object as indented lines under a "Conditions:" line; none for no conditions. */
export function conditionLines(conditions: CrewCondition[] = []): string[] {
  if (conditions.length === 0) return [];
  return ['Conditions:', ...conditions.map(conditionLine)];
}

function conditionLine(c: CrewCondition): string {
  const reason = c.reason ? ` (${c.reason})` : '';
  const message = c.message ? `: ${c.message}` : '';
  return `  ${c.type}=${c.status}${reason}${message}`;
}

/** "1 agent", "3 agents". */
export function agentCount(n: number): string {
  return n === 1 ? '1 agent' : `${n} agents`;
}

/** The empty state's line about a crew. */
export function crewAbout(crew: CrewSummary): string {
  const parts: string[] = [];
  if (crew.agents !== undefined) parts.push(agentCount(crew.agents));
  if (crew.coordinator) parts.push(`coordinator ${crew.coordinator}`);
  if (!crew.ready) parts.push(`phase ${crew.phase}: it may not answer yet`);
  return parts.join(', ');
}
