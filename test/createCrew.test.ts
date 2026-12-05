import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createCrewCommand, CREW_SIZES, DEPLOY_NEXT, showCreatedCrew, SIZE_QUESTION } from '../src/create/createCrew';
import type { SourceNode } from '../src/views/sourceTree';
import { atLeast, compareVersions, createArgs, findOnPath, supportsCrewInit, KMCTL_MIN_BUILD, KMCTL_MIN_VERSION, kmctlProblem, parseVersion, scaffoldCrew } from '../src/create/scaffold';
import type { Exec, ExecOptions } from '../src/source/render';
import { recorded, resetFake, Uri } from './vscodeFake';

let ran: { command: string; args: string[]; options?: ExecOptions }[];
let answer: { code: number; stdout: string; stderr: string };
const here = async (): Promise<string> => '/opt/bin/kmctl';
let version: { code: number; stdout: string; stderr: string };
let help: { code: number; stdout: string; stderr: string };
const exec: Exec = async (command, args, options) => {
  if (args[0] === 'version') return version;
  if (args.at(-1) === '--help') return help;
  ran.push({ command, args, options });
  return answer;
};

beforeEach(() => {
  resetFake();
  ran = [];
  answer = { code: 0, stdout: 'Scaffolded', stderr: '' };
  version = { code: 0, stdout: '0.19.0\n', stderr: '' };
  help = { code: 0, stdout: 'Flags:\n      --display-name string   The name people read\n', stderr: '' };
});

