import { beforeEach, describe, expect, it } from 'vitest';
import type { CrewSource } from '../src/source/discover';
import { SourceListCommands } from '../src/source/listCommands';
import { addedOnly, ADDED_KEY, searchCrewSources, SEARCH_SKIPS, SourceList } from '../src/source/sourceList';
import { SourceService, type SourceEntry } from '../src/source/service';
import { recorded, resetFake, workspaceState } from './vscodeFake';

const CREW = 'apiVersion: kubemoot.ai/v1alpha1\nkind: Crew\nmetadata:\n  name: demo\n';

const entryAt = (root: string): SourceEntry => ({ source: { kind: 'bundle', root, label: root.split('/').pop() as string }, identity: { id: `local:${root}` }, crewName: 'demo', rendered: [] }) as unknown as SourceEntry;

beforeEach(resetFake);

describe('the Crew Sources list', () => {
  it('starts empty, whatever the workspace holds', () => {
    expect(new SourceList(workspaceState as never).roots()).toEqual([]);
  });

  it('keeps what was added in workspace state, in order, without repeating a folder', async () => {
    const list = new SourceList(workspaceState as never);
    await list.add(['/w/b', '/w/a']);
    await list.add(['/w/a', '/w/c', '/w/c', '']);
    expect(list.roots()).toEqual(['/w/b', '/w/a', '/w/c']);
    expect(recorded.workspaceState.get(ADDED_KEY)).toEqual(['/w/b', '/w/a', '/w/c']);
    expect(list.has('/w/a')).toBe(true);
    expect(list.has('/w/z')).toBe(false);
    expect(new SourceList(workspaceState as never).roots()).toEqual(['/w/b', '/w/a', '/w/c']);
  });

  it('takes a folder off the list and leaves the rest', async () => {
    const list = new SourceList(workspaceState as never);
    await list.add(['/w/a', '/w/b']);
    await list.remove('/w/a');
    await list.remove('/w/never');
    expect(list.roots()).toEqual(['/w/b']);
  });

  it('ignores stored junk instead of failing on it', async () => {
    await workspaceState.update(ADDED_KEY, 'not a list');
    expect(new SourceList(workspaceState as never).roots()).toEqual([]);
    await workspaceState.update(ADDED_KEY, ['/w/a', 7, null, '']);
    expect(new SourceList(workspaceState as never).roots()).toEqual(['/w/a']);
  });
});

describe('searching a folder for crews to add', () => {
  const read = async (file: string) => (file.endsWith('.yaml') && !file.endsWith('Chart.yaml') ? CREW : 'name: x\n');

  it('finds the crews in the folder and skips agent worktrees, test data, dependencies and build output', async () => {
    const yamls = ['/w/crews/one/crew.yaml', '/w/crews/.claude/worktrees/x/crew.yaml', '/w/crews/testdata/crew.yaml', '/w/crews/node_modules/p/crew.yaml', '/w/crews/dist/crew.yaml', '/w/crews/.git/x/crew.yaml'];
    const found = await searchCrewSources('/w/crews', async () => ({ charts: [], yamls }), read);
    expect(found.map((s) => s.root)).toEqual(['/w/crews/one']);
    expect(SEARCH_SKIPS.test('.claude/worktrees/a/b.yaml')).toBe(true);
    expect(SEARCH_SKIPS.test('charts/crew/templates/crew.yaml')).toBe(false);
  });

  it('keeps only the sources whose folder was added', () => {
    const sources: CrewSource[] = [
      { kind: 'bundle', root: '/w/a', label: 'a' },
      { kind: 'helm', root: '/w/b', label: 'b' },
    ];
    expect(addedOnly(sources, ['/w/b'])).toEqual([sources[1]]);
    expect(addedOnly(sources, [])).toEqual([]);
  });
});

describe('Crew Sources loads only what was added', () => {
  const service = (roots: string[]) =>
    new SourceService({
      exec: async () => ({ code: 128, stdout: '', stderr: '' }),
      readText: async () => CREW,
      readYamlFiles: async () => [],
      addedRoots: () => roots,
      listFiles: async (root) => ({ charts: [], yamls: [`${root}/crew.yaml`, '/w/other/crew.yaml'] }),
    });

  it('lists nothing from an empty list, however many crews the workspace holds', async () => {
    expect(await service([]).load()).toEqual([]);
  });

  it('lists the added crews, and no other crew the search passed', async () => {
    const loaded = await service(['/w/mine']).load();
    expect(loaded.map((e) => e.source.root)).toEqual(['/w/mine']);
  });
});

describe('Remove from List', () => {
  it('takes the crew source off the list, says its files are kept, and deletes nothing', async () => {
    const list = new SourceList(workspaceState as never);
    await list.add(['/w/crews/alpha', '/w/crews/beta']);
    let reloaded = 0;
    const commands = new SourceListCommands({ list, reload: async () => (reloaded++, []) });
    expect(await commands.removeFromList({ kind: 'source', entry: entryAt('/w/crews/alpha') })).toBe(true);
    expect(list.roots()).toEqual(['/w/crews/beta']);
    expect(reloaded).toBe(1);
    expect(recorded.said.at(-1)).toBe('Removed alpha from Crew Sources. Its files are kept in /w/crews/alpha.');
    expect(recorded.trashed).toEqual([]);
  });

  it('does nothing for a row that is no crew source', async () => {
    const list = new SourceList(workspaceState as never);
    await list.add(['/w/crews/alpha']);
    const commands = new SourceListCommands({ list, reload: async () => [] });
    expect(await commands.removeFromList({ kind: 'message', text: 'x' })).toBe(false);
    expect(await commands.removeFromList()).toBe(false);
    expect(list.roots()).toEqual(['/w/crews/alpha']);
  });
});

describe('listing the files under a folder outside the workspace', () => {
  it('reads the disk, finds charts and YAML at any depth, and skips dependencies, git files, build output and symlinks', async () => {
    const fs = await import('node:fs');
    const os = await import('node:os');
    const path = await import('node:path');
    const { listFilesUnder } = await import('../src/source/walk');
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'crewforge-walk-'));
    const put = (rel: string, text = 'x: 1\n') => {
      fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
      fs.writeFileSync(path.join(root, rel), text);
    };
    put('chart/Chart.yaml');
    put('chart/templates/crew.yaml');
    put('bundle/a.yml');
    put('bundle/notes.txt');
    put('node_modules/p/Chart.yaml');
    put('.git/x.yaml');
    put('dist/y.yaml');
    fs.symlinkSync(path.join(root, 'bundle'), path.join(root, 'link'));
    const found = await listFilesUnder(root);
    expect(found.charts).toEqual([path.join(root, 'chart', 'Chart.yaml')]);
    expect(found.yamls).toEqual([path.join(root, 'bundle', 'a.yml'), path.join(root, 'chart', 'templates', 'crew.yaml')]);
    expect(await listFilesUnder(path.join(root, 'missing'))).toEqual({ charts: [], yamls: [] });
    fs.rmSync(root, { recursive: true, force: true });
  });
});
