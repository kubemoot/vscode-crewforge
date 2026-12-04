import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { IGNORED_DIRS } from './ignored';

/** The Chart.yaml files and every other YAML file under a folder, as paths. */
export interface FoundFiles {
  charts: string[];
  yamls: string[];
}

const YAML = /\.(ya?ml)$/i;

/**
 * The files under one folder the person added or picked, read straight from the disk: the folder may be anywhere, outside the
 * workspace too, which a workspace search does not promise to reach. Symlinks are not followed, and dependencies, git's own
 * files and build output are skipped.
 */
export async function listFilesUnder(root: string): Promise<FoundFiles> {
  const found: FoundFiles = { charts: [], yamls: [] };
  const visit = async (dir: string): Promise<void> => {
    const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
    await Promise.all(
      entries.map(async (entry) => {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (!IGNORED_DIRS.includes(entry.name)) await visit(full);
        } else if (entry.name === 'Chart.yaml') found.charts.push(full);
        else if (entry.isFile() && YAML.test(entry.name)) found.yamls.push(full);
      }),
    );
  };
  await visit(root);
  found.charts.sort((a, b) => a.localeCompare(b));
  found.yamls.sort((a, b) => a.localeCompare(b));
  return found;
}
