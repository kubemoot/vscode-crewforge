import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useErrorOutput } from '../src/views/notify';
import { AddCrewPage, createProblem, LAST_FOLDER_KEY, renderForm, type AddCrewDeps } from '../src/create/addCrewPage';
import type { CrewSource } from '../src/source/discover';
import type { Exec } from '../src/source/render';
import { recorded, resetFake } from './vscodeFake';

const alpha: CrewSource = { kind: 'helm', root: '/w/crews/alpha', label: 'alpha', title: 'Alpha Crew' };
const beta: CrewSource = { kind: 'bundle', root: '/w/crews/beta', label: 'beta' };

let ran: string[][];
let roots: string[];
let memory: Map<string, unknown>;
let closed: number;
let opened: unknown[];
let revealed: unknown[];
let kmoot: { code: number; stdout: string; stderr: string };
let existing: Set<string>;
let lines: string[];
let shown: number;

function make(extra: Partial<AddCrewDeps> = {}): AddCrewPage {
  const exec: Exec = async (_c, args) => {
    ran.push(args);
    if (args[0] === 'version') return { code: 0, stdout: '0.23.0\n', stderr: '' };
    if (args.at(-1) === '--help') return { code: 0, stdout: 'kubectl kmoot crew init\n --display-name\n --template string\n', stderr: '' };
    return kmoot;
  };
  return new AddCrewPage({
    exec,
    connection: () => undefined,
    list: { add: async (r) => void roots.push(...r), roots: () => roots },
    find: async () => [beta, alpha],
    reload: async () => roots.map((root) => ({ kind: 'source', entry: { source: { root } } }) as never),
    reveal: async (n) => void revealed.push(n),
    openCrew: (n) => void opened.push(n),
    memory: { get: <T>(k: string) => memory.get(k) as T | undefined, update: async (k, v) => void memory.set(k, v) },
    workspaceFolders: () => ['/w'],
    isFolder: () => true,
    exists: (t) => existing.has(t),
    progress: (_t, task) => task(),
    close: async () => void closed++,
    ...extra,
  });
}

const type = (page: AddCrewPage, field: string, value: string) => page.field(JSON.stringify({ field, value }));

beforeEach(() => {
  lines = [];
  shown = 0;
  useErrorOutput({ appendLine: (l) => void lines.push(l), show: () => void shown++ });
  resetFake();
  ran = [];
  roots = [];
  memory = new Map();
  closed = 0;
  opened = [];
  revealed = [];
  existing = new Set();
  kmoot = { code: 0, stdout: '', stderr: '' };
});

describe('the Add Crew form state', () => {
  it('starts on Create, in the last folder used or else the workspace root', () => {
    expect(make().state).toMatchObject({ mode: 'create', folder: '/w', display: '', name: '' });
    memory.set(LAST_FOLDER_KEY, '/last');
    expect(make().state.folder).toBe('/last');
    expect(make({ workspaceFolders: () => [], memory: undefined }).state.folder).toBe('');
  });

  it('derives the Kubernetes name from the display name until the person edits it', () => {
    const page = make();
    type(page, 'display', 'Health Guide');
    expect(page.state.name).toBe('health-guide');
    type(page, 'name', 'hg');
    type(page, 'display', 'Health Guide Two');
    expect(page.state.name).toBe('hg');
    type(page, 'name', '');
    type(page, 'display', 'Other');
    expect(page.state.name).toBe('other');
    type(page, 'display', '  ');
    expect(page.state.name).toBe('');
  });

  it('ignores a message that is not a field report, and switches mode and folder', () => {
    const page = make();
    page.field('not json');
    page.field(undefined);
    page.field(JSON.stringify({ field: 1, value: 'x' }));
    page.field(JSON.stringify({ field: 'folder', value: 2 }));
    type(page, 'mode', 'add');
    expect(page.state.mode).toBe('add');
    type(page, 'mode', 'anything');
    expect(page.state.mode).toBe('create');
    page.state.found = [];
    type(page, 'folder', '/x');
    expect(page.state).toMatchObject({ folder: '/x', found: undefined });
  });
});

describe('validation', () => {
  const isFolder = (d: string) => d === '/w';
  const none = () => false;
  it('names the first problem in plain words', () => {
    const ok = { display: 'Demo', name: 'demo', folder: '/w' };
    expect(createProblem(ok, isFolder, none)).toBeUndefined();
    expect(createProblem({ ...ok, display: '' }, isFolder, none)).toBeUndefined();
    expect(createProblem({ ...ok, display: 'a\tb' }, isFolder, none)).toMatch(/^Display name: /);
    expect(createProblem({ ...ok, name: '' }, isFolder, none)).toBe('Kubernetes name: Enter a name.');
    expect(createProblem({ ...ok, name: 'Demo' }, isFolder, none)).toMatch(/^Kubernetes name: Use lowercase/);
    expect(createProblem({ ...ok, name: 'a'.repeat(64) }, isFolder, none)).toMatch(/^Kubernetes name: Keep it to/);
    expect(createProblem({ ...ok, folder: ' ' }, isFolder, none)).toBe('Choose a folder.');
    expect(createProblem({ ...ok, folder: '/nope' }, isFolder, none)).toBe('The folder /nope does not exist.');
    expect(createProblem(ok, isFolder, (t) => t === '/w/demo')).toBe('/w/demo already exists.');
  });
});

