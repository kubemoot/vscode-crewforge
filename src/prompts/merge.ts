import { byCodeUnits } from '../text';
import { rankOf, SYSTEM_USE, type PromptFile } from './model';

/** The files an agent reads: those with no scope, and those scoped to it. */
export const filesFor = (files: PromptFile[], agent: string): PromptFile[] => files.filter((f) => !f.scope || f.scope.includes(agent));

/** The file `f` replaces: the highest lower layer's file of the same name that the same agents read, and that the operator keeps. */
export function replacedBy(files: PromptFile[], f: PromptFile): PromptFile | undefined {
  const sharing = (o: PromptFile): boolean => !o.scope || !f.scope || o.scope.some((a) => f.scope?.includes(a));
  const lower = files.filter((o) => !o.error && o.file === f.file && rankOf(o) < rankOf(f) && sharing(o));
  return lower.toSorted((a, b) => rankOf(a) - rankOf(b)).at(-1);
}

/** What an agent reads once the layers are merged. */
export interface Effective {
  agent: string;
  /** The system files in the order they join: layer (base first), then `order`, then module name, then file name. */
  system: PromptFile[];
  /** The turn, tool and schema files, found by name, sorted by name. */
  lookups: PromptFile[];
  /** The modules the operator leaves out, with why. */
  rejected: PromptFile[];
  /** Conflicts the operator reports as an error, such as two modules of one layer giving one file. */
  conflicts: string[];
}

/**
 * Whether `f` takes the place of `prev`, which was chosen first for the same file name: a higher layer wins, and in one layer a file written for a role wins over one that names no role; in one rank a
 * Default yields to a module that is not one, of two Defaults the lower module name stays, and two plain modules conflict.
 */
function takesPlace(prev: PromptFile, f: PromptFile): boolean | string {
  if (rankOf(f) !== rankOf(prev)) return rankOf(f) > rankOf(prev);
  if (prev.isDefault && f.isDefault) return f.module < prev.module;
  if (prev.isDefault) return true;
  if (f.isDefault) return false;
  return `modules ${prev.module} and ${f.module} both give file ${f.file} in the ${f.layer} layer`;
}

const lessSystem = (a: PromptFile, b: PromptFile): number =>
  rankOf(a) - rankOf(b) || a.order - b.order || byCodeUnits(a.module, b.module) || byCodeUnits(a.file, b.file);

/**
 * Merges the layers for one agent the way the operator does. The same file name in a higher layer replaces a lower one; a new
 * name adds. Modules with an error are left out and listed. Two plain modules of one layer that give one file are a conflict
 * (an error in the operator): the first stays here, and the conflict is listed.
 */
export function effectiveFor(files: PromptFile[], agent: string): Effective {
  const mine = filesFor(files, agent);
  const chosen = new Map<string, PromptFile>();
  const conflicts: string[] = [];
  for (const f of mine.filter((m) => !m.error)) {
    const prev = chosen.get(f.file);
    const take = prev ? takesPlace(prev, f) : true;
    if (typeof take === 'string') conflicts.push(take);
    else if (take) chosen.set(f.file, f);
  }
  const winners = [...chosen.values()];
  return {
    agent,
    system: winners.filter((f) => f.use === SYSTEM_USE).toSorted(lessSystem),
    lookups: winners.filter((f) => f.use !== SYSTEM_USE).toSorted((a, b) => byCodeUnits(a.file, b.file)),
    rejected: mine.filter((m) => m.error),
    conflicts,
  };
}
