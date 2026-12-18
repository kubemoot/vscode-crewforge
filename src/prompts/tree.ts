import { byCodeUnits } from '../text';
import { effectiveFor, replacedBy } from './merge';
import { byLayerThenName, CREW_ARCHETYPE_LAYER, LAYERS, MOOT_ARCHETYPE_LAYER, sourceName, type Layer, type PromptFile } from './model';
import type { ArchetypeInfo, LocalSkill } from './sources';

/** What a click on a row opens. */
export type PromptOpen = { kind: 'file'; file: PromptFile } | { kind: 'effective'; agent: string } | { kind: 'skill'; skill: LocalSkill };

/** One row of the Prompt Layers view, with the rows under it. */
export interface PromptItem {
  id: string;
  label: string;
  description?: string;
  tooltip: string;
  icon: string;
  children?: PromptItem[];
  open?: PromptOpen;
  /** Set on an agent row: the agent the effective prompt is for. */
  agent?: string;
}

/** What a crew's prompts are made of, from a chart or the cluster. */
export interface CrewPrompts {
  files: PromptFile[];
  agents: string[];
  skills: LocalSkill[];
  /** Which archetypes apply to the crew; absent when the cluster serves none. */
  archetypes?: ArchetypeInfo;
}

const LAYER_TITLE: Record<Layer, string> = { base: 'Base (Kubemoot)', [MOOT_ARCHETYPE_LAYER]: 'Moot archetype', moot: 'Moot', [CREW_ARCHETYPE_LAYER]: 'Crew archetype', crew: 'Crew', agent: 'Agent' };
const LAYER_ICON: Record<Layer, string> = { base: 'library', [MOOT_ARCHETYPE_LAYER]: 'extensions', moot: 'organization', [CREW_ARCHETYPE_LAYER]: 'extensions', crew: 'symbol-namespace', agent: 'person' };
const EFFECTIVE_LABEL = 'Effective prompt';

const plural = (n: number, one: string): string => `${n} ${one}${n === 1 ? '' : 's'}`;

function fileIcon(f: PromptFile, replaces: boolean): string {
  if (f.error) return 'error';
  return replaces ? 'replace-all' : 'markdown';
}

/** One file as a row: its name, what it is for, and which lower file it replaces. */
export function fileItem(f: PromptFile, all: PromptFile[], scope: string): PromptItem {
  const replaced = replacedBy(all, f);
  const overrides = replaced ? ` - overrides ${replaced.layer}` : '';
  const where = f.role ? `${f.layer} layer, role ${f.role}` : `${f.layer} layer`;
  const roleText = f.role ? ` - role ${f.role}` : '';
  const tip = [`${f.file}: ${where}, use ${f.use}.`, f.archetype ? `Archetype ${f.archetype}.` : undefined, f.meta.description, replaced ? `It replaces ${replaced.file} of the ${replaced.layer} layer (${sourceName(replaced)}).` : undefined, f.error ? `The operator leaves this module out: ${f.error}.` : undefined, ...f.notes]
    .filter(Boolean)
    .join('\n');
  return { id: `${scope}/${f.layer}/${f.agent ?? ''}/${f.role ?? ''}/${f.file}/${sourceName(f)}`, label: f.file, description: f.error ? 'left out by the operator' : `${f.use}${roleText}${overrides}`, tooltip: tip, icon: fileIcon(f, replaced !== undefined), open: { kind: 'file', file: f } };
}

function layerGroup(layer: Layer, files: PromptFile[], all: PromptFile[], scope: string): PromptItem[] {
  const own = files.filter((f) => f.layer === layer).sort(byLayerThenName);
  if (own.length === 0) return [];
  const id = `${scope}/${layer}`;
  const tooltip = `${LAYER_TITLE[layer]} layer: ${plural(own.length, 'file')}.`;
  return [{ id, label: LAYER_TITLE[layer], description: plural(own.length, 'file'), tooltip, icon: LAYER_ICON[layer], children: own.map((f) => fileItem(f, all, scope)) }];
}