describe('the rendered form', () => {
  it('shows two radio choices, labelled fields, the preview, and Create beside Cancel', async () => {
    const page = make();
    type(page, 'display', 'Demo');
    const html = await page.render();
    expect(html).toContain('type="radio" name="mode" id="mode-create" value="create" data-field="mode" checked');
    expect(html).toContain('Create a new crew');
    expect(html).toContain('Add an existing crew');
    expect(html).toContain('<label for="f-display">Display name</label>');
    expect(html).toContain('<label for="f-name">Kubernetes name</label>');
    expect(html).toContain('<label for="f-folder">Folder</label>');
    expect(html).toContain('data-autofocus');
    expect(html).toContain('Creates /w/demo/');
    expect(html).toContain('Lowercase letters, digits and \'-\', at most');
    expect(html).toContain('data-action="learnNames"');
    expect(html).toMatch(/data-action="create"[^>]*>Create</);
    expect(html).toContain('data-cancel');
    expect(html).not.toMatch(/enter to confirm/i);
    expect(html).not.toContain('aria-invalid');
  });

  it('disables Create with its reason until valid, and marks the invalid field', async () => {
    const page = make();
    expect(await page.render()).toMatch(/data-action="create"[^>]*disabled/);
    expect(await page.render()).toContain('Kubernetes name: Enter a name.');
    type(page, 'name', 'Bad Name');
    expect(await page.render()).toContain('aria-invalid="true"');
    type(page, 'name', 'good');
    expect(await page.render()).not.toMatch(/data-action="create"[^>]*disabled/);
  });

  it('escapes what was typed', async () => {
    const page = make();
    type(page, 'display', '<script>x</script>');
    expect(await page.render()).not.toContain('<script>x');
  });

  it('shows an error with a way to the kmoot releases', () => {
    const html = renderForm({ ...make().state, error: 'needs kmoot', kmootError: true }, undefined, 0);
    expect(html).toContain('needs kmoot');
    expect(html).toContain('data-action="openReleases"');
  });
});

