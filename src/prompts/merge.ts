import { byCodeUnits } from '../text';
import { byLayerThenName, layerRank, sourceName, SYSTEM_USE, type PromptFile } from './model';

/** The files an agent reads: the lower layers' files, and its own agent-layer files. */
export const filesFor = (files: PromptFile[], agent: string): PromptFile[] => files.filter((f) => f.layer !== 'agent' || f.agent === agent);

/** The file `f` replaces: the highest lower layer's file of the same name that applies to the same agent. */
export function replacedBy(files: PromptFile[], f: PromptFile): PromptFile | undefined {
  const lower = files.filter((o) => o.file === f.file && layerRank(o.layer) < layerRank(f.layer) && (o.layer !== 'agent' || o.agent === f.agent));
  return lower.toSorted(byLayerThenName).at(-1);
}

/** What an agent reads once the layers are merged. */
export interface Effective {
  agent: string;
  /** The system files in the order they join: layer (base first), then `order`, then file name. */
  system: PromptFile[];
  /** The turn, tool and schema files, found by name, sorted by name. */
  lookups: PromptFile[];
  /** Problems with the input, such as two files of one name in one layer. */
  notes: string[];
}

/**
 * Merges the layers for one agent. Layers go base, moot, crew, agent; a file of the same name replaces the one below it, a new
 * name adds. Two files of one name in one layer cannot both be read: the one whose module or path sorts last wins, and a note says so.
 */
export function effectiveFor(files: PromptFile[], agent: string): Effective {
  const byName = new Map<string, PromptFile>();
  const notes: string[] = [];
  for (const f of filesFor(files, agent).sort(byLayerThenName)) {
    const earlier = byName.get(f.file);
    if (earlier?.layer === f.layer) notes.push(`${f.file} is in the ${f.layer} layer twice (${sourceName(earlier)} and ${sourceName(f)}); ${sourceName(f)} is used.`);
    byName.set(f.file, f);
  }
  const winners = [...byName.values()];
  const system = winners.filter((f) => f.use === SYSTEM_USE).sort((a, b) => layerRank(a.layer) - layerRank(b.layer) || a.order - b.order || byCodeUnits(a.file, b.file));
  const lookups = winners.filter((f) => f.use !== SYSTEM_USE).sort((a, b) => byCodeUnits(a.file, b.file));
  return { agent, system, lookups, notes };
}
