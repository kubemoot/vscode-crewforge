import type { SourceList } from './sourceList';
import type { SourceEntry } from './service';
import type { SourceNode } from '../views/sourceTree';
import { said } from '../views/said';

export interface ListDeps {
  list: Pick<SourceList, 'remove'>;
  /** Loads Crew Sources again after the list changed. */
  reload: () => Promise<SourceNode[]>;
}

/** The crew sources in the Crew Sources list: the Add Crew page adds them, Remove from List forgets one. */
export class SourceListCommands {
  constructor(private readonly deps: ListDeps) {}

  /** Takes a crew source off the list and leaves its files where they are. */
  async removeFromList(node?: SourceNode): Promise<boolean> {
    const entry: SourceEntry | undefined = node && 'entry' in node ? node.entry : undefined;
    if (!entry) return false;
    await this.deps.list.remove(entry.source.root);
    await this.deps.reload();
    said(`Removed ${entry.source.label} from Crew Sources. Its files are kept in ${entry.source.root}.`);
    return true;
  }
}
