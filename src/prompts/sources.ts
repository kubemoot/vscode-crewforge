import type { Manifest } from '../source/manifests';
import { CREW_LABEL } from '../crew/related';
import { DEFAULT_OPERATOR_NAMESPACE } from '../memory/operatorTarget';
import { byCodeUnits } from '../text';
import { specOf, strings, text } from '../crew/values';
import { AGENT_LABEL, LAYER_LABEL, LAYERS, makeFile, type Layer, type PromptFile } from './model';

const PROMPTS = 'prompts';
const MARKDOWN = '.md';
const JSON_FILE = '.json';
const SKILL_FILE = 'SKILL.md';
const MOOT_FILE = 'MOOT.md';
const BASE_DIRS = [`${PROMPTS}/kubemoot/`, '.kubemoot/', `${PROMPTS}/.kubemoot/`];
const CREW_DIR = `${PROMPTS}/crew/`;
const AGENTS_DIR = `${PROMPTS}/agents/`;
const SKILLS_DIR = `${PROMPTS}/skills/`;
/** The layer a PromptModule without the layer label is in: the modules written before layers. */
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

/** The prompt files of a chart by layer, and its skills (loaded on demand, so they are listed and never merged). */
export function localPrompts(files: ChartFile[]): { files: PromptFile[]; skills: LocalSkill[] } {
  const prompts: PromptFile[] = [];
  const skills: LocalSkill[] = [];
  for (const f of files) {
    const place = placeOf(f.rel);
    if (place) prompts.push(makeFile({ ...place, text: f.text, source: { kind: 'file', path: f.path } }));
    else if (f.rel.startsWith(SKILLS_DIR) && f.rel.endsWith(`/${SKILL_FILE}`)) skills.push(skillOf(f));
  }
  return { files: prompts, skills };
}

function skillOf(f: ChartFile): LocalSkill {
  const parts = f.rel.split('/');
  const made = makeFile({ file: SKILL_FILE, layer: 'agent', text: f.text, source: { kind: 'file', path: f.path } });
  return { name: made.meta.name ?? parts[parts.length - 2], path: f.path, description: made.meta.description };
}

/** The layer a PromptModule's label names; an unknown label is read as the crew layer and said. */
export function layerOf(module: Manifest): { layer: Layer; note?: string } {
  const label = module.metadata.labels?.[LAYER_LABEL];
  if (label === undefined) return { layer: DEFAULT_LAYER };
  const known = LAYERS.find((l) => l === label);
  return known ? { layer: known } : { layer: DEFAULT_LAYER, note: `The label ${LAYER_LABEL}=${label} is not one of ${LAYERS.join(', ')}; read as the ${DEFAULT_LAYER} layer.` };
}

/** A file name with no path in it: no separator, and not `.` or `..`. */
const isPlainName = (name: string): boolean => !/[\\/]/.test(name) && name !== '.' && name !== '..';

/** The file name of a module: its spec.file when that is a plain name, else the module's name with `.md`; a refused name is said. */
function fileNameOf(module: Manifest, given: string | undefined): { file: string; note?: string } {
  if (given === undefined) return { file: `${module.metadata.name}${MARKDOWN}` };
  if (isPlainName(given)) return { file: given };
  return { file: `${module.metadata.name}${MARKDOWN}`, note: `spec.file ${JSON.stringify(given)} is not a plain file name; the module name is used instead.` };
}

/** One PromptModule as a prompt file. An old module (only spec.content and spec.order) is a crew-layer system file named after the module. */
export function moduleFile(module: Manifest): PromptFile {
  const spec = specOf(module);
  const { layer, note } = layerOf(module);
  const agent = layer === 'agent' ? text(module.metadata.labels?.[AGENT_LABEL]) : undefined;
  const name = fileNameOf(module, text(spec.file));
  const orphan = layer === 'agent' && !agent ? `An agent-layer module without the ${AGENT_LABEL} label belongs to no agent.` : undefined;
  return makeFile({
    file: name.file,
    layer,
    agent,
    text: typeof spec.content === 'string' ? spec.content : '',
    declaredUse: text(spec.use),
    declaredOrder: typeof spec.order === 'number' ? spec.order : undefined,
    source: { kind: 'module', name: module.metadata.name, namespace: module.metadata.namespace ?? '' },
    notes: [note, name.note, orphan].filter((n): n is string => n !== undefined),
  });
}

/** What a crew on the cluster holds, from the PromptModules and Agents read. `modules` may hold every module of the namespace and of the operator. */
export interface ClusterCrew {
  files: PromptFile[];
  agents: string[];
}

/**
 * The prompt files a crew's agents compose: base-layer modules of the operator's namespace (the `operatorNamespace` setting) only, and, in the crew's
 * namespace, moot-layer modules, crew-layer modules the crew's agents name or that carry the crew's label, and agent-layer
 * modules of the crew's agents (one with no agent label is kept, with its note, when the crew names it or carries the label). A module with a layer label we do not know is read as the crew layer.
 */
export function clusterPrompts(modules: Manifest[], agents: Manifest[], crew: { name: string; namespace: string }, operatorNamespace = DEFAULT_OPERATOR_NAMESPACE): ClusterCrew {
  const agentNames = agents.map((a) => a.metadata.name).toSorted(byCodeUnits);
  const named = new Set(agents.flatMap((a) => strings(specOf(a).promptRefs)));
  const files = modules.filter((m) => belongs(m, crew, agentNames, named, operatorNamespace)).map(moduleFile);
  return { files, agents: agentNames };
}

function belongs(m: Manifest, crew: { name: string; namespace: string }, agents: string[], named: Set<string>, operatorNamespace: string): boolean {
  const { layer } = layerOf(m);
  if (layer === 'base') return m.metadata.namespace === operatorNamespace;
  if (m.metadata.namespace !== crew.namespace) return false;
  if (layer === 'moot') return true;
  const owned = named.has(m.metadata.name) || m.metadata.labels?.[CREW_LABEL] === crew.name;
  if (layer !== 'agent') return owned;
  const agent = text(m.metadata.labels?.[AGENT_LABEL]);
  return agent === undefined ? owned : agents.includes(agent);
}
