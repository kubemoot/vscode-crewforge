import type { CrewCondition, CrewSummary } from '../k8s/crews';
import type { MootSummary } from '../k8s/moot';
import { capacityLine, retentionLines } from '../k8s/crewState';
import { TERMS } from '../definitions';
import { titleOf } from '../crew/displayName';
import { provenanceOf } from '../source/provenance';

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
  for (const moot of moots) if (!groups.has(moot.namespace)) groups.set(moot.namespace, []);
  const byNamespace = new Map(moots.map((m) => [m.namespace, m]));
  return [...groups.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([namespace, list]) => ({ namespace, crews: [...list].sort(byTitle), ...(byNamespace.has(namespace) ? { moot: byNamespace.get(namespace) } : {}) }));
}

/** How a Moot stands, in a word. */
function mootState(moot: MootSummary): string {
  if (moot.ready) return 'Ready';
  return moot.doorAddress ? 'Not ready' : 'Starting';
}

/** One line of the Ask picker: a namespace with its Moot, then the crews under it. */
export type AskPickEntry = { kind: 'namespace'; label: string } | { kind: 'crew'; crew: CrewSummary };

/** What a namespace's heading in the Ask picker says: the namespace, then its Moot and how it stands when the Moot is listed. */
export function askPickHeading(group: NamespaceGroup): string {
  if (!group.moot) return group.namespace;
  return `${group.namespace} · Moot ${mootState(group.moot)}`;
}

/** The Ask picker's lines as the dashboard's selector orders them: each namespace with its Moot, then its crews. */
export function askPickEntries(crews: CrewSummary[], moots: MootSummary[]): AskPickEntry[] {
  return groupByNamespace(crews, moots)
    .filter((group) => group.crews.length > 0)
    .flatMap((group): AskPickEntry[] => [{ kind: 'namespace', label: askPickHeading(group) }, ...group.crews.map((crew): AskPickEntry => ({ kind: 'crew', crew }))]);
}

/** What the Moot row says beside its name: how it stands, its crews and, in the flat list, its namespace. */
export function mootDescription(moot: MootSummary, flat = false): string {
  const state = mootState(moot);
  const crews = moot.crews === 1 ? '1 crew' : `${moot.crews} crews`;
  return [flat ? moot.namespace : '', state, crews].filter(Boolean).join(' · ');
}

/** The hover text of a Moot: where its door is, who signs in where, and its conditions. */
export function mootTooltip(moot: MootSummary): string {
  const lines = [`Moot ${moot.namespace}/${moot.name}`, TERMS.mootResource, `Door: ${moot.doorAddress ?? 'not up yet'}`];
  lines.push(moot.issuer ? `People sign in at: ${moot.issuer}` : 'People sign in with Kubernetes tokens');
  if (moot.created) lines.push(`Created: ${moot.created}`);
  return [...lines, ...conditionLines(moot.conditions)].join('\n');
}

/**
 * The line beside a crew's name in the tree: where it is, then its phase, agents, and chart
 * version. Grouped under its namespace, where is its technical name when people read
 * another; in the flat list it is the namespace, with the technical name after a slash.
 */
export function crewDescription(crew: CrewSummary, flat = false): string {
  const technical = titleOf(crew) === crew.name ? '' : crew.name;
  const where = flat ? [crew.namespace, technical].filter(Boolean).join('/') : technical;
  return [where, crewState(crew)].filter(Boolean).join(' · ');
}

/** A crew's phase, agents, and chart version: "Ready, 2 agents, v0.1.0". */
export function crewState(crew: CrewSummary): string {
  const version = provenanceOf(crew).chartVersion;
  const parts = [crew.phase];
  if (crew.agents !== undefined) parts.push(agentCount(crew.agents));
  if (version) parts.push(version.startsWith('v') ? version : `v${version}`);
  return parts.join(', ');
}

/** "1 agent", "3 agents". */
export function agentCount(n: number): string {
  return n === 1 ? '1 agent' : `${n} agents`;
}

/** The hover text of a crew: its state, then its metadata; the archetype comes from its CrewSchedulingPolicy once known. */
export function crewTooltip(crew: CrewSummary, archetype?: string): string {
  const display = titleOf(crew);
  const lines = [display === crew.name ? '' : display, `${crew.namespace}/${crew.name}`, TERMS.crew, `Phase: ${crew.phase}${crew.ready ? ' (ready)' : ''}`];
  if (crew.coordinator) lines.push(`Coordinator: ${crew.coordinator}`);
  if (crew.message) lines.push(crew.message);
  if (crew.description) lines.push(`Description: ${crew.description}`);
  lines.push(`Namespace: ${crew.namespace}`);
  if (crew.created) lines.push(`Created: ${crew.created}`);
  if (archetype) lines.push(`Archetype: ${archetype}`);
  return [...lines.filter(Boolean), ...capacityLines(crew), ...mapLines('Labels', crew.labels), ...conditionLines(crew.conditions)].join('\n');
}

function capacityLines(crew: CrewSummary): string[] {
  return [capacityLine(crew), ...retentionLines(crew)].filter((l): l is string => l !== undefined);
}

function mapLines(title: string, map: Record<string, string> = {}): string[] {
  const entries = Object.entries(map).sort(([a], [b]) => a.localeCompare(b));
  return entries.length ? [`${title}:`, ...entries.map(([k, v]) => `  ${k}=${v}`)] : [];
}

function conditionLines(conditions: CrewCondition[] = []): string[] {
  if (conditions.length === 0) return [];
  return ['Conditions:', ...conditions.map(conditionLine)];
}

function conditionLine(c: CrewCondition): string {
  const reason = c.reason ? ` (${c.reason})` : '';
  const message = c.message ? `: ${c.message}` : '';
  return `  ${c.type}=${c.status}${reason}${message}`;
}

/** The empty state's line about a crew. */
export function crewAbout(crew: CrewSummary): string {
  const parts: string[] = [];
  if (crew.agents !== undefined) parts.push(agentCount(crew.agents));
  if (crew.coordinator) parts.push(`coordinator ${crew.coordinator}`);
  if (!crew.ready) parts.push(`phase ${crew.phase}: it may not answer yet`);
  return parts.join(', ');
}
