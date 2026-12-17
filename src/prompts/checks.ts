import { layerRank, type PromptFile } from './model';
import { filesFor } from './merge';

/** A warning on one file, at a 0-based line. The operator's webhook and merge are the authority; these show a person early. */
export interface PromptFinding {
  file: PromptFile;
  line: number;
  message: string;
}

const BOM = '\uFEFF';
/** The frontmatter keys a reason can point at, in the order they are looked for. */
const POINTERS = ['use', 'placeholders', 'marker'];

/** The line of the key an operator reason is about, or the top of the file. */
function lineOf(f: PromptFile, reason: string): number {
  const key = POINTERS.find((k) => reason.includes(k) && k in f.meta.lines);
  return key ? f.meta.lines[key] : 0;
}

/** A schema may sit in any layer the file reads from, the base layer most often, so a missing one is reported only when the base layer is loaded. */
function schemaFinding(f: PromptFile, all: PromptFile[], baseLoaded: boolean): PromptFinding[] {
  const wanted = f.meta.schema;
  if (wanted === undefined || !baseLoaded) return [];
  const visible = filesFor(all, f.agent ?? '').filter((o) => layerRank(o.layer) <= layerRank(f.layer));
  const present = visible.some((o) => o.file === wanted) || all.some((o) => o.file === wanted && o.layer !== 'agent' && layerRank(o.layer) <= layerRank(f.layer));
  return present ? [] : [{ file: f, line: lineOf(f, 'schema'), message: `schema: ${wanted} names a file that none of the layers this file reads from holds.` }];
}

/**
 * The warnings for a set of prompt files, as the operator's merge would judge them: a module it leaves out (frontmatter it
 * cannot read, a use that is not one of the four, an override whose use, placeholders or marker differ from the base file's, or
 * whose text uses other placeholders than it declares, or lacks a declared marker), a byte order mark before the frontmatter
 * (the operator then reads no frontmatter), and a `schema` that names an absent file. The files must have been through
 * markRejections. Only files of `own` get warnings.
 */
export function checkFiles(all: PromptFile[], own: PromptFile[]): PromptFinding[] {
  const baseLoaded = all.some((f) => f.layer === 'base');
  return own.flatMap((f) => {
    const left: PromptFinding[] = f.error ? [{ file: f, line: lineOf(f, f.error), message: `The operator leaves this module out: ${f.error}.` }] : [];
    const bom: PromptFinding[] = f.text.startsWith(BOM) ? [{ file: f, line: 0, message: 'A byte order mark before the first line: the operator reads no frontmatter from this file.' }] : [];
    return [...left, ...bom, ...schemaFinding(f, all, baseLoaded)];
  });
}