describe('kmctl version check', () => {
  it('parses release, prerelease, build, and v-prefixed versions, and nothing else', () => {
    expect(parseVersion('0.12.0')).toEqual({ release: [0, 12, 0], prerelease: [] });
    expect(parseVersion('v0.13.0-rc.1\n')).toEqual({ release: [0, 13, 0], prerelease: ['rc', 1] });
    expect(parseVersion('1.0.0-alpha.beta+exp.sha.5114f85')).toEqual({ release: [1, 0, 0], prerelease: ['alpha', 'beta'] });
    expect(parseVersion('1.0.0+20130313144700')).toEqual({ release: [1, 0, 0], prerelease: [] });
    expect(parseVersion('dev')).toBeUndefined();
    expect(parseVersion('kmctl version 0.12.0')).toBeUndefined();
    expect(parseVersion('0.12')).toBeUndefined();
    expect(parseVersion('0.12.0-')).toBeUndefined();
    expect(parseVersion('0.12.0-rc..1')).toBeUndefined();
    expect(parseVersion('0.12.0-rc.01')).toBeUndefined();
    expect(parseVersion('0.12.0-rc.')).toBeUndefined();
    expect(parseVersion('0.12.0+')).toBeUndefined();
  });

  it('needs the first kmctl build of the catalog scaffold: 0.19.0-rc.1, named to the user as 0.19.0', async () => {
    expect(parseVersion(KMCTL_MIN_VERSION)).toEqual({ release: [0, 19, 0], prerelease: [] });
    expect(parseVersion(KMCTL_MIN_BUILD)).toEqual({ release: [0, 19, 0], prerelease: ['rc', 1] });
    for (const old of ['0.14.1', '0.15.0', '0.18.0', 'v0.18.1-rc.2', '0.19.0-rc.0', '0.19.0-alpha', '0.19.0-rc']) {
      version = { code: 0, stdout: `${old}\n`, stderr: '' };
      expect(await kmctlProblem(exec), old).toContain(`needs kmctl 0.19.0 or later (for the starter crew); found kmctl ${old.trim()}`);
    }
    for (const ok of ['0.19.0-rc.1-3-gabc', '0.19.0-rc.1', 'v0.19.0-rc.5', '0.19.0-rc.13', 'v0.19.0', '0.19.1-rc.0', '0.20.0-rc.0']) {
      version = { code: 0, stdout: `${ok}\n`, stderr: '' };
      expect(await kmctlProblem(exec), ok).toBeUndefined();
    }
  });

  it('orders versions by semver precedence', () => {
    // The precedence example from semver.org, oldest first.
    const ordered = ['1.0.0-alpha', '1.0.0-alpha.1', '1.0.0-alpha.beta', '1.0.0-beta', '1.0.0-beta.2', '1.0.0-beta.11', '1.0.0-rc.1', '1.0.0'];
    for (let i = 0; i + 1 < ordered.length; i++) {
      const [older, newer] = [parseVersion(ordered[i])!, parseVersion(ordered[i + 1])!];
      expect(compareVersions(older, newer), `${ordered[i]} < ${ordered[i + 1]}`).toBeLessThan(0);
      expect(compareVersions(newer, older), `${ordered[i + 1]} > ${ordered[i]}`).toBeGreaterThan(0);
    }
    expect(compareVersions(parseVersion('1.0.0-rc.1')!, parseVersion('v1.0.0-rc.1+build.7')!)).toBe(0);
    expect(compareVersions(parseVersion('0.9.9')!, parseVersion('0.10.0')!)).toBeLessThan(0);
    expect(compareVersions(parseVersion('2.0.0')!, parseVersion('1.99.99')!)).toBeGreaterThan(0);
    expect(compareVersions(parseVersion('1.0.0-1')!, parseVersion('1.0.0-alpha')!)).toBeLessThan(0);
  });

  it('counts a prerelease below its release', () => {
    const min = parseVersion('0.12.0')!;
    expect(atLeast(parseVersion('0.11.3')!, min)).toBe(false);
    expect(atLeast(parseVersion('0.11.15')!, min)).toBe(false);
    expect(atLeast(parseVersion('0.12.0-rc.1')!, min)).toBe(false);
    expect(atLeast(parseVersion('0.12.0')!, min)).toBe(true);
    expect(atLeast(parseVersion('0.12.1-rc.0')!, min)).toBe(true);
    expect(atLeast(parseVersion('0.12.1')!, min)).toBe(true);
    expect(atLeast(parseVersion('1.0.0')!, min)).toBe(true);
    expect(atLeast(parseVersion('0.9.9')!, min)).toBe(false);
  });

  it('accepts a new enough or development kmctl', async () => {
    expect(await kmctlProblem(exec)).toBeUndefined();
    version = { code: 0, stdout: '0.19.2\n', stderr: '' };
    expect(await kmctlProblem(exec)).toBeUndefined();
    version = { code: 0, stdout: 'dev\n', stderr: '' };
    expect(await kmctlProblem(exec)).toBeUndefined();
  });

  it('asks kmctl create for its help and needs --display-name there, whatever the version says', async () => {
    version = { code: 0, stdout: 'dev\n', stderr: '' };
    help = { code: 0, stdout: 'Flags:\n      --members int\n', stderr: '' };
    expect(await kmctlProblem(exec, here)).toBe(
      'Creating a crew needs a kmctl whose create command takes --display-name, which stores the name people read; found kmctl dev at /opt/bin/kmctl. Install a current release from the kmctl releases page.',
    );
    version = { code: 0, stdout: '0.19.0\n', stderr: '' };
    expect(await kmctlProblem(exec, here)).toContain('found kmctl 0.19.0');
    help = { code: 1, stdout: '', stderr: 'unknown command' };
    expect(await kmctlProblem(exec, here)).toContain('takes --display-name');
    help = { code: 0, stdout: '  --display-name string\n', stderr: '' };
    expect(await kmctlProblem(exec, here)).toBeUndefined();
  });

  it('names the version found, the one needed, and where to get it', async () => {
    version = { code: 0, stdout: '0.13.0\n', stderr: '' };
    expect(await kmctlProblem(exec, here)).toBe(
      'Creating a crew needs kmctl 0.19.0 or later (for the starter crew); found kmctl 0.13.0 at /opt/bin/kmctl. Install a current release from the kmctl releases page.',
    );
    version = { code: 127, stdout: '', stderr: 'not found' };
    expect(await kmctlProblem(exec, here)).toMatch(/needs kmctl 0\.19\.0 or later on your PATH, and none was found\. Install it from the kmctl releases page\./);
    version = { code: 1, stdout: '', stderr: 'unknown flag: --short' };
    expect(await kmctlProblem(exec, here)).toMatch(/`kmctl version` failed at \/opt\/bin\/kmctl: unknown flag: --short/);
    version = { code: 2, stdout: 'odd', stderr: '' };
    expect(await kmctlProblem(exec, here)).toMatch(/failed at .*: odd/);
  });
});