describe('Create a new crew', () => {
  it('scaffolds with kubectl kmoot crew init, adds the source, reveals it, opens its page and closes the form', async () => {
    const page = make();
    type(page, 'display', 'Health Guide');
    await page.actions.create();
    expect(ran.at(-1)?.slice(0, 3)).toEqual(['crew', 'init', 'health-guide']);
    expect(ran.at(-1)).toContain('Health Guide');
    expect(roots).toEqual(['/w/health-guide']);
    expect(revealed).toHaveLength(1);
    expect(opened).toHaveLength(1);
    expect(closed).toBe(1);
    expect(memory.get(LAST_FOLDER_KEY)).toBe('/w');
    expect(page.state.error).toBeUndefined();
  });

  it('offers the cluster\'s CrewArchetypes with panel chosen, and writes the one picked with --archetype when kmoot has --template', async () => {
    const page = make({ archetypes: async () => ['panel', 'ring'], exec: async (_c, args) => (args[0] === 'version' ? { code: 0, stdout: '0.23.0\n', stderr: '' } : args.at(-1) === '--help' ? { code: 0, stdout: 'crew init\n --display-name\n --template string\n', stderr: '' } : (ran.push(args), kmoot)) });
    expect(page.state.archetype).toBe('panel');
    const html = await page.render();
    expect(html).toContain('<select id="f-archetype" data-field="archetype"');
    expect(html).toContain('<option value="panel" selected>panel</option>');
    expect(html).toContain('<option value="ring">ring</option>');
    type(page, 'name', 'demo');
    type(page, 'archetype', 'ring');
    await page.actions.create();
    expect(ran.at(-1)).toEqual(expect.arrayContaining(['--archetype', 'ring']));
  });

  it('reads the archetypes once however often it renders', async () => {
    let reads = 0;
    const page = make({ archetypes: async () => (reads++, ['panel']) });
    await page.render();
    await page.render();
    expect(reads).toBe(1);
  });

  it('refuses a kmoot without --template before running it, and says to update it', async () => {
    const page = make({ exec: async (_c, args) => (args[0] === 'version' ? { code: 0, stdout: '0.23.0\n', stderr: '' } : args.at(-1) === '--help' ? { code: 0, stdout: 'crew init\n --display-name\n', stderr: '' } : (ran.push(args), kmoot)) });
    type(page, 'name', 'demo');
    await page.actions.create();
    expect(ran.filter((a) => a[0] === 'crew' && a.at(-1) !== '--help')).toEqual([]);
    expect(page.state.error).toContain('kubectl krew upgrade kmoot');
    expect(page.state.kmootError).toBe(true);
  });

  it('asks for the CrewArchetype as text when the cluster cannot list them, and refuses a name that is not a Kubernetes name', async () => {
    const page = make({ archetypes: async () => Promise.reject(new Error('no cluster')) });
    const html = await page.render();
    expect(html).toContain('id="f-archetype"');
    expect(html).toContain("The cluster's archetypes could not be listed.");
    expect(html).not.toContain('<select id="f-archetype"');
    type(page, 'name', 'demo');
    type(page, 'archetype', 'Not A Name');
    expect(page.createBlocked).toMatch(/^CrewArchetype: .*use lowercase/);
    expect(await page.render()).toContain('aria-invalid="true"');
    await page.actions.create();
    expect(ran).toEqual([]);
    type(page, 'archetype', 'ring');
    expect(page.createBlocked).toBeUndefined();
  });

  it('uses the name as the display name when none is given, and passes kmoot warnings on', async () => {
    kmoot = { code: 0, stdout: '', stderr: 'warning: no model' };
    const page = make();
    type(page, 'name', 'demo');
    await page.actions.create();
    expect(ran.at(-1)).toContain('demo');
    expect(lines).toEqual(['kmoot: warning: no model']);
    expect(recorded.warnings).toEqual([]);
  });

  it('does nothing while the form is invalid, and says why on the page', async () => {
    const page = make();
    await page.actions.create();
    expect(page.state.error).toBe('Kubernetes name: Enter a name.');
    expect(ran).toEqual([]);
  });

  it('shows kmoot problems inline, never as a message', async () => {
    const page = make({ exec: async () => ({ code: 127, stdout: '', stderr: '' }) });
    type(page, 'name', 'demo');
    await page.actions.create();
    expect(page.state.error).toContain('needs kmoot');
    expect(page.state.kmootError).toBe(true);
    kmoot = { code: 1, stdout: '', stderr: 'boom' };
    const failing = make();
    type(failing, 'name', 'demo');
    await failing.actions.create();
    expect(failing.state.error).toBe('kmoot could not create the crew demo.');
    expect(failing.state.hasOutput).toBe(true);
    expect(lines).toEqual(['kmoot failed: boom']);
    expect(await failing.render()).toContain('data-action="showOutput"');
    await failing.actions.showOutput();
    expect(shown).toBe(1);
    expect(failing.state.kmootError).toBe(false);
    expect(closed).toBe(0);
    expect(recorded.errors).toEqual([]);
    expect(recorded.modalErrors).toEqual([]);
  });

  it('says so when the new crew is not listed', async () => {
    const page = make({ reload: async () => [] });
    type(page, 'name', 'demo');
    await page.actions.create();
    expect(page.state.error).toContain('does not list it');
    expect(closed).toBe(0);
  });

  it('refuses a second press while one is under way', async () => {
    const page = make();
    type(page, 'name', 'demo');
    await Promise.all([page.actions.create(), page.actions.create()]);
    expect(roots).toEqual(['/w/demo']);
  });
});

