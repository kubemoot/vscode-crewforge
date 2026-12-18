import { DEFAULT_ORDER, fileNameProblem, LEGACY_PREFIX, NO_META, parseFile, SCHEMA_USE, SYSTEM_USE, useProblem, type Layer, type PromptFile, type Source } from './model';

/** One PromptModule, or one chart file, as the merge sees it. */
export interface Module {
  name: string;
  /** spec.file; empty for a legacy module. */
  file?: string;
  /** spec.use. */
  use?: string;
  order?: number;
  layer: Layer;
  agent?: string;
  archetype?: string;
  role?: string;
  scope?: string[];
  isDefault?: boolean;
  content: string;
  source: Source;
  notes?: string[];
}

const failure = (m: Module, key: string, error: string): PromptFile => ({
  file: key, layer: m.layer, agent: m.agent, archetype: m.archetype, role: m.role, scope: m.scope, module: m.name, isDefault: m.isDefault ?? false, use: SYSTEM_USE, order: m.order ?? DEFAULT_ORDER,
  body: m.content, text: m.content, meta: NO_META(), source: m.source, notes: m.notes ?? [], error,
});

/**
 * Turns a module into the file it provides. A module with no file is a legacy module: its content is the body as written, and
 * it is a system file whatever its use says. Any other module has its frontmatter read and stripped; the use is spec.use, then
 * the frontmatter's, then system. A module the operator cannot read comes back with `error` set.
 */
export function resolveModule(m: Module): PromptFile {
  if (!m.file) return { ...failure(m, `${LEGACY_PREFIX}${m.name}.md`, ''), error: undefined };
  const problem = fileNameProblem(m.file);
  if (problem) return failure(m, m.file, `module ${m.name}: ${problem}`);
  try {
    const { meta, body } = parseFile(m.content);
    const use = m.use || meta.use || SYSTEM_USE;
    const bad = useProblem(use);
    return { ...failure(m, m.file, ''), use, body, meta, error: bad ? `module ${m.name}: ${bad}` : undefined };
  } catch (err) {
    return failure(m, m.file, `module ${m.name}, file ${m.file}: ${(err as Error).message}`);
  }
}

const sameSet = (a: string[], b: string[]): boolean => {
  const x = new Set(a);
  const y = new Set(b);
  return x.size === y.size && [...x].every((v) => y.has(v));
};

const PLACEHOLDER = /\$\{([A-Za-z][\w.]*)\}/g;

function requiredOf(body: string): string[] {
  const doc = JSON.parse(body) as { required?: string[]; items?: { required?: string[] } };
  return [...(doc.required ?? []), ...(doc.items?.required ?? [])];
}

function schemaProblem(base: PromptFile, over: PromptFile): string | undefined {
  let want: string[];
  let got: string[];
  try {
    want = requiredOf(base.body);
  } catch {
    return `base file ${base.file}: not a JSON Schema document`;
  }
  try {
    got = requiredOf(over.body);
  } catch {
    return `file ${over.file}: not a JSON Schema document`;
  }
  const dropped = want.find((f) => !got.includes(f));
  return dropped === undefined ? undefined : `schema ${over.file} drops the required field "${dropped}" of the base schema`;
}

/** The names of the `${...}` placeholders a text uses. */
export const placeholdersUsed = (body: string): string[] => [...body.matchAll(PLACEHOLDER)].map((m) => m[1]);

/** Why `over` cannot replace the base file `base`, as the operator's override check says it, or undefined when it can. */
export function overrideProblem(base: PromptFile, over: PromptFile): string | undefined {
  if (base.use !== over.use) return `file ${base.file} is use ${base.use} in the base layer, not ${over.use}`;
  if (!sameSet(base.meta.placeholders, over.meta.placeholders)) return `file ${base.file} must declare the placeholders of the base file: [${base.meta.placeholders.join(' ')}] (it declares [${over.meta.placeholders.join(' ')}])`;
  if (!sameSet(base.meta.marker, over.meta.marker)) return `file ${base.file} must declare the markers of the base file: [${base.meta.marker.join(' ')}] (it declares [${over.meta.marker.join(' ')}])`;
  const used = placeholdersUsed(over.body);
  if (over.use !== SCHEMA_USE && !sameSet(used, over.meta.placeholders)) return `file ${over.file} declares the placeholders [${over.meta.placeholders.join(' ')}] and its text uses [${used.join(' ')}]`;
  const missing = over.meta.marker.find((m) => !over.body.includes(m));
  if (missing !== undefined) return `file ${over.file} declares the marker ${JSON.stringify(missing)} and its text does not contain it`;
  return base.use === SCHEMA_USE ? schemaProblem(base, over) : undefined;
}

/**
 * Marks each file above the base layer that replaces a base file and fails the override check, the way the operator leaves
 * such a module out. Files with an error of their own, base files, and legacy files are never checked.
 */
export function markRejections(files: PromptFile[]): PromptFile[] {
  const base = new Map(files.filter((f) => f.layer === 'base' && !f.error).map((f) => [f.file, f]));
  return files.map((f) => {
    const against = f.layer === 'base' || f.error || f.file.startsWith(LEGACY_PREFIX) ? undefined : base.get(f.file);
    const problem = against && overrideProblem(against, f);
    return problem ? { ...f, error: problem } : f;
  });
}