describe('where kmctl is found', () => {
  it('finds the first kmctl on the path list, and says none when no folder holds one', () => {
    const files = new Set(['/b/kmctl', '/c/kmctl']);
    expect(findOnPath('kmctl', '/a:/b:/c', (f) => files.has(f), ':')).toBe('/b/kmctl');
    expect(findOnPath('kmctl', '/a::/z', (f) => files.has(f), ':')).toBeUndefined();
    expect(findOnPath('kmctl', undefined, () => true, ':')).toBeUndefined();
  });

  it('leaves the place out when the path has no kmctl, and the message still names the versions', async () => {
    const exec: Exec = async (_cmd, args) => (args[0] === 'version' ? { code: 0, stdout: '0.13.0\n', stderr: '' } : { code: 0, stdout: '', stderr: '' });
    expect(await kmctlProblem(exec, async () => undefined)).toBe(
      'Creating a crew needs kmctl 0.19.0 or later (for the starter crew); found kmctl 0.13.0. Install a current release from the kmctl releases page.',
    );
  });
});

describe('createArgs', () => {
  it('asks kmctl for a chart without prompts, with the context when given, and names no model or model server', () => {
    expect(createArgs({ name: 'demo', displayName: 'Demo', parent: '/w', members: 2 })).toEqual(['create', 'demo', '--display-name', 'Demo', '--chart', '--no-input', '--members', '2', '-o', '/w']);
    const args = createArgs({ name: 'demo', displayName: 'Demo', parent: '/w', members: 1 }, 'lab');
    expect(args).toEqual(['create', 'demo', '--display-name', 'Demo', '--chart', '--no-input', '--members', '1', '-o', '/w', '--context', 'lab']);
    expect(args.filter((a) => /model|server/.test(a))).toEqual([]);
  });
});

describe('kmctl crew init', () => {
  it('is used when kmctl answers its help, and `kmctl create` otherwise', async () => {
    expect(await supportsCrewInit(exec)).toBe(false);
    help = { code: 0, stdout: 'Usage:\n  kmctl crew init NAME [flags]\n      --display-name string\n', stderr: '' };
    expect(await supportsCrewInit(exec)).toBe(true);
    help = { code: 1, stdout: '', stderr: 'unknown command "crew"' };
    expect(await supportsCrewInit(exec)).toBe(false);
    expect(await supportsCrewInit(async () => Promise.reject(new Error('boom')))).toBe(false);
  });

  it('puts crew init in front of the same flags, and scaffolds with it when supported', async () => {
    const request = { name: 'demo', displayName: 'Demo', parent: '/w', members: 1 };
    expect(createArgs(request, undefined, true).slice(0, 3)).toEqual(['crew', 'init', 'demo']);
    expect(createArgs(request, undefined, true).slice(3)).toEqual(createArgs(request).slice(2));
    help = { code: 0, stdout: 'kmctl crew init --display-name\n', stderr: '' };
    await scaffoldCrew(exec, request);
    expect(ran[0].args.slice(0, 3)).toEqual(['crew', 'init', 'demo']);
    expect(await kmctlProblem(exec, async () => undefined)).toBeUndefined();
    help = { code: 0, stdout: 'kmctl crew init\n', stderr: '' };
    expect(await kmctlProblem(exec, async () => undefined)).toContain('takes --display-name');
  });
});

