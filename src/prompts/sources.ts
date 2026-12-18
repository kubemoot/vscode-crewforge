
import { objectOf, specOf, strings, text } from '../crew/values';
import { DEFAULT_OPERATOR_NAMESPACE } from '../memory/operatorTarget';
import type { Manifest } from '../source/manifests';
import { byCodeUnits } from '../text';
import { archetypeModulesFor, archetypeSummary, roleNote, type Archetypes } from './archetype';
import { AGENT_LABEL, ANSWERS_LABEL, ARCHETYPE_LABEL, CREW_ARCHETYPE_LAYER, DEFAULT_ORDER, impliedUse, LAYER_LABEL, LAYERS, MOOT_ARCHETYPE_LAYER, parseFile, ROLE_LABEL, type Layer, type PromptFile } from './model';
import type { OperatorOrder } from './order';
import { markRejections, resolveModule, type Module } from './resolve';

const PROMPTS = 'prompts';
const MARKDOWN = '.md';
const JSON_FILE = '.json';
const SKILL_FILE = 'SKILL.md';
const MOOT_FILE = 'MOOT.md';
const BASE_DIRS = [`${PROMPTS}/kubemoot/`, '.kubemoot/', `${PROMPTS}/.kubemoot/`];
const CREW_DIR = `${PROMPTS}/crew/`;
const AGENTS_DIR = `${PROMPTS}/agents/`;
const SKILLS_DIR = `${PROMPTS}/skills/`;
/** The layer a PromptModule without the layer label is in, as the operator reads it: the modules written before layers. */
export const DEFAULT_LAYER: Layer = 'crew';

/** One file a chart holds under its prompts folder: its path inside the chart (with `/`), where it is on disk, and its text. */
export interface ChartFile {
  rel: string;
  path: string;
  text: string;
}

export interface LocalSkill {
  name: string;
  path: string;
  description?: string;
}

const isPromptFile = (name: string): boolean => name.endsWith(MARKDOWN) || name.endsWith(JSON_FILE);

interface Place {
  layer: Layer;
  agent?: string;
  file: string;
}

/** Where a path inside a chart sits in the layers, or undefined when it is not a prompt file of any layer. */
export function placeOf(rel: string): Place | undefined {
  const base = BASE_DIRS.find((d) => rel.startsWith(d));
  if (base) return flatFile(rel.slice(base.length), 'base');
  if (rel === `${PROMPTS}/${MOOT_FILE}`) return { layer: 'moot', file: MOOT_FILE };
  if (rel.startsWith(CREW_DIR)) return flatFile(rel.slice(CREW_DIR.length), 'crew');
  if (!rel.startsWith(AGENTS_DIR)) return undefined;
  const [agent, file, ...deeper] = rel.slice(AGENTS_DIR.length).split('/');
  return agent && file && deeper.length === 0 && isPromptFile(file) ? { layer: 'agent', agent, file } : undefined;
}

function flatFile(rest: string, layer: Layer): Place | undefined {
  return rest !== '' && !rest.includes('/') && isPromptFile(rest) ? { layer, file: rest } : undefined;
}

/**
 * The prompt files of a chart by layer, and its skills (loaded on demand, so they are listed and never merged). A chart file
 * is read as the module Helm renders from it: a named file, its use from the frontmatter, or a schema for a `.schema.json`.
 */
export function localPrompts(files: ChartFile[]): { files: PromptFile[]; skills: LocalSkill[] } {
  const prompts: PromptFile[] = [];
  const skills: LocalSkill[] = [];
  for (const f of files) {
    const place = placeOf(f.rel);
    if (place) prompts.push(resolveModule({ name: f.rel, file: place.file, use: impliedUse(place.file), layer: place.layer, agent: place.agent, scope: place.agent ? [place.agent] : undefined, content: f.text, source: { kind: 'file', path: f.path } }));
    else if (f.rel.startsWith(SKILLS_DIR) && f.rel.endsWith(`/${SKILL_FILE}`)) skills.push(skillOf(f));
  }
  return { files: prompts, skills };
}

function skillOf(f: ChartFile): LocalSkill {
  const parts = f.rel.split('/');
  try {
    const { meta } = parseFile(f.text);
    return { name: meta.name ?? parts[parts.length - 2], path: f.path, description: meta.description };
  } catch {
    return { name: parts[parts.length - 2], path: f.path };
  }
}

