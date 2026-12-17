import { layerRank, USES, type PromptFile } from './model';
import { filesFor, replacedBy } from './merge';

/** A warning on one file, at a 0-based line. The operator's webhook is the authority; these show a person early. */
export interface PromptFinding {
  file: PromptFile;
  line: number;
  message: string;
}

const lineOf = (f: PromptFile, key: string): number => f.meta.lines[key] ?? 0;

const same = (a: string[], b: string[]): boolean => a.length === b.length && a.every((x) => b.includes(x));

const difference = (a: string[], b: string[]): string => {
  const missing = b.filter((x) => !a.includes(x));
  const extra = a.filter((x) => !b.includes(x));
  return [missing.length ? `missing ${missing.join(', ')}` : '', extra.length ? `extra ${extra.join(', ')}` : ''].filter(Boolean).join('; ');
};

function useFinding(f: PromptFile): PromptFinding[] {
  const declared = f.meta.use;
  return declared !== undefined && !USES.some((u) => u === declared) ? [{ file: f, line: lineOf(f, 'use'), message: `use: ${declared} is not one of ${USES.join(', ')}.` }] : [];
}

function overrideFindings(f: PromptFile, replaced: PromptFile): PromptFinding[] {
  const found: PromptFinding[] = [];
  if (!same(f.meta.placeholders, replaced.meta.placeholders)) found.push({ file: f, line: lineOf(f, 'placeholders'), message: `Overrides ${f.file} of the ${replaced.layer} layer, but its placeholders differ (${difference(f.meta.placeholders, replaced.meta.placeholders)}).` });
  if (!same(f.meta.marker, replaced.meta.marker)) found.push({ file: f, line: lineOf(f, 'marker'), message: `Overrides ${f.file} of the ${replaced.layer} layer, but its marker differs (${difference(f.meta.marker, replaced.meta.marker)}).` });
  return found;
}

/** A schema may sit in any layer the file reads from, the base layer most often, so a missing one is reported only when the base layer is loaded. */
function schemaFinding(f: PromptFile, visible: PromptFile[], baseLoaded: boolean): PromptFinding[] {
  const wanted = f.meta.schema;
  if (wanted === undefined || !baseLoaded) return [];
  const present = visible.some((o) => o.file === wanted && layerRank(o.layer) <= layerRank(f.layer));
  return present ? [] : [{ file: f, line: lineOf(f, 'schema'), message: `schema: ${wanted} names a file that none of the layers this file reads from holds.` }];
}

/**
 * The warnings for a set of prompt files: a frontmatter that cannot be read, a `use` that is not one of the four, an
 * override whose placeholders or marker differ from the file it replaces, and a `schema` that names an absent file. The schema
 * check needs the base layer among the files (it holds most schemas), so it stays quiet without it. Only files of `own` get warnings.
 */
export function checkFiles(all: PromptFile[], own: PromptFile[]): PromptFinding[] {
  const baseLoaded = all.some((f) => f.layer === 'base');
  return own.flatMap((f) => {
    const visible = f.layer === 'agent' ? filesFor(all, f.agent ?? '') : all;
    const replaced = replacedBy(all, f);
    const unreadable = f.meta.invalid ? [{ file: f, line: 0, message: `Frontmatter ignored: ${f.meta.invalid}.` }] : [];
    return [...unreadable, ...useFinding(f), ...(replaced ? overrideFindings(f, replaced) : []), ...schemaFinding(f, visible, baseLoaded)];
  });
}