function agentGroup(agent: string, all: PromptFile[], scope: string, roleNote?: string): PromptItem {
  const own = all.filter((f) => f.layer === 'agent' && (f.agent === agent || f.scope?.includes(agent))).sort(byLayerThenName);
  const id = `${scope}/agent/${agent}`;
  const effective: PromptItem = { id: `${id}/effective`, label: EFFECTIVE_LABEL, description: 'merged, read-only', tooltip: `The merged prompt ${agent} reads, with the file and layer of each part.`, icon: 'eye', open: { kind: 'effective', agent }, agent };
  return { id, label: agent, description: [own.length ? `agent layer, ${plural(own.length, 'file')}` : 'no agent-layer files', roleNote ? 'role not declared by the archetype' : undefined].filter(Boolean).join(', '), tooltip: [`Agent ${agent}`, roleNote].filter(Boolean).join('\n'), icon: LAYER_ICON.agent, agent, children: [effective, ...own.map((f) => fileItem(f, all, scope))] };
}

/** Agent-layer files that name no agent: kept visible, with their note, since no agent reads them. */
function unassigned(all: PromptFile[], scope: string): PromptItem[] {
  const orphans = all.filter((f) => f.layer === 'agent' && !f.agent && !f.scope).sort(byLayerThenName);
  if (orphans.length === 0) return [];
  const title = 'Agent layer, no agent';
  return [{ id: `${scope}/agent-none`, label: title, description: plural(orphans.length, 'file'), tooltip: 'Agent-layer files with no agent label: no agent reads them.', icon: LAYER_ICON.agent, children: orphans.map((f) => fileItem(f, all, scope)) }];
}

function skillGroup(skills: LocalSkill[], scope: string): PromptItem[] {
  if (skills.length === 0) return [];
  const children = skills.map((s): PromptItem => ({ id: `${scope}/skill/${s.name}`, label: s.name, description: s.description, tooltip: `${s.name}: a skill, loaded on demand, never merged.`, icon: 'tools', open: { kind: 'skill', skill: s } }));
  return [{ id: `${scope}/skills`, label: 'Skills', description: plural(skills.length, 'skill'), tooltip: 'Skills load on demand; they are listed here and are not part of the merge.', icon: 'tools', children }];
}

/** The row that says which archetypes apply to a crew, with the notes (an install default used, an archetype not installed or not allowed) in its tooltip. */
function archetypeRow(info: ArchetypeInfo | undefined, scope: string): PromptItem[] {
  if (!info) return [];
  return [{ id: `${scope}/archetypes`, label: 'Archetypes', description: info.summary, tooltip: info.notes.join('\n'), icon: 'extensions' }];
}

/**
 * The rows under a crew: the archetypes that apply, the base, Moot and crew layers that hold files, one row per agent (with its effective prompt and
 * its own files), and the skills. A layer with no files has no row; an agent always has one.
 */
export function crewItems(prompts: CrewPrompts, scope: string): PromptItem[] {
  const named = new Set([...prompts.agents, ...prompts.files.flatMap((f) => (f.layer === 'agent' && f.agent ? [f.agent] : []))]);
  const lower = LAYERS.filter((l) => l !== 'agent').flatMap((l) => layerGroup(l, prompts.files, prompts.files, scope));
  const agents = [...named].toSorted(byCodeUnits).map((a) => agentGroup(a, prompts.files, scope, prompts.archetypes?.roleNotes[a]));
  return [...archetypeRow(prompts.archetypes, scope), ...lower, ...agents, ...unassigned(prompts.files, scope), ...skillGroup(prompts.skills, scope)];
}

/** The effective prompt of an agent of a crew's prompts. */
export const effectiveOf = (prompts: CrewPrompts, agent: string) => effectiveFor(prompts.files, agent);