/** The layer a PromptModule's label names; an unknown label is read as the crew layer, as the operator does, and said. */
export function layerOf(module: Manifest): { layer: Layer; note?: string } {
  const label = module.metadata.labels?.[LAYER_LABEL];
  if (label === undefined) return { layer: DEFAULT_LAYER };
  const known = LAYERS.find((l) => l === label);
  return known ? { layer: known } : { layer: DEFAULT_LAYER, note: `The label ${LAYER_LABEL}=${label} is not one of ${LAYERS.join(', ')}; read as the ${DEFAULT_LAYER} layer.` };
}

interface InternalKind {
  name: string;
  module: string;
  envName: string;
  annotation: string;
}

/** Kubemoot's own agents: an agent in one of these modes is given the kind's default module unless a module of its own answers the kind. */
const INTERNAL_KINDS: InternalKind[] = [
  { name: 'onboarding', module: 'kubemoot-onboarding', envName: 'KUBEMOOT_ONBOARDING_MODE', annotation: 'kubemoot.ai/onboarding-mode' },
  { name: 'rtfm', module: 'kubemoot-rtfm', envName: 'KUBEMOOT_RTFM_MODE', annotation: 'kubemoot.ai/rtfm-mode' },
];

const isTrue = (value: unknown): boolean => typeof value === 'string' && value.toLowerCase() === 'true';

/** The kinds of internal agent an Agent is, from its mode annotation or environment variable. */
export function internalKinds(agent: Manifest): InternalKind[] {
  const env = objectOf(specOf(agent).deployment).env;
  const vars = Array.isArray(env) ? (env as { name?: unknown; value?: unknown }[]) : [];
  return INTERNAL_KINDS.filter((k) => isTrue(agent.metadata.annotations?.[k.annotation]) || vars.some((e) => e?.name === k.envName && isTrue(e.value)));
}

/** The file a module provides: spec.file, else `answers-<kind>.md` for a module that answers an internal kind or is a default one. */
function fileOf(m: Manifest, operatorNamespace: string): string | undefined {
  const given = text(specOf(m).file);
  if (given) return given;
  const answers = m.metadata.labels?.[ANSWERS_LABEL];
  const kind = answers ?? INTERNAL_KINDS.find((k) => m.metadata.namespace === operatorNamespace && m.metadata.name === k.module)?.name;
  return kind ? `answers-${kind}.md` : undefined;
}

/** The archetype a module of an archetype layer belongs to, and the role a crew-archetype file is written for; no other layer reads either label. */
function archetypeLabels(m: Manifest, layer: Layer): { archetype?: string; role?: string } {
  const labels = m.metadata.labels;
  if (layer === CREW_ARCHETYPE_LAYER) return { archetype: text(labels?.[ARCHETYPE_LABEL]), role: text(labels?.[ROLE_LABEL]) };
  return layer === MOOT_ARCHETYPE_LAYER ? { archetype: text(labels?.[ARCHETYPE_LABEL]) } : {};
}

/** One PromptModule as the merge sees it, scoped to the agents that read it. */
export function moduleOf(m: Manifest, operatorNamespace: string, isDefault = false, scope?: string[]): Module {
  const spec = specOf(m);
  const { layer, note } = layerOf(m);
  return {
    name: m.metadata.name,
    file: fileOf(m, operatorNamespace),
    use: text(spec.use),
    order: typeof spec.order === 'number' ? spec.order : DEFAULT_ORDER,
    layer,
    agent: layer === 'agent' ? text(m.metadata.labels?.[AGENT_LABEL]) : undefined,
    ...archetypeLabels(m, layer),
    scope,
    isDefault,
    content: typeof spec.content === 'string' ? spec.content : '',
    source: { kind: 'module', name: m.metadata.name, namespace: m.metadata.namespace ?? '' },
    notes: note ? [note] : [],
  };
}

/** What a crew on the cluster holds, from the PromptModules and Agents read. */
export interface ClusterCrew {
  files: PromptFile[];
  agents: string[];
  /** Which archetypes apply to the crew and what to tell a person about them; absent when the cluster serves no archetypes. */
  archetypes?: ArchetypeInfo;
  /** What the operator recorded of each agent's system prompt order, by agent; an agent without an entry has none. */
  orders?: Record<string, OperatorOrder>;
}