describe('scaffoldCrew', () => {
  it('runs kmctl with the kubeconfig and returns the chart folder and warnings', async () => {
    answer = { code: 0, stdout: 'ok', stderr: "\nwarning: no model in the cluster's model catalog can call tools\n" };
    const out = await scaffoldCrew(exec, { name: 'demo', displayName: 'demo', parent: '/w', members: 1 }, { source: '/k/config', context: 'lab' });
    expect(out).toEqual({ root: '/w/demo', warnings: "warning: no model in the cluster's model catalog can call tools" });
    expect(ran[0]).toMatchObject({ command: 'kmctl', options: { env: { KUBECONFIG: '/k/config' }, cwd: '/w' } });
    await scaffoldCrew(exec, { name: 'demo', displayName: 'demo', parent: '/w', members: 1 });
    expect(ran[1].options?.env).toBeUndefined();
  });

  it('says how to get kmctl when it is missing, and passes its errors on', async () => {
    answer = { code: 127, stdout: '', stderr: 'kmctl was not found on PATH' };
    await expect(scaffoldCrew(exec, { name: 'demo', displayName: 'demo', parent: '/w', members: 1 })).rejects.toThrow('needs kmctl 0.19.0 or later on your PATH, and none was found');
    answer = { code: 1, stdout: '', stderr: 'directory "/w/demo" already exists\n' };
    await expect(scaffoldCrew(exec, { name: 'demo', displayName: 'demo', parent: '/w', members: 1 })).rejects.toThrow('kmctl create failed: directory "/w/demo" already exists');
  });
});

