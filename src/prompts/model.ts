import { CORE_SCHEMA, load } from 'js-yaml';
import { byCodeUnits } from '../text';

/** The layers of a prompt, lowest first: a higher layer replaces a lower one's file of the same name. */
export const LAYERS = ['base', 'moot-archetype', 'moot', 'crew-archetype', 'crew', 'agent'] as const;
export type Layer = (typeof LAYERS)[number];

/** The two archetype layers: the files of a MootArchetype and of a CrewArchetype. */
export const MOOT_ARCHETYPE_LAYER = 'moot-archetype' as const;
export const CREW_ARCHETYPE_LAYER = 'crew-archetype' as const;

/** What a prompt file is for: `system` files join into the system prompt, the others are looked up by name. */
export const USES = ['system', 'turn', 'tool', 'schema'] as const;
export const SYSTEM_USE = 'system';
export const SCHEMA_USE = 'schema';

/** The order a module gets when it sets none (the PromptModule CRD default). */
export const DEFAULT_ORDER = 100;

export const LAYER_LABEL = 'kubemoot.ai/layer';
export const AGENT_LABEL = 'kubemoot.ai/agent';
export const ARCHETYPE_LABEL = 'kubemoot.ai/archetype';
export const ROLE_LABEL = 'kubemoot.ai/role';
export const ANSWERS_LABEL = 'kubemoot.ai/answers';
export const SCHEMA_SUFFIX = '.schema.json';
/** The key of a module with no spec.file: a system file that only joins the system prompt, and never replaces a named file. */
export const LEGACY_PREFIX = 'legacy/';
const OPEN = '---\n';
const FENCE = '---';
const FILE_NAME = /^[A-Za-z0-9][\w.-]{0,127}$/;
const RESERVED = ['system.txt', 'layers.json', 'model-binding.json'];
const TEXT_KEYS = ['name', 'description', 'use', 'schema'] as const;
const LIST_KEYS = ['placeholders', 'marker'] as const;
const KNOWN_KEYS: string[] = [...TEXT_KEYS, ...LIST_KEYS];

/** What a file's frontmatter says. */
export interface Frontmatter {
  name?: string;
  description?: string;
  use?: string;
  schema?: string;
  placeholders: string[];
  marker: string[];
  /** The 0-based line each key sits on, for a warning to point at. */
  lines: Record<string, number>;
}

/** Where a prompt file is read from: a file of a chart, or a PromptModule of the cluster. */
export type Source = { kind: 'file'; path: string } | { kind: 'module'; name: string; namespace: string };

/** One prompt file as the operator would see it: the file a module provides, resolved. */
export interface PromptFile {
  /** The key the layers match on: spec.file, or `legacy/<module>.md` for a module with none. */
  file: string;
  layer: Layer;
  /** The agent an agent-layer file belongs to, from its label. */
  agent?: string;
  /** The archetype an archetype-layer file belongs to, from its label. */
  archetype?: string;
  /** The discussion role a crew-archetype file is written for, from its label; undefined for a file that names no role. */
  role?: string;
  /** The agents that read it; undefined when every agent does. */
  scope?: string[];
  /** The module's name, which breaks ties in the system join. */
  module: string;
  /** Kubemoot's own default module for an internal agent: it yields to a module of the same layer and file. */
  isDefault: boolean;
  use: string;
  order: number;
  /** The text the agent gets: frontmatter removed from a named file, the content as written for a legacy module. */
  body: string;
  /** The whole text, frontmatter included. */
  text: string;
  meta: Frontmatter;
  source: Source;
  /** Things a person should know about how the file was read, such as an unknown layer label. */
  notes: string[];
  /** Why the operator leaves this module out of the merge; it takes no part in the result. */
  error?: string;
}

export const NO_META = (): Frontmatter => ({ placeholders: [], marker: [], lines: {} });

/** The use a file name implies for a chart file that declares none: a JSON Schema file is a schema. */
export const impliedUse = (file: string): string | undefined => (file.endsWith(SCHEMA_SUFFIX) ? SCHEMA_USE : undefined);

/** Why a file name cannot be a prompt file, or undefined for a plain one. */
export function fileNameProblem(name: string): string | undefined {
  if (name.includes('/') || name.includes('..')) return `file ${JSON.stringify(name)} must be a plain file name, with no slash and no parent reference`;
  if (!FILE_NAME.test(name)) return `file ${JSON.stringify(name)} may hold only letters, digits, '.', '-' and '_', and starts with a letter or digit`;
  return RESERVED.includes(name) ? `file ${JSON.stringify(name)} is a key the operator writes itself` : undefined;
}

/** Why a word is not a use, or undefined when it is one (an empty word is system). */
export const useProblem = (word: string | undefined): string | undefined => (!word || USES.some((u) => u === word) ? undefined : `use ${JSON.stringify(word)} is not one of ${USES.join(', ')}`);

