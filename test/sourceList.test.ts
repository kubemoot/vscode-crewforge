import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CrewSource } from '../src/source/discover';
import { SourceListCommands } from '../src/source/listCommands';
import { addedOnly, ADDED_KEY, searchCrewSources, SEARCH_SKIPS, SourceList } from '../src/source/sourceList';
import { SourceService, type SourceEntry } from '../src/source/service';
import { recorded, resetFake, Uri, workspaceState } from './vscodeFake';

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

describe('Add Crew', () => {
  const found: CrewSource[] = [
    { kind: 'helm', root: '/w/crews/alpha', label: 'alpha' },
    { kind: 'bundle', root: '/w/crews/beta', label: 'beta' },
  ];
  let list: SourceList;
  let reloaded: number;

  const commands = (sources: CrewSource[] = found) => {
    list = new SourceList(workspaceState as never);
    reloaded = 0;
    const find = vi.fn(async () => sources);
    return { find, commands: new SourceListCommands({ list, find, reload: async () => (reloaded++, []) }) };
  };

  it('searches the folder the person picks, and adds the crews the person ticks', async () => {
    const { find, commands: c } = commands();
    recorded.openDialog = [Uri.file('/w/crews') as never];
    recorded.quickPicks.push((items: { label: string; source: CrewSource }[]) => [items[1]]);
    expect(await c.addExisting()).toEqual(['/w/crews/beta']);
    expect(find).toHaveBeenCalledWith('/w/crews');
    expect(list.roots()).toEqual(['/w/crews/beta']);
    expect(reloaded).toBe(1);
  });

  describe('Add Crew from the workspace', () => {
    const memory = () => {
      const kept = new Map<string, unknown>();
      return { kept, get: <T>(k: string) => kept.get(k) as T | undefined, update: async (k: string, v: unknown) => void kept.set(k, v) };
    };
    const make = (extra: Partial<ConstructorParameters<typeof SourceListCommands>[0]> = {}) => {
      list = new SourceList(workspaceState as never);
      return new SourceListCommands({ list, find: async (folder) => (folder === '/w' ? found : []), reload: async () => [], workspaceFolders: () => ['/w', '/w2'], ...extra });
    };

    it('offers the crews found under the workspace folders first, with Browse... last, and adds the ones ticked', async () => {
      let shown: { label: string }[] = [];
      recorded.quickPicks.push((items: { label: string; source?: CrewSource }[]) => ((shown = items), [items[0]]));
      expect(await make().addExisting()).toEqual(['/w/crews/alpha']);
      expect(shown.map((i) => i.label)).toEqual(['alpha', 'beta', '$(folder-opened) Browse...']);
      expect(recorded.openDialogStarts).toEqual([]);
    });

    it('leaves out crews already on the list, and goes straight to the folder dialog when none is left', async () => {
      const c = make();
      await list.add(['/w/crews/alpha', '/w/crews/beta']);
      recorded.openDialog = undefined as never;
      expect(await c.addExisting()).toEqual([]);
      expect(recorded.quickPicks).toEqual([]);
      expect(recorded.openDialogStarts).toEqual(['/w']);
    });

    it('opens Browse... where the last folder was, remembers the folder picked, and never starts in the working folder', async () => {
      const mem = memory();
      mem.kept.set('crewforge.lastFolder', '/last');
      const c = make({ memory: mem, find: async (folder) => (folder === '/w' ? found : folder === '/elsewhere' ? [{ kind: 'helm', root: '/elsewhere/x', label: 'x' }] : []) });
      recorded.openDialog = [Uri.file('/elsewhere') as never];
      recorded.quickPicks.push((items: { browse?: boolean }[]) => [items.at(-1)]);
      recorded.quickPicks.push((items: unknown[]) => [items[0]]);
      expect(await c.addExisting()).toEqual(['/elsewhere/x']);
      expect(recorded.openDialogStarts).toEqual(['/last']);
      expect(mem.kept.get('crewforge.lastFolder')).toBe('/elsewhere');
    });

    it('starts the dialog in the workspace root when no folder was remembered, and adds the ticked crews with the browsed ones', async () => {
      const c = make({ find: async (folder) => (folder === '/w' ? found : folder === '/other' ? [{ kind: 'helm', root: '/other/y', label: 'y' }] : []) });
      recorded.openDialog = [Uri.file('/other') as never];
      recorded.quickPicks.push((items: unknown[]) => [items[0], items.at(-1)]);
      recorded.quickPicks.push((items: unknown[]) => [items[0]]);
      expect(await c.addExisting()).toEqual(['/w/crews/alpha', '/other/y']);
      expect(recorded.openDialogStarts).toEqual(['/w']);
    });

    it('adds nothing when the pick is dismissed, and survives a folder that cannot be searched', async () => {
      recorded.quickPicks.push(undefined);
      expect(await make().addExisting()).toEqual([]);
      const c = make({ find: async (f) => (f === '/w' ? Promise.reject(new Error('unreadable')) : found) });
      recorded.quickPicks.push((items: unknown[]) => [items[0]]);
      expect(await c.addExisting()).toEqual(['/w/crews/alpha']);
    });
  });

  it('selects the row of the crew it added, and shows nothing when the dialog or the pick is cancelled', async () => {
    list = new SourceList(workspaceState as never);
    const revealed: string[] = [];
    const nodes = ['/w/crews/alpha', '/w/crews/beta'].map((root) => ({ kind: 'source', entry: { source: { root } } }));
    const c = new SourceListCommands({ list, find: async () => found, reload: async () => nodes as never, reveal: async (n) => void revealed.push((n as never as { entry: { source: { root: string } } }).entry.source.root) });
    recorded.openDialog = [Uri.file('/w/crews') as never];
    recorded.quickPicks.push((items: { source: CrewSource }[]) => [items[1], items[0]]);
    await c.addExisting();
    expect(revealed).toEqual(['/w/crews/beta']);
    recorded.openDialog = undefined as never;
    expect(await c.addExisting()).toEqual([]);
    recorded.openDialog = [Uri.file('/w/crews') as never];
    recorded.quickPicks.push(undefined);
    expect(await c.addExisting()).toEqual([]);
    expect(revealed).toEqual(['/w/crews/beta']);
    expect(recorded.info).toEqual([]);
    expect(recorded.errors).toEqual([]);
  });

  it('adds without a view to reveal in, and when the list did not return the rows', async () => {
    list = new SourceList(workspaceState as never);
    const c = new SourceListCommands({ list, find: async () => found, reload: async () => [], reveal: async () => Promise.reject(new Error('not asked')) });
    recorded.openDialog = [Uri.file('/w/crews') as never];
    recorded.quickPicks.push((items: { source: CrewSource }[]) => [items[0]]);
    expect(await c.addExisting()).toEqual(['/w/crews/alpha']);
    const none = new SourceListCommands({ list, find: async () => found, reload: async () => [], reveal: async () => Promise.reject(new Error('not asked')) });
    recorded.quickPicks.push((items: { source: CrewSource }[]) => [items[0]]);
    expect(await none.addExisting()).toEqual(['/w/crews/alpha']);
  });

  it('takes the folder from a picker the host sets instead of opening the dialog', async () => {
    list = new SourceList(workspaceState as never);
    const find = vi.fn(async () => found);
    const pick = vi.fn(async () => [Uri.file('/w/other') as never]);
    const c = new SourceListCommands({ list, find, reload: async () => [], pickFolder: pick });
    recorded.openDialog = [Uri.file('/w/dialog') as never];
    recorded.quickPicks.push((items: { label: string; source: CrewSource }[]) => [items[0]]);
    expect(await c.addExisting()).toEqual(['/w/crews/alpha']);
    expect(pick).toHaveBeenCalled();
    expect(find).toHaveBeenCalledWith('/w/other');
  });

  it('shows each crew by the name people read, its kind, and its path', async () => {
    const { commands: c } = commands([{ kind: 'helm', root: '/w/crews/alpha', label: 'alpha', title: 'Alpha Crew' }]);
    recorded.openDialog = [Uri.file('/w/crews') as never];
    let shown: unknown[] = [];
    recorded.quickPicks.push((items: unknown[]) => ((shown = items), []));
    await c.addExisting();
    expect(shown).toMatchObject([{ label: 'Alpha Crew', description: 'Helm chart', detail: '/w/crews/alpha' }]);
  });

  it('Add Crew asks once whether to create a crew or add an existing one, and does that', async () => {
    const { commands: c } = commands();
    const create = vi.fn(async () => undefined);
    recorded.quickPicks.push((items: { pick: string }[]) => items.find((i) => i.pick === 'created'));
    expect(await c.addCrew(create)).toBe('created');
    expect(create).toHaveBeenCalledTimes(1);
    recorded.openDialog = [Uri.file('/w/crews') as never];
    recorded.quickPicks.push((items: { pick: string }[]) => items.find((i) => i.pick === 'added'), (items: { label: string; source: CrewSource }[]) => [items[0]]);
    expect(await c.addCrew(create)).toBe('added');
    expect(create).toHaveBeenCalledTimes(1);
    expect(list.roots()).toEqual(['/w/crews/alpha']);
    recorded.quickPicks.push(undefined);
    expect(await c.addCrew(create)).toBeUndefined();
  });

  it('offers a lone crew ticked, and says so when the folder holds none', async () => {
    const { commands: c } = commands([found[0]]);
    recorded.openDialog = [Uri.file('/w/crews') as never];
    recorded.quickPicks.push((items: { picked?: boolean }[]) => (items[0].picked ? items : []));
    expect(await c.addExisting()).toEqual(['/w/crews/alpha']);
    const none = commands([]);
    recorded.openDialog = [Uri.file('/w/empty') as never];
    expect(await none.commands.addExisting()).toEqual([]);
    expect(recorded.info.at(-1)).toContain('No crew chart or bundle of manifests found in /w/empty');
    expect(list.roots()).toEqual(['/w/crews/alpha']);
  });

  it('adds nothing when the person cancels the folder or ticks none', async () => {
    const { find, commands: c } = commands();
    recorded.openDialog = undefined;
    expect(await c.addExisting()).toEqual([]);
    expect(find).not.toHaveBeenCalled();
    recorded.openDialog = [Uri.file('/w/crews') as never];
    recorded.quickPicks.push(undefined);
    expect(await c.addExisting()).toEqual([]);
    expect(list.roots()).toEqual([]);
    expect(reloaded).toBe(0);
  });
});

describe('Remove from List', () => {
  it('takes the crew source off the list, says its files are kept, and deletes nothing', async () => {
    const list = new SourceList(workspaceState as never);
    await list.add(['/w/crews/alpha', '/w/crews/beta']);
    let reloaded = 0;
    const commands = new SourceListCommands({ list, find: async () => [], reload: async () => (reloaded++, []) });
    expect(await commands.removeFromList({ kind: 'source', entry: entryAt('/w/crews/alpha') })).toBe(true);
    expect(list.roots()).toEqual(['/w/crews/beta']);
    expect(reloaded).toBe(1);
    expect(recorded.said.at(-1)).toBe('Removed alpha from Crew Sources. Its files are kept in /w/crews/alpha.');
    expect(recorded.trashed).toEqual([]);
  });

  it('does nothing for a row that is no crew source', async () => {
    const list = new SourceList(workspaceState as never);
    await list.add(['/w/crews/alpha']);
    const commands = new SourceListCommands({ list, find: async () => [], reload: async () => [] });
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