describe('createCrewCommand', () => {
  let created: string[] = [];
  const run = (folder?: string) => createCrewCommand(exec, { source: '/k/config', context: 'lab' }, async (root) => void created.push(root), folder);
  const first = (items: { label: string }[]) => items[0];

  beforeEach(() => (created = []));

  it('asks for the folder, name, and size only, scaffolds, and hands over the new chart', async () => {
    recorded.workspaceFolders = [{ name: 'crews', uri: Uri.file('/w') }];
    recorded.inputs.push('Demo', 'demo');
    recorded.quickPicks.push(first, (items: { label: string }[]) => items[1]);
    answer = { code: 0, stdout: '', stderr: 'warning: check the catalog' };
    await run();
    expect(ran[0].args).toEqual(['create', 'demo', '--display-name', 'Demo', '--chart', '--no-input', '--members', '2', '-o', '/w', '--context', 'lab']);
    expect(created).toEqual(['/w/demo']);
    expect(recorded.warnings).toEqual(['warning: check the catalog']);
    expect(recorded.quickPickPlaceholders).toHaveLength(2);
    expect(recorded.quickPickPlaceholders[1]).toBe(SIZE_QUESTION);
    expect(SIZE_QUESTION).toContain("the cluster's model catalog");
  });

  it('offers the starter crew from 1 to 5 specialists, each size naming what it adds, and passes the size on', async () => {
    recorded.workspaceFolders = [{ name: 'crews', uri: Uri.file('/w') }];
    recorded.inputs.push('Demo', 'demo');
    let offered: { label: string; description?: string }[] = [];
    recorded.quickPicks.push(first, (items: typeof offered) => ((offered = items), items[4]));
    await run();
    expect(offered).toEqual(CREW_SIZES);
    expect(offered.map((i) => i.label)).toEqual(['1', '2', '3', '4', '5']);
    ['workloads', 'events', 'networking', 'config', 'reviewer'].forEach((key, i) => expect(offered[i].description).toContain(key));
    expect(ran[0].args.slice(6, 8)).toEqual(['--members', '5']);
  });

  it('creates in the Explorer folder of New Kubemoot Crew Here without asking for a folder', async () => {
    recorded.inputs.push('Demo', 'demo');
    recorded.quickPicks.push(first);
    await run('/w/crews/team');
    expect(ran[0].args).toContain('/w/crews/team');
    expect(created).toEqual(['/w/crews/team/demo']);
  });

  it("offers the active file's folder first, then the workspace folders, then a folder picker", async () => {
    recorded.workspaceFolders = [{ name: 'a', uri: Uri.file('/a') }, { name: 'b', uri: Uri.file('/b') }];
    recorded.activeEditor = { document: { uri: Uri.file('/b/sub/notes.md'), languageId: 'markdown', getText: () => '' }, selection: undefined };
    let offered: { detail?: string; description?: string; label: string }[] = [];
    recorded.quickPicks.push((items: typeof offered) => ((offered = items), items[0]), first);
    recorded.inputs.push('Demo', 'demo');
    await run();
    expect(offered.map((i) => i.detail)).toEqual(['/b/sub', '/a', '/b', undefined]);
    expect(offered[0].description).toBe("the active file's folder");
    expect(offered.at(-1)?.label).toContain('Browse');
    expect(created).toEqual(['/b/sub/demo']);
    recorded.openDialog = [Uri.file('/elsewhere')];
    recorded.quickPicks.push((items: typeof offered) => items.at(-1), first);
    recorded.inputs.push('Demo', 'demo');
    await run();
    expect(created.at(-1)).toBe('/elsewhere/demo');
    recorded.openDialog = undefined;
    recorded.quickPicks.push((items: typeof offered) => items.at(-1));
    await run();
    expect(created).toHaveLength(2);
  });

  it('starts from the first workspace folder when the active file is outside the workspace or not a file', async () => {
    recorded.workspaceFolders = [{ name: 'a', uri: Uri.file('/a') }];
    let offered: { detail?: string; description?: string }[] = [];
    for (const uri of [Uri.file('/tmp/x.yaml'), Uri.parse('untitled:Untitled-1')]) {
      recorded.activeEditor = { document: { uri, languageId: 'yaml', getText: () => '' }, selection: undefined };
      recorded.quickPicks.push((items: typeof offered) => ((offered = items), undefined));
      await run();
      expect(offered.map((i) => [i.detail, i.description])).toEqual([['/a', undefined], [undefined, undefined]]);
    }
    expect(ran).toEqual([]);
  });

  it('stops when anything is cancelled', async () => {
    recorded.workspaceFolders = [{ name: 'a', uri: Uri.file('/a') }];
    recorded.quickPicks.push(first, first);
    recorded.inputs.push('Demo', 'demo');
    await run();
    expect(ran[0].args).toEqual(['create', 'demo', '--display-name', 'Demo', '--chart', '--no-input', '--members', '1', '-o', '/a', '--context', 'lab']);
    recorded.quickPicks.push(undefined);
    await run();
    recorded.quickPicks.push(first);
    recorded.inputs.push(undefined);
    await run();
    recorded.quickPicks.push(first, undefined);
    recorded.inputs.push('Demo', 'demo');
    await run();
    expect(ran).toHaveLength(1);
    expect(recorded.quickPicks).toEqual([]);
  });

  it('asks for the display name, then suggests the Kubernetes name from it, editable', async () => {
    recorded.workspaceFolders = [{ name: 'crews', uri: Uri.file('/w') }];
    recorded.inputs.push('  Help Desk Guide ', 'health-guide');
    recorded.quickPicks.push(first, first);
    await run();
    expect(recorded.inputOffers).toEqual([undefined, 'help-desk-guide']);
    expect(ran[0].args.slice(0, 4)).toEqual(['create', 'health-guide', '--display-name', 'Help Desk Guide']);
    expect(created).toEqual(['/w/health-guide']);
  });

  it('stops when the Kubernetes name is cancelled or refused, and refuses a display name over two lines', async () => {
    recorded.workspaceFolders = [{ name: 'crews', uri: Uri.file('/w') }];
    recorded.quickPicks.push(first, first);
    recorded.inputs.push('Demo', undefined);
    await run();
    recorded.quickPicks.push(first);
    recorded.inputs.push('Demo', 'Not Valid');
    await run();
    recorded.quickPicks.push(first);
    recorded.inputs.push('two\nlines');
    await run();
    recorded.quickPicks.push(first);
    recorded.inputs.push('   ');
    await run();
    expect(ran).toEqual([]);
  });

  it('needs an open folder', async () => {
    await run();
    expect(recorded.info[0]).toContain('Open a folder first');
    expect(ran).toEqual([]);
  });

  it('checks kmctl before asking anything, and stops with a modal error when it is too old', async () => {
    recorded.workspaceFolders = [{ name: 'crews', uri: Uri.file('/w') }];
    version = { code: 0, stdout: '0.11.3\n', stderr: '' };
    await run();
    expect(recorded.modalErrors).toHaveLength(1);
    expect(recorded.modalErrors[0]).toContain('found kmctl 0.11.3');
    expect(recorded.modalErrors[0]).toContain('the kmctl releases page');
    expect(recorded.inputs).toEqual([]);
    expect(ran).toEqual([]);
  });

  it('stops with a modal error when kmctl is not on the PATH', async () => {
    recorded.workspaceFolders = [{ name: 'crews', uri: Uri.file('/w') }];
    version = { code: 127, stdout: '', stderr: 'kmctl was not found on PATH' };
    await run();
    expect(recorded.modalErrors).toEqual(['Creating a crew needs kmctl 0.19.0 or later on your PATH, and none was found. Install it from the kmctl releases page.']);
    expect(ran).toEqual([]);
  });

  it("shows a failed scaffold as a modal error with kmctl's message, and hands nothing over", async () => {
    recorded.workspaceFolders = [{ name: 'crews', uri: Uri.file('/w') }];
    recorded.inputs.push('Demo', 'demo');
    recorded.quickPicks.push(first, first);
    answer = { code: 1, stdout: '', stderr: 'Error: unknown flag: --chart\n' };
    await run();
    expect(recorded.modalErrors).toEqual(['CrewForge could not create Demo. kmctl create failed: Error: unknown flag: --chart']);
    expect(created).toEqual([]);
  });
});