/** The text of a frontmatter block cut at the first line that is only the fence: what the operator's cutFence does. */
function cutFence(text: string): { head: string; body: string } | undefined {
  if (text.startsWith(OPEN)) return { head: '', body: text.slice(OPEN.length) };
  if (text === FENCE) return { head: '', body: '' };
  const at = text.indexOf(`\n${FENCE}\n`);
  if (at >= 0) return { head: text.slice(0, at + 1), body: text.slice(at + FENCE.length + 2) };
  return text.endsWith(`\n${FENCE}`) ? { head: text.slice(0, text.length - FENCE.length), body: '' } : undefined;
}

function keyLines(head: string): Record<string, number> {
  const found: Record<string, number> = {};
  head.split('\n').forEach((line, i) => {
    const colon = line.indexOf(':');
    const key = colon > 0 && !/\s/.test(line[0]) ? line.slice(0, colon).trim() : '';
    if (key && !(key in found)) found[key] = i + 1;
  });
  return found;
}

const isText = (v: unknown): boolean => v === undefined || v === null || typeof v === 'string';
const isTextList = (v: unknown): boolean => v === undefined || v === null || (Array.isArray(v) && v.every((x) => typeof x === 'string'));

/** The first thing wrong with a parsed frontmatter map, in the words the operator uses, or undefined. */
function mapProblem(map: Record<string, unknown>): string | undefined {
  const unknown = Object.keys(map).find((k) => !KNOWN_KEYS.includes(k));
  if (unknown) return `unknown field ${JSON.stringify(unknown)}`;
  const badText = TEXT_KEYS.find((k) => !isText(map[k]));
  if (badText) return `${badText} must be text`;
  const badList = LIST_KEYS.find((k) => !isTextList(map[k]));
  return badList ? `${badList} must be a list of text` : undefined;
}

function metaOf(parsed: unknown, lines: Record<string, number>): Frontmatter {
  if (parsed === null || parsed === undefined) return { ...NO_META(), lines };
  if (typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('frontmatter is not valid: it is not a map');
  const map = parsed as Record<string, unknown>;
  const problem = mapProblem(map);
  if (problem) throw new Error(`frontmatter is not valid: ${problem}`);
  const text = (key: string): string | undefined => (typeof map[key] === 'string' && map[key] !== '' ? (map[key] as string) : undefined);
  const list = (key: string): string[] => (Array.isArray(map[key]) ? (map[key] as string[]) : []);
  return { name: text('name'), description: text('description'), use: text('use'), schema: text('schema'), placeholders: list('placeholders'), marker: list('marker'), lines };
}

/**
 * Splits a prompt file into its frontmatter and body the way the operator does. A file that does not open with `---` and a
 * line break is all body. An opened fence that never closes, frontmatter that is not valid YAML or holds an unknown field,
 * or a `use` that is not one of the four, throws: the operator leaves such a module out.
 */
export function parseFile(content: string): { meta: Frontmatter; body: string } {
  if (!content.startsWith(OPEN)) return { meta: NO_META(), body: content };
  const cut = cutFence(content.slice(OPEN.length));
  if (!cut) throw new Error(`frontmatter opens with ${FENCE} and never closes`);
  let parsed: unknown;
  try {
    parsed = cut.head.trim() === '' ? null : load(cut.head, { schema: CORE_SCHEMA });
  } catch (err) {
    throw new Error(`frontmatter is not valid: ${(err as Error).message.split('\n')[0]}`, { cause: err });
  }
  const meta = metaOf(parsed, keyLines(cut.head));
  const problem = useProblem(meta.use);
  if (problem) throw new Error(problem);
  return { meta, body: cut.body.startsWith('\n') ? cut.body.slice(1) : cut.body };
}

/** A layer named for a person. */
export const LAYER_TITLE: Record<Layer, string> = { base: 'Base (Kubemoot)', 'moot-archetype': 'Moot archetype', moot: 'Moot', 'crew-archetype': 'Crew archetype', crew: 'Crew', agent: 'Agent' };

export const layerRank = (layer: Layer): number => LAYERS.indexOf(layer);

/** The rank files are replaced by, as the operator's rankOf: the layer, then a file written for a role above one that names no role. */
export const rankOf = (f: Pick<PromptFile, 'layer' | 'role'>): number => layerRank(f.layer) * 2 + (f.role ? 1 : 0);

/** A name for a file's source in messages: the chart path or the module. */
export const sourceName = (f: PromptFile): string => (f.source.kind === 'file' ? f.source.path : `${f.source.namespace}/${f.source.name}`);

/** Files in the order they are listed: layer, agent, file name, then source, so a result never depends on the order a list came in. */
export const byLayerThenName = (a: PromptFile, b: PromptFile): number =>
  rankOf(a) - rankOf(b) || byCodeUnits(a.agent ?? '', b.agent ?? '') || byCodeUnits(a.file, b.file) || byCodeUnits(sourceName(a), sourceName(b));
