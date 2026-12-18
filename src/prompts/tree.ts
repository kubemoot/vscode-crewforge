import { byCodeUnits } from '../text';
import { effectiveFor, replacedBy } from './merge';
import type { OperatorOrder } from './order';
import { asSent, estimateTokens, ESTIMATE_NOTE, filterSent, fileTokens, keepsFile, layerOfFile, NO_FILTER, sentTotals, tokensLabel, type PromptFilter, type PromptViewMode, type SentFile, type SentGroup } from './sent';
import { byLayerThenName, CREW_ARCHETYPE_LAYER, LAYER_TITLE, LAYERS, MOOT_ARCHETYPE_LAYER, sourceName, type Layer, type PromptFile } from './model';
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
  orders?: Record<string, OperatorOrder>;
}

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

function layerGroup(layer: Layer, files: PromptFile[], all: PromptFile[], scope: string, filter: PromptFilter): PromptItem[] {
  const own = files.filter((f) => f.layer === layer && keepsFile(f, all, filter)).sort(byLayerThenName);
  if (own.length === 0) return [];
  const id = `${scope}/${layer}`;
  const tooltip = `${LAYER_TITLE[layer]} layer: ${plural(own.length, 'file')}.`;
  return [{ id, label: LAYER_TITLE[layer], description: plural(own.length, 'file'), tooltip, icon: LAYER_ICON[layer], children: own.map((f) => fileItem(f, all, scope)) }];
}

/** The row that opens the merged prompt of an agent as a read-only document, with the estimated size of its system prompt. */
function effectiveRow(agent: string, id: string, systemTokens: number): PromptItem {
  return { id: `${id}/effective`, label: EFFECTIVE_LABEL, description: `merged, read-only, ${tokensLabel(systemTokens)}`, tooltip: `The merged prompt ${agent} reads, with the file and layer of each part.\n${ESTIMATE_NOTE}`, icon: 'eye', open: { kind: 'effective', agent }, agent };
}

/** The estimated tokens of the system prompt an agent gets. */
const systemTokensOf = (all: PromptFile[], agent: string): number => estimateTokens(effectiveFor(all, agent).system.reduce((n, f) => n + f.body.length, 0));

function agentRow(agent: string, id: string, own: number, roleNote: string | undefined, children: PromptItem[]): PromptItem {
  const description = [own ? `agent layer, ${plural(own, 'file')}` : 'no agent-layer files', roleNote ? 'role not declared by the archetype' : undefined].filter(Boolean).join(', ');
  return { id, label: agent, description, tooltip: [`Agent ${agent}`, roleNote].filter(Boolean).join('\n'), icon: LAYER_ICON.agent, agent, children };
}

const ownFiles = (all: PromptFile[], agent: string): PromptFile[] => all.filter((f) => f.layer === 'agent' && (f.agent === agent || f.scope?.includes(agent))).sort(byLayerThenName);

function agentGroup(agent: string, all: PromptFile[], scope: string, filter: PromptFilter, roleNote?: string): PromptItem {
  const own = ownFiles(all, agent);
  const id = `${scope}/agent/${agent}`;
  const shown = own.filter((f) => keepsFile(f, all, filter));
  return agentRow(agent, id, own.length, roleNote, [effectiveRow(agent, id, systemTokensOf(all, agent)), ...shown.map((f) => fileItem(f, all, scope))]);
}

/** One file of the "As sent" view: numbered when it is a system file, with its layer, what it replaces and its estimated size. */
function sentFileItem(sent: SentFile, all: PromptFile[], scope: string, agent: string): PromptItem {
  const { file: f } = sent;
  const base = fileItem(f, all, `${scope}/sent/${agent}`);
  const parts = [layerOfFile(f), sent.turnKind ? `turn ${sent.turnKind}` : undefined, sent.replaces ? `replaces ${sent.replaces.layer}` : undefined, tokensLabel(sent.tokens)];
  return { ...base, label: sent.number === null ? f.file : `${sent.number}. ${f.file}`, description: parts.filter(Boolean).join(' · '), tooltip: `${base.tooltip}\nAbout ${fileTokens(f).toLocaleString('en-US')} tokens.` };
}

function sentGroupItem(group: SentGroup, all: PromptFile[], scope: string, agent: string): PromptItem {
  const id = `${scope}/agent/${agent}/sent/${group.use}`;
  const count = plural(group.files.length, 'file');
  const size = `${count}, ${tokensLabel(group.tokens)}`;
  const description = [group.note === '' ? undefined : 'not part of the system prompt', group.orderNote ? group.orderNote.slice(0, -1) : undefined, size].filter(Boolean).join(', ');
  return { id, label: group.title, description, tooltip: [group.title, group.note, group.orderNote, ESTIMATE_NOTE].filter(Boolean).join('\n'), icon: group.use === 'system' ? 'list-ordered' : 'files', children: group.files.map((s) => sentFileItem(s, all, scope, agent)) };
}