describe('Add an existing crew', () => {
  it('searches with progress and lists the crews with their kind and relative path, ticked', async () => {
    const progress = vi.fn(((_t: string, task: () => Promise<unknown>) => task()) as never) as unknown as NonNullable<AddCrewDeps['progress']> & ReturnType<typeof vi.fn>;
    const page = make({ progress });
    type(page, 'mode', 'add');
    type(page, 'folder', '/w');
    await page.actions.search();
    expect(progress.mock.calls[0][0]).toContain('Searching /w');
    const html = await page.render();
    expect(html).toContain('Alpha Crew');
    expect(html).toContain('(Helm chart)');
    expect(html).toContain('(Bundle)');
    expect(html).toContain('crews/alpha');
    expect(html).toContain('Add 2 crews');
    expect(page.chosen.map((f) => f.source.label)).toEqual(['alpha', 'beta']);
  });

  it('shows crews already in Crew Sources checked, disabled and marked, and counts only the others', async () => {
    roots = [alpha.root];
    const page = make();
    type(page, 'mode', 'add');
    await page.actions.search();
    const html = await page.render();
    expect(html).toMatch(/data-field="pick:\/w\/crews\/alpha" checked disabled/);
    expect(html).toContain('already added');
    expect(html).toContain('Add 1 crew<');
    type(page, 'pick:/w/crews/beta', 'false');
    expect(await page.render()).toMatch(/Add crews<\/button><span class="reason"[^>]*>Tick a crew to add/);
    type(page, 'pick:/w/crews/beta', 'true');
    expect(page.chosen).toHaveLength(1);
  });

  it('adds the ticked crews, reveals them and closes', async () => {
    const page = make();
    type(page, 'mode', 'add');
    await page.actions.search();
    type(page, 'pick:/w/crews/alpha', 'false');
    await page.actions.add();
    expect(roots).toEqual(['/w/crews/beta']);
    expect(revealed).toHaveLength(1);
    expect(closed).toBe(1);
  });

  it('adds nothing when nothing is ticked, and says when the search found nothing or the folder is wrong', async () => {
    const page = make({ find: async () => [] });
    type(page, 'mode', 'add');
    expect(await page.render()).toContain('Search a folder first.');
    await page.actions.add();
    expect(roots).toEqual([]);
    await page.actions.search();
    expect(await page.render()).toContain('No crews found in this folder (/w).');
    type(page, 'folder', '');
    await page.actions.search();
    expect(page.state.error).toBe('Choose a folder.');
    const missing = make({ isFolder: () => false });
    await missing.actions.search();
    expect(missing.state.error).toBe('The folder /w does not exist.');
  });

  it('shows a failed search on the page', async () => {
    const page = make({ find: async () => Promise.reject(new Error('unreadable')) });
    await page.actions.search();
    expect(page.state.error).toBe('unreadable');
    expect(page.state.busy).toBe(false);
  });
});

describe('Browse and Cancel', () => {
  it('opens the folder dialog at the field and remembers the folder picked', async () => {
    const browse = vi.fn(async () => '/picked');
    const page = make({ browse });
    type(page, 'folder', '/typed');
    await page.actions.browse();
    expect(browse).toHaveBeenCalledWith('/typed');
    expect(page.state.folder).toBe('/picked');
    expect(memory.get(LAST_FOLDER_KEY)).toBe('/picked');
    const cancelled = make({ browse: async () => undefined });
    await cancelled.actions.browse();
    expect(cancelled.state.folder).toBe('/picked');
  });

  it('asks the folder dialog to choose folders only, starting at the field', async () => {
    const page = make({ browse: undefined });
    recorded.openDialog = undefined;
    await page.actions.browse();
    expect(recorded.openDialogStarts.at(-1)).toContain('/w');
  });

  it('closes on Cancel', async () => {
    const page = make();
    await page.actions.cancel();
    expect(closed).toBe(1);
  });

  it('opens the Kubernetes names page and the kmoot releases', async () => {
    const page = make();
    await page.actions.learnNames();
    await page.actions.openReleases();
    expect(recorded.opened.map(String)).toEqual(expect.arrayContaining([expect.stringContaining('kubernetes.io'), expect.stringContaining('kmoot/releases')]));
  });
});

describe('Create Crew Here, on a Moot', () => {
  const here = { moot: { name: 'team-a', namespace: 'team-a-space' } };

  it('is titled for the Moot, offers no Add existing, and has one button bar with Create and Cancel', async () => {
    const page = make();
    page.use(here);
    expect(page.title()).toBe('New crew in Moot team-a');
    const html = await page.render();
    expect(html).toContain('New crew in Moot team-a');
    expect(html).not.toContain('Add an existing crew');
    expect(html).not.toContain('name="mode"');
    expect(html.match(/class="actions bar"/g)).toHaveLength(1);
    expect(html.indexOf('data-action="create"')).toBeLessThan(html.indexOf('data-cancel'));
  });

  it('deploys the new crew to that Moot after creating, and says so', async () => {
    const deployed: string[][] = [];
    const page = make({ deployHere: async (root, namespace) => void deployed.push([root, namespace]) });
    page.use(here);
    type(page, 'display', 'Hello');
    await page.actions.create();
    expect(deployed).toEqual([[expect.stringContaining('hello'), 'team-a-space']]);
    expect(recorded.said.at(-1)).toContain('Deploying it to the Moot team-a');
  });

  it('reports a failed deploy by name, and keeps the created crew', async () => {
    const page = make({ deployHere: async () => Promise.reject(new Error('helm broke')) });
    page.use(here);
    type(page, 'display', 'Hello');
    await page.actions.create();
    await new Promise((r) => setTimeout(r, 0));
    expect(recorded.errors.at(-1)).toContain('was created, but deploying it to the Moot team-a failed: helm broke');
    expect(roots).toHaveLength(1);
  });

  it('does not deploy when the page was not opened on a Moot', async () => {
    const deployed: string[] = [];
    const page = make({ deployHere: async (root) => void deployed.push(root) });
    type(page, 'display', 'Hello');
    await page.actions.create();
    expect(deployed).toEqual([]);
  });
});