/** The archetypes of a crew as the view shows them: a row's text, the notes, and the note for each agent whose role the CrewArchetype does not declare. */
export interface ArchetypeInfo {
  summary: string;
  notes: string[];
  /** The note of each agent whose discussRole the CrewArchetype does not declare, by agent name. */
  roleNotes: Record<string, string>;
}

/** The archetype text of a crew, and the role note of each of its agents that the CrewArchetype does not declare the role of. */
export function archetypeInfo(a: Archetypes, agents: Manifest[]): ArchetypeInfo {
  const roleNotes: Record<string, string> = {};
  for (const agent of agents) {
    const note = roleNote(a, agent);
    if (note) roleNotes[agent.metadata.name] = note;
  }
  return { summary: archetypeSummary(a), notes: a.notes, roleNotes };
}

const keyOf = (m: Manifest): string => `${m.metadata.namespace ?? ''}/${m.metadata.name}`;

/** The modules one agent is given, in the order the operator gathers them: its promptRefs, the defaults of its internal kinds, then base, Moot and agent modules. */
function gatherFor(agent: Manifest, modules: Manifest[], operatorNamespace: string, crewNamespace: string, archetypes?: Archetypes): { module: Manifest; isDefault: boolean }[] {
  const inNamespace = (ns: string) => modules.filter((m) => (m.metadata.namespace ?? '') === ns);
  const own = strings(specOf(agent).promptRefs).flatMap((ref) => inNamespace(crewNamespace).filter((m) => m.metadata.name === ref).slice(0, 1));
  const defaults = internalKinds(agent)
    .filter((k) => !own.some((m) => m.metadata.labels?.[ANSWERS_LABEL] === k.name))
    .flatMap((k) => inNamespace(operatorNamespace).filter((m) => m.metadata.name === k.module).slice(0, 1));
  const labelled = (ns: string, layer: Layer, agentName?: string) => inNamespace(ns).filter((m) => m.metadata.labels?.[LAYER_LABEL] === layer && (agentName === undefined || m.metadata.labels?.[AGENT_LABEL] === agentName));
  const all = [
    ...own.map((module) => ({ module, isDefault: false })),
    ...defaults.map((module) => ({ module, isDefault: true })),
    ...(archetypes ? archetypeModulesFor(modules, operatorNamespace, archetypes, agent) : []).map((module) => ({ module, isDefault: false })),
    ...[...labelled(operatorNamespace, 'base'), ...labelled(crewNamespace, 'moot'), ...labelled(crewNamespace, 'agent', agent.metadata.name)].map((module) => ({ module, isDefault: false })),
  ];
  const seen = new Set<string>();
  return all.filter((g) => !seen.has(keyOf(g.module)) && seen.add(keyOf(g.module)));
}

/**
 * The prompt files a crew's agents are given, gathered as the operator gathers them for each agent: the two archetype layers
 * are the operator namespace's modules of the archetypes that apply, the crew layer is the
 * agent's promptRefs only (a ref with a layer label takes that layer), the base layer is the operator namespace's, the Moot
 * and agent layers are the crew namespace's. A module that several agents read has no scope or the list of its readers.
 * Modules the operator would leave out carry the reason.
 */
export function clusterPrompts(modules: Manifest[], agents: Manifest[], crew: { name: string; namespace: string }, operatorNamespace = DEFAULT_OPERATOR_NAMESPACE, archetypes?: Archetypes): ClusterCrew {
  const names = agents.map((a) => a.metadata.name).toSorted(byCodeUnits);
  const readers = new Map<string, { module: Manifest; isDefault: boolean; agents: string[] }>();
  for (const agent of agents) {
    for (const g of gatherFor(agent, modules, operatorNamespace, crew.namespace, archetypes)) {
      const key = `${keyOf(g.module)}|${g.isDefault}`;
      const known = readers.get(key) ?? { ...g, agents: [] };
      known.agents.push(agent.metadata.name);
      readers.set(key, known);
    }
  }
  const files = [...readers.values()].map((r) => resolveModule(moduleOf(r.module, operatorNamespace, r.isDefault, r.agents.length === names.length ? undefined : r.agents.toSorted(byCodeUnits))));
  return { files: markRejections(files), agents: names, ...(archetypes ? { archetypes: archetypeInfo(archetypes, agents) } : {}) };
}

