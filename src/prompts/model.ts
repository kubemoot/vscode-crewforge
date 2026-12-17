import { CORE_SCHEMA, load } from 'js-yaml';
import { byCodeUnits } from '../text';

/** The layers of a prompt, lowest first: a higher layer replaces a lower one's file of the same name. */
export const LAYERS = ['base', 'moot', 'crew', 'agent'] as const;
export type Layer = (typeof LAYERS)[number];

/** What a prompt file is for: `system` files join into the system prompt, the others are looked up by name. */
export const USES = ['system', 'turn', 'tool', 'schema'] as const;
export const SYSTEM_USE = 'system';
export const SCHEMA_USE = 'schema';

/** The order a prompt gets when it sets none (the PromptModule CRD default). */
export const DEFAULT_ORDER = 100;

export const LAYER_LABEL = 'kubemoot.ai/layer';
export const AGENT_LABEL = 'kubemoot.ai/agent';
export const SCHEMA_SUFFIX = '.schema.json';
/** The longest frontmatter block read, in lines; a longer one is not frontmatter. */
export const MAX_FRONTMATTER_LINES = 200;
const BOM = '\uFEFF';
const FENCE = '---';

/** What a file's frontmatter says. `invalid` holds why it could not be read, when it could not. */
export interface Frontmatter {
  name?: string;
  description?: string;
  use?: string;
  schema?: string;
  order?: number;
  placeholders: string[];
  marker: string[];
  /** The 0-based line each key sits on, for a warning to point at. */
  lines: Record<string, number>;
  invalid?: string;
}

/** Where a prompt file is read from: a file of a chart, or a PromptModule of the cluster. */
export type Source = { kind: 'file'; path: string } | { kind: 'module'; name: string; namespace: string };

export interface PromptFile {
  /** The file name the layers match on, such as `ratify.md`. */
  file: string;
  layer: Layer;
  /** The agent an agent-layer file belongs to. */
  agent?: string;
  /** The use the file declares, or the one its name implies. */
  use: string;
  order: number;
  /** The text without its frontmatter. */
  body: string;
  /** The whole text, frontmatter included. */
  text: string;
  meta: Frontmatter;
  source: Source;
  /** Things a person should know about how the file was read, such as an unknown layer label. */
  notes: string[];
}

const stringList = (value: unknown): string[] => {
  if (typeof value === 'string') return value === '' ? [] : [value];
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string' && v !== '') : [];
};

const word = (value: unknown): string | undefined => (typeof value === 'string' && value !== '' ? value : undefined);

const NO_META = (): Frontmatter => ({ placeholders: [], marker: [], lines: {} });

/** Where the frontmatter block ends: the index of the closing fence line, or -1 when the text has no complete block. */
function closingFence(lines: string[]): number {
  if (lines[0]?.trimEnd() !== FENCE) return -1;
  return lines.findIndex((line, i) => i > 0 && line.trimEnd() === FENCE);
}

/** The line each top-level key of a frontmatter block sits on. */
function keyLines(lines: string[], end: number): Record<string, number> {
  const found: Record<string, number> = {};
  for (let i = 1; i < end; i++) {
    const colon = lines[i].indexOf(':');
    const key = colon > 0 && !/\s/.test(lines[i][0]) ? lines[i].slice(0, colon).trim() : '';
    if (key && !(key in found)) found[key] = i;
  }
  return found;
}

function fromParsed(parsed: unknown, lines: Record<string, number>): Frontmatter {
  const map = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  const order = typeof map.order === 'number' && Number.isFinite(map.order) ? map.order : undefined;
  return { name: word(map.name), description: word(map.description), use: word(map.use), schema: word(map.schema), order, placeholders: stringList(map.placeholders), marker: stringList(map.marker), lines };
}

/** Splits a file into its frontmatter and body. No frontmatter, or frontmatter that is not valid YAML, never throws: the file is read as all body, and `invalid` says why. */
export function parseFrontmatter(raw: string): { meta: Frontmatter; body: string } {
  const text = raw.startsWith(BOM) ? raw.slice(1) : raw;
  const lines = text.split('\n');
  const end = closingFence(lines);
  if (end > MAX_FRONTMATTER_LINES) return { meta: { ...NO_META(), invalid: `the frontmatter is longer than ${MAX_FRONTMATTER_LINES} lines` }, body: text };
  if (end < 0) {
    const open = lines[0]?.trimEnd() === FENCE;
    return { meta: { ...NO_META(), invalid: open ? 'the frontmatter has no closing ---' : undefined }, body: text };
  }
  const body = lines.slice(end + 1).join('\n').replace(/^\n/, '');
  try {
    return { meta: fromParsed(load(lines.slice(1, end).join('\n'), { schema: CORE_SCHEMA }), keyLines(lines, end)), body };
  } catch (err) {
    return { meta: { ...NO_META(), invalid: `the frontmatter is not valid YAML (${(err as Error).message.split('\n')[0]})` }, body };
  }
}

/** The use a file name implies when its frontmatter declares none. */
export const impliedUse = (file: string): string => (file.endsWith(SCHEMA_SUFFIX) ? SCHEMA_USE : SYSTEM_USE);

/** Builds a prompt file; `declared` is a use that came from outside the frontmatter, such as a PromptModule's spec.use. */
export function makeFile(init: { file: string; layer: Layer; agent?: string; text: string; source: Source; declaredUse?: string; declaredOrder?: number; notes?: string[] }): PromptFile {
  const { meta, body } = parseFrontmatter(init.text);
  const use = init.declaredUse ?? meta.use ?? impliedUse(init.file);
  return { file: init.file, layer: init.layer, agent: init.agent, use, order: init.declaredOrder ?? meta.order ?? DEFAULT_ORDER, body, text: init.text, meta, source: init.source, notes: init.notes ?? [] };
}

export const layerRank = (layer: Layer): number => LAYERS.indexOf(layer);

/** A name for a file's source in messages: the chart path or the module. */
export const sourceName = (f: PromptFile): string => (f.source.kind === 'file' ? f.source.path : `${f.source.namespace}/${f.source.name}`);

/** Files in the order they are read: layer, then agent, then file name, then source, so a result never depends on the order a list came in. */
export const byLayerThenName = (a: PromptFile, b: PromptFile): number =>
  layerRank(a.layer) - layerRank(b.layer) || byCodeUnits(a.agent ?? '', b.agent ?? '') || byCodeUnits(a.file, b.file) || byCodeUnits(sourceName(a), sourceName(b));