/** The line at the top of an agent's files: what one call carries, as a range, with the estimate said in its tooltip. */
function totalsRow(groups: SentGroup[], id: string): PromptItem {
  const { headline, detail } = sentTotals(groups);
  return { id: `${id}/totals`, label: headline, tooltip: `${headline}\n${detail}`, icon: 'symbol-ruler' };
}

/** The modules the operator leaves out of an agent's prompt, with why. */
function rejectedGroup(agent: string, all: PromptFile[], scope: string, id: string, rejected: PromptFile[]): PromptItem[] {
  if (rejected.length === 0) return [];
  return [{ id: `${id}/rejected`, label: 'Left out by the operator', description: plural(rejected.length, 'file'), tooltip: 'The Agent shows the condition PromptOverrideRejected for these modules, and the rest still merge.', icon: 'error', children: rejected.map((f) => fileItem(f, all, `${scope}/sent/${agent}`)) }];
}

/** An agent in the "As sent" view: the top line, then the files in the groups a call sends them in, in the order they join. */
function agentSentGroup(agent: string, all: PromptFile[], scope: string, filter: PromptFilter, roleNote?: string, recorded?: OperatorOrder): PromptItem {
  const id = `${scope}/agent/${agent}`;
  const effective = effectiveFor(all, agent);
  const groups = asSent(effective, all, recorded);
  const shown = filterSent(groups, all, filter);
  const conflicts = effective.conflicts.map((c): PromptItem => ({ id: `${id}/conflict/${c}`, label: c, tooltip: `${c}. The operator reports this as an error and builds no prompt for the agent.`, icon: 'warning' }));
  const children = [totalsRow(groups, id), effectiveRow(agent, id, groups.find((g) => g.use === 'system')?.tokens ?? 0), ...shown.map((g) => sentGroupItem(g, all, scope, agent)), ...rejectedGroup(agent, all, scope, id, effective.rejected), ...conflicts];
  return agentRow(agent, id, ownFiles(all, agent).length, roleNote, children);
}

/** An agent in the "Assembled system prompt" view: its one assembled prompt, opened as a read-only document. */
function agentAssembledGroup(agent: string, all: PromptFile[], scope: string, roleNote?: string): PromptItem {
  const id = `${scope}/agent/${agent}`;
  return agentRow(agent, id, ownFiles(all, agent).length, roleNote, [totalsRow(asSent(effectiveFor(all, agent), all), id), effectiveRow(agent, id, systemTokensOf(all, agent))]);
}

/** Agent-layer files that name no agent: kept visible, with their note, since no agent reads them. */
function unassigned(all: PromptFile[], scope: string, filter: PromptFilter): PromptItem[] {
  const orphans = all.filter((f) => f.layer === 'agent' && !f.agent && !f.scope && keepsFile(f, all, filter)).sort(byLayerThenName);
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

/** How the rows under a crew are drawn: the view, and the filters that narrow the files. */
export interface ViewOptions {
  view: PromptViewMode;
  filter: PromptFilter;
}

/** The layers listing, with no filter: what `crewItems` draws when it is given no options. */
export const BY_LAYER: ViewOptions = { view: 'by-layer', filter: NO_FILTER };

/** The row of one agent in the view chosen. */
function agentItem(agent: string, prompts: CrewPrompts, scope: string, options: ViewOptions): PromptItem {
  const roleNote = prompts.archetypes?.roleNotes[agent];
  if (options.view === 'as-sent') return agentSentGroup(agent, prompts.files, scope, options.filter, roleNote, prompts.orders?.[agent]);
  if (options.view === 'assembled') return agentAssembledGroup(agent, prompts.files, scope, roleNote);
  return agentGroup(agent, prompts.files, scope, options.filter, roleNote);
}

/**
 * The rows under a crew: the archetypes that apply, then (by layer) the base, Moot and crew layers that hold files, one row per
 * agent, and the skills. An agent row holds its files as a call sends them (As sent), by layer, or as its one assembled system
 * prompt. A layer with no files has no row; an agent always has one. Without options the files are listed by layer.
 */
export function crewItems(prompts: CrewPrompts, scope: string, options: ViewOptions = BY_LAYER): PromptItem[] {
  const named = new Set([...prompts.agents, ...prompts.files.flatMap((f) => (f.layer === 'agent' && f.agent ? [f.agent] : []))]);
  const lower = options.view === 'by-layer' ? LAYERS.filter((l) => l !== 'agent').flatMap((l) => layerGroup(l, prompts.files, prompts.files, scope, options.filter)) : [];
  const agents = [...named].toSorted(byCodeUnits).map((a) => agentItem(a, prompts, scope, options));
  return [...archetypeRow(prompts.archetypes, scope), ...lower, ...agents, ...unassigned(prompts.files, scope, options.filter), ...skillGroup(prompts.skills, scope)];
}

/** The effective prompt of an agent of a crew's prompts. */
export const effectiveOf = (prompts: CrewPrompts, agent: string) => effectiveFor(prompts.files, agent);
