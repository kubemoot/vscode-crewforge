import { beforeEach, describe, expect, it } from 'vitest';
import { atLeast, compareVersions, createArgs, findOnPath, supportsCrewInit, KMOOT_MIN_BUILD, KMOOT_MIN_VERSION, kmootProblem, parseVersion, scaffoldCrew, ScaffoldError } from '../src/create/scaffold';
import type { Exec, ExecOptions } from '../src/source/render';
import { resetFake } from './vscodeFake';

let ran: { command: string; args: string[]; options?: ExecOptions }[];
let answer: { code: number; stdout: string; stderr: string };
const here = async (): Promise<string> => '/opt/bin/kmoot';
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
  help = { code: 0, stdout: 'kubectl kmoot crew init\nFlags:\n      --display-name string   The name people read\n      --template string\n', stderr: '' };
});

describe('kubectl kmoot version check', () => {
  it('parses release, prerelease, build, and v-prefixed versions, and nothing else', () => {
    expect(parseVersion('0.12.0')).toEqual({ release: [0, 12, 0], prerelease: [] });
    expect(parseVersion('v0.13.0-rc.1\n')).toEqual({ release: [0, 13, 0], prerelease: ['rc', 1] });
    expect(parseVersion('1.0.0-alpha.beta+exp.sha.5114f85')).toEqual({ release: [1, 0, 0], prerelease: ['alpha', 'beta'] });
    expect(parseVersion('1.0.0+20130313144700')).toEqual({ release: [1, 0, 0], prerelease: [] });
    expect(parseVersion('dev')).toBeUndefined();
    expect(parseVersion('kubectl kmoot version 0.12.0')).toBeUndefined();
    expect(parseVersion('0.12')).toBeUndefined();
    expect(parseVersion('0.12.0-')).toBeUndefined();
    expect(parseVersion('0.12.0-rc..1')).toBeUndefined();
    expect(parseVersion('0.12.0-rc.01')).toBeUndefined();
    expect(parseVersion('0.12.0-rc.')).toBeUndefined();
    expect(parseVersion('0.12.0+')).toBeUndefined();
  });

  it('needs the first kmoot build of the catalog scaffold: 0.19.0-rc.1, named to the user as 0.19.0', async () => {
    expect(parseVersion(KMOOT_MIN_VERSION)).toEqual({ release: [0, 19, 0], prerelease: [] });
    expect(parseVersion(KMOOT_MIN_BUILD)).toEqual({ release: [0, 19, 0], prerelease: ['rc', 1] });
    for (const old of ['0.14.1', '0.15.0', '0.18.0', 'v0.18.1-rc.2', '0.19.0-rc.0', '0.19.0-alpha', '0.19.0-rc']) {
      version = { code: 0, stdout: `${old}\n`, stderr: '' };
      expect(await kmootProblem(exec), old).toContain(`needs kmoot 0.19.0 or later (for the starter crew); found kmoot ${old.trim()}`);
    }
    for (const ok of ['0.19.0-rc.1-3-gabc', '0.19.0-rc.1', 'v0.19.0-rc.5', '0.19.0-rc.13', 'v0.19.0', '0.19.1-rc.0', '0.20.0-rc.0']) {
      version = { code: 0, stdout: `${ok}\n`, stderr: '' };
      expect(await kmootProblem(exec), ok).toBeUndefined();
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

  it('accepts a new enough or development kmoot', async () => {
    expect(await kmootProblem(exec)).toBeUndefined();
    version = { code: 0, stdout: '0.19.2\n', stderr: '' };
    expect(await kmootProblem(exec)).toBeUndefined();
    version = { code: 0, stdout: 'dev\n', stderr: '' };
    expect(await kmootProblem(exec)).toBeUndefined();
  });

  it('asks kubectl kmoot create for its help and needs --display-name there, whatever the version says', async () => {
    version = { code: 0, stdout: 'dev\n', stderr: '' };
    help = { code: 0, stdout: 'Flags:\n      --members int\n', stderr: '' };
    expect(await kmootProblem(exec, here)).toBe(
      'Creating a crew needs a kmoot whose create command takes --display-name, which stores the name people read; found kmoot dev at /opt/bin/kmoot. Install a current release from the kmoot releases page.',
    );
    version = { code: 0, stdout: '0.19.0\n', stderr: '' };
    expect(await kmootProblem(exec, here)).toContain('found kmoot 0.19.0');
    help = { code: 1, stdout: '', stderr: 'unknown command' };
    expect(await kmootProblem(exec, here)).toContain('takes --display-name');
    help = { code: 0, stdout: '  --display-name string\n', stderr: '' };
    expect(await kmootProblem(exec, here)).toContain('takes --template');
    help = { code: 0, stdout: 'crew init\n  --display-name string\n  --template string\n', stderr: '' };
    expect(await kmootProblem(exec, here)).toBeUndefined();
  });

  it('names the version found, the one needed, and where to get it', async () => {
    version = { code: 0, stdout: '0.13.0\n', stderr: '' };
    expect(await kmootProblem(exec, here)).toBe(
      'Creating a crew needs kmoot 0.19.0 or later (for the starter crew); found kmoot 0.13.0 at /opt/bin/kmoot. Install a current release from the kmoot releases page.',
    );
    version = { code: 127, stdout: '', stderr: 'not found' };
    expect(await kmootProblem(exec, here)).toMatch(/needs kmoot 0\.19\.0 or later on your PATH, and none was found\. Install it from the kmoot releases page\./);
    version = { code: 1, stdout: '', stderr: 'unknown flag: --short' };
    expect(await kmootProblem(exec, here)).toMatch(/`kubectl kmoot version` failed at \/opt\/bin\/kmoot: unknown flag: --short/);
    version = { code: 2, stdout: 'odd', stderr: '' };
    expect(await kmootProblem(exec, here)).toMatch(/failed at .*: odd/);
  });
});

describe('where kmoot is found', () => {
  it('finds the first kmoot on the path list, and says none when no folder holds one', () => {
    const files = new Set(['/b/kubectl-kmoot', '/c/kubectl-kmoot']);
    expect(findOnPath('kubectl-kmoot', '/a:/b:/c', (f) => files.has(f), ':')).toBe('/b/kubectl-kmoot');
    expect(findOnPath('kubectl-kmoot', '/a::/z', (f) => files.has(f), ':')).toBeUndefined();
    expect(findOnPath('kubectl-kmoot', undefined, () => true, ':')).toBeUndefined();
  });

  it('leaves the place out when the path has no kmoot, and the message still names the versions', async () => {
    const exec: Exec = async (_cmd, args) => (args[0] === 'version' ? { code: 0, stdout: '0.13.0\n', stderr: '' } : { code: 0, stdout: '', stderr: '' });
    expect(await kmootProblem(exec, async () => undefined)).toBe(
      'Creating a crew needs kmoot 0.19.0 or later (for the starter crew); found kmoot 0.13.0. Install a current release from the kmoot releases page.',
    );
  });
});

describe('createArgs', () => {
  it('asks the older kmoot for a chart with one specialist, and the newer one for a coordinator only, each with the folder flag it has', () => {
    const request = { name: 'demo', displayName: 'Demo', parent: '/w', members: 1 };
    expect(createArgs(request, 'lab')).toEqual(['create', 'demo', '--display-name', 'Demo', '--chart', '--no-input', '--members', '1', '-o', '/w', '--context', 'lab']);
    expect(createArgs(request, undefined, { dirFlag: true })).toEqual(['create', 'demo', '--display-name', 'Demo', '--chart', '--no-input', '--members', '1', '--dir', '/w']);
    const init = createArgs(request, undefined, { crewInit: true });
    expect(init).toEqual(['crew', 'init', 'demo', '--display-name', 'Demo', '--chart', '--no-input', '--members', '1', '--dir', '/w', '--template', 'kubernetes-reader', '--archetype', 'panel']);
    expect(init.filter((a) => /model|server/.test(a))).toEqual([]);
  });
});

describe('the CrewArchetype of a new crew', () => {
  const request = { name: 'demo', displayName: 'Demo', parent: '/w', members: 1, archetype: 'ring', template: 'coordinator' };
  const NEW_HELP = 'kubectl kmoot crew init\n --display-name\n --template string\n --archetype string\n';

  it('is always passed with the scaffold shape: --template picks the shape, --archetype names the CrewArchetype', () => {
    const args = createArgs(request, 'lab', { crewInit: true });
    expect(args.slice(-6)).toEqual(['--template', 'coordinator', '--archetype', 'ring', '--context', 'lab']);
    expect(createArgs({ ...request, archetype: undefined, template: undefined }, undefined, { crewInit: true }).slice(-4)).toEqual(['--template', 'kubernetes-reader', '--archetype', 'panel']);
  });

  it('is passed to kmoot when crew init answers its help with --template', async () => {
    help = { code: 0, stdout: NEW_HELP, stderr: '' };
    await scaffoldCrew(exec, request);
    expect(ran[0].args).toEqual(expect.arrayContaining(['--archetype', 'ring', '--template', 'coordinator']));
  });

  it('refuses a kmoot without --template before it runs, and says to update it', async () => {
    help = { code: 0, stdout: 'kubectl kmoot crew init\n --display-name\n --archetype string\n', stderr: '' };
    const problem = await kmootProblem(exec, async () => undefined);
    expect(problem).toContain('takes --template');
    expect(problem).toContain('kubectl krew upgrade kmoot');
    help = { code: 0, stdout: NEW_HELP, stderr: '' };
    expect(await kmootProblem(exec, async () => undefined)).toBeUndefined();
  });

  it('is named in the message when kmoot refuses it, and the member-count message stays reachable', async () => {
    help = { code: 0, stdout: NEW_HELP, stderr: '' };
    const failed = async (stderr: string): Promise<ScaffoldError> => {
      answer = { code: 1, stdout: '', stderr };
      return scaffoldCrew(exec, { ...request, archetype: 'panel' }).then(() => new ScaffoldError('none', ''), (e: unknown) => e as ScaffoldError);
    };
    expect((await failed('Error: the archetype "Bad" names a CrewArchetype, so it must be a DNS-1123 name')).message).toMatch(/did not accept the CrewArchetype panel.*archetype list.*panel/);
    expect((await failed('Error: --archetype names the CrewArchetype the crew runs on; "kubernetes-reader" is a scaffold template')).message).toMatch(/did not accept the CrewArchetype/);
    expect((await failed('Error: --members sizes the kubernetes-reader starter; add --template=kubernetes-reader')).message).toMatch(/disagree about how many agents/);
  });
});

describe('kubectl kmoot crew init', () => {
  it('is used when kmoot answers its help, and `kubectl kmoot create` otherwise', async () => {
    help = { code: 0, stdout: 'Flags:\n --members int\n', stderr: '' };
    expect(await supportsCrewInit(exec)).toBe(false);
    help = { code: 0, stdout: 'Usage:\n  kubectl kmoot crew init NAME [flags]\n      --display-name string\n', stderr: '' };
    expect(await supportsCrewInit(exec)).toBe(true);
    help = { code: 1, stdout: '', stderr: 'unknown command "crew"' };
    expect(await supportsCrewInit(exec)).toBe(false);
    expect(await supportsCrewInit(async () => Promise.reject(new Error('boom')))).toBe(false);
  });

  it('puts crew init in front of the same flags, and scaffolds with it when supported', async () => {
    const request = { name: 'demo', displayName: 'Demo', parent: '/w', members: 1 };
    help = { code: 0, stdout: 'kubectl kmoot crew init --display-name --template\n', stderr: '' };
    await scaffoldCrew(exec, request);
    expect(ran[0].args.slice(0, 3)).toEqual(['crew', 'init', 'demo']);
    expect(await kmootProblem(exec, async () => undefined)).toBeUndefined();
    help = { code: 0, stdout: 'kubectl kmoot crew init\n', stderr: '' };
    expect(await kmootProblem(exec, async () => undefined)).toContain('takes --display-name');
  });
});

describe('scaffoldCrew', () => {
  it('runs kmoot with the kubeconfig and returns the chart folder and warnings', async () => {
    answer = { code: 0, stdout: 'ok', stderr: "\nwarning: no model in the cluster's model catalog can call tools\n" };
    const out = await scaffoldCrew(exec, { name: 'demo', displayName: 'demo', parent: '/w', members: 1 }, { source: '/k/config', context: 'lab' });
    expect(out).toEqual({ root: '/w/demo', warnings: "warning: no model in the cluster's model catalog can call tools" });
    expect(ran[0]).toMatchObject({ command: 'kubectl-kmoot', options: { env: { KUBECONFIG: '/k/config' }, cwd: '/w' } });
    await scaffoldCrew(exec, { name: 'demo', displayName: 'demo', parent: '/w', members: 1 });
    expect(ran[1].options?.env).toBeUndefined();
  });

  it('says how to get kmoot when it is missing, and passes its errors on', async () => {
    answer = { code: 127, stdout: '', stderr: 'kmoot was not found on PATH' };
    await expect(scaffoldCrew(exec, { name: 'demo', displayName: 'demo', parent: '/w', members: 1 })).rejects.toThrow('needs kmoot 0.19.0 or later on your PATH, and none was found');
    answer = { code: 1, stdout: '', stderr: 'directory "/w/demo" already exists\n' };
    await expect(scaffoldCrew(exec, { name: 'demo', displayName: 'demo', parent: '/w', members: 1 })).rejects.toThrow('A folder named demo already exists in /w. Pick another name or another folder.');
  });

  it('turns kmoot stderr into a plain message and keeps the redacted words for the output channel', async () => {
    const request = { name: 'demo', displayName: 'demo', parent: '/w', members: 1 };
    const failed = async (stderr: string): Promise<ScaffoldError> => {
      answer = { code: 1, stdout: '', stderr };
      return scaffoldCrew(exec, request).then(() => new ScaffoldError('none', ''), (e: unknown) => e as ScaffoldError);
    };
    expect((await failed('Error: --members needs --archetype=kubernetes-reader')).message).toMatch(/disagree about how many agents/);
    expect((await failed('unknown flag: --dir')).message).toMatch(/does not understand/);
    const other = await failed('boom token=hunter2');
    expect(other.message).toBe('kmoot could not create the crew demo.');
    expect(other.detail).toBe('boom token=[redacted]');
    expect(other.message).not.toContain('boom');
  });

  it('uses --dir on a create that has it, and keeps its warnings out of the way, redacted', async () => {
    help = { code: 1, stdout: '', stderr: '' };
    answer = { code: 0, stdout: 'ok', stderr: 'warning: -o is deprecated, token=abc' };
    await scaffoldCrew(exec, { name: 'demo', displayName: 'demo', parent: '/w', members: 1 });
    expect(ran.at(-1)?.args).toContain('-o');
    help = { code: 0, stdout: '--dir string', stderr: '' };
    const out = await scaffoldCrew(exec, { name: 'demo', displayName: 'demo', parent: '/w', members: 1 });
    expect(out.warnings).toBe('warning: -o is deprecated, token=[redacted]');
  });
});
