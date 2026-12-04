import * as path from 'node:path';
import { discoverSources, type CrewSource, type ReadText } from './discover';

/** The workspace-state key that holds the folders of the crew sources a person added to the list. */
export const ADDED_KEY = 'crewforge.crewSources';

/** The part of VS Code's Memento the list uses. */
export interface Memory {
  get<T>(key: string, fallback: T): T;
  update(key: string, value: unknown): Thenable<void>;
}

/**
 * The crew sources a person added to Crew Sources: the folders, kept in workspace state. Nothing is
 * listed that was not added, so a workspace's test data, agent worktrees and operator charts never appear on their own.
 */
export class SourceList {
  constructor(private readonly memory: Memory) {}

  /** The folders on the list, in the order they were added. */
  roots(): string[] {
    const stored = this.memory.get<unknown>(ADDED_KEY, []);
    return Array.isArray(stored) ? stored.filter((r): r is string => typeof r === 'string' && r !== '') : [];
  }

  has(root: string): boolean {
    return this.roots().includes(root);
  }

  /** Puts folders on the list; one already there is not repeated. */
  async add(roots: string[]): Promise<void> {
    const kept = this.roots();
    const fresh = roots.filter((r, i) => r !== '' && !kept.includes(r) && roots.indexOf(r) === i);
    if (fresh.length) await this.memory.update(ADDED_KEY, [...kept, ...fresh]);
  }

  /** Takes a folder off the list; its files stay where they are. */
  async remove(root: string): Promise<void> {
    await this.memory.update(ADDED_KEY, this.roots().filter((r) => r !== root));
  }
}

/** Where a search for crews to add does not look: agent worktrees and test data are copies and fixtures, not crews. */
export const SEARCH_SKIPS = /(^|[\\/])(\.claude[\\/]worktrees|testdata|node_modules|\.git|dist)([\\/]|$)/;

/** The files a search of a folder reads: Chart.yaml paths and every other YAML path. */
export interface FoundFiles {
  charts: string[];
  yamls: string[];
}

/** The crew sources inside a folder a person picked, best first by path; worktrees, test data and dependencies are skipped. */
export async function searchCrewSources(folder: string, listFiles: (root: string) => Promise<FoundFiles>, read: ReadText): Promise<CrewSource[]> {
  const found = await listFiles(folder);
  const keep = (file: string) => !SEARCH_SKIPS.test(path.relative(folder, file));
  return discoverSources(found.charts.filter(keep), found.yamls.filter(keep), read);
}

/** The sources whose folder is one of `roots`, which is how a scan of a folder is kept to what was added. */
export function addedOnly(sources: CrewSource[], roots: string[]): CrewSource[] {
  const wanted = new Set(roots);
  return sources.filter((s) => wanted.has(s.root));
}