describe('showCreatedCrew', () => {
  const entry = (root: string) => ({ source: { kind: 'helm' as const, root, label: 'demo' }, identity: { id: 'local:demo' }, crewName: 'demo' });
  const nodes: SourceNode[] = [{ kind: 'message', text: 'x' }, { kind: 'source', entry: entry('/w/other') }, { kind: 'source', entry: entry('/w/demo') }];
  let revealed: SourceNode[];
  const deps = () => ({ reload: async () => nodes, reveal: async (node: SourceNode) => void revealed.push(node) });

  beforeEach(() => (revealed = []));

  it('selects the crew in Crew Sources, opens crew.yaml beside the README, and offers the dev deploy', async () => {
    recorded.infoAnswers.push(DEPLOY_NEXT);
    await showCreatedCrew('/w/demo', deps());
    expect(revealed).toEqual([nodes[2]]);
    expect(recorded.shownDocuments).toEqual(['/w/demo/README.md', '/w/demo/templates/crew.yaml']);
    expect(recorded.shownOptions[1]).toEqual({ viewColumn: -2, preview: false });
    expect(recorded.info[0]).toContain("It ships no models; the cluster's model catalog supplies them. Next: deploy it to a Moot");
    await vi.waitFor(() => expect(recorded.executed).toEqual([{ id: 'crewforge.deployToNamespace', args: [nodes[2]] }]));
  });

  it('does nothing more when the offer is dismissed, and says when the crew is outside the workspace', async () => {
    const offer = recorded.infoReplies.length;
    await showCreatedCrew('/w/demo', deps());
    expect(recorded.info[offer]).toContain('Next: deploy it to a Moot');
    // Dismissing the offer is acted on once its reply is handled; nothing runs.
    await recorded.infoReplies[offer];
    expect(recorded.executed).toEqual([]);
    await showCreatedCrew('/tmp/lost', deps());
    expect(revealed).toHaveLength(1);
    expect(recorded.info.at(-1)).toContain('outside this workspace');
    expect(recorded.shownDocuments.slice(-2)).toEqual(['/tmp/lost/README.md', '/tmp/lost/templates/crew.yaml']);
  });
});
