import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { execProgram } from '../src/source/nodeDeps';
import { Deployer, KubeTools } from '../src/deploy/deployer';
import { holdsPlaceholder, imagesLeft, manifestImagesLeft, newestFinalTag, stampChartYaml, stampImageTags, stampManifests, stampVersion, stampedChartCopy } from '../src/deploy/stamp';
import type { Manifest } from '../src/source/manifests';
import type { Exec } from '../src/source/render';
import { FakeCluster } from './fakeCluster';

const tags = (...names: string[]): Exec => async (_c, args, o) => ({ code: 0, stdout: args[0] === 'rev-parse' ? `${o?.cwd}\n` : names.join('\n'), stderr: '' });
const dirs: string[] = [];
const temp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'crewforge-stamptest-'));
  dirs.push(d);
  return d;
};
afterEach(() => dirs.splice(0).forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

describe('the version a source deploy stamps', () => {
  it('is the newest final tag, compared as numbers, and ignores candidates and other tags', async () => {
    expect(await newestFinalTag(tags('v0.9.0', 'v0.10.0', 'v0.2.5', 'v1.0.0-rc.3', 'vx', 'v1.2'), '/r')).toBe('0.10.0');
    expect(await newestFinalTag(tags('v1.0.0-rc.1', 'build-2'), '/r')).toBeUndefined();
  });

  it('is none when the repository has no tag, or is no repository', async () => {
    const noTags: Exec = async (_c, args, o) => (args[0] === 'rev-parse' ? { code: 0, stdout: `${o?.cwd}\n`, stderr: '' } : { code: 1, stdout: '', stderr: 'bad rev' });
    expect(await newestFinalTag(noTags, '/r', 'nope')).toBeUndefined();
    const noTop: Exec = () => Promise.reject(new Error('git not found'));
    expect(await newestFinalTag(noTop, '/r')).toBeUndefined();
    expect(await stampVersion(tags(), '/r')).toBeUndefined();
    const notRepo: Exec = async () => ({ code: 128, stdout: '', stderr: 'not a git repository' });
    expect(await stampVersion(notRepo, '/r')).toBeUndefined();
    const missing: Exec = () => Promise.reject(new Error('git not found'));
    expect(await stampVersion(missing, '/r')).toBeUndefined();
    expect(await stampVersion(tags('v2.0.1'), '/r')).toBe('2.0.1');
  });
});

describe('stamping images and charts', () => {
  it('writes the version over every image tag of the placeholder, and leaves other tags alone', () => {
    const text = 'image: ghcr.io/kubemoot/code-sandbox:0.0.0\nother: "docker.io/x/y:1.4.0"\nquoted: \'a/b:0.0.0\'\nlist:\n  - c:0.0.0 extra\n';
    expect(imagesLeft(text)).toEqual(['code-sandbox:0.0.0', 'b:0.0.0', 'c:0.0.0']);
    const out = stampImageTags(text, '1.2.3');
    expect(out).toContain('ghcr.io/kubemoot/code-sandbox:1.2.3');
    expect(out).toContain('docker.io/x/y:1.4.0');
    expect(out).toContain("'a/b:1.2.3'");
    expect(imagesLeft(out)).toEqual([]);
  });

  it('sets the chart version and appVersion, adding appVersion when there is none, and leaves indented versions', () => {
    expect(stampChartYaml('name: x\nversion: 0.0.0\nappVersion: 0.0.0\n', '1.2.3')).toBe('name: x\nversion: 1.2.3\nappVersion: "1.2.3"\n');
    // A chart that already carries a real version is left as it is, appVersion included.
    const real = 'name: x\nversion: 1.4.0\nappVersion: "1.4.0"\n';
    expect(stampChartYaml(real, '9.9.9')).toBe(real);
    expect(stampChartYaml('name: x\nversion: 1.4.0\n', '9.9.9')).toBe('name: x\nversion: 1.4.0\n');
    expect(stampChartYaml('name: x\nversion: 0.0.0\nappVersion: "1.0.0"\n', '9.9.9')).toBe('name: x\nversion: 9.9.9\nappVersion: "1.0.0"\n');
    expect(stampChartYaml("name: x\nversion: '0.0.0'\nappVersion: '0.0.0'\n", '9.9.9')).toBe('name: x\nversion: 9.9.9\nappVersion: "9.9.9"\n');
    expect(stampChartYaml('name: x\nversion: 0.0.0\ndependencies:\n  - name: d\n    version: 0.0.0\n', '1.2.3')).toBe('name: x\nversion: 1.2.3\nappVersion: "1.2.3"\ndependencies:\n  - name: d\n    version: 0.0.0\n');
  });

  it('stamps the images inside the objects of a bundle, and finds one left', () => {
    const manifests = [{ apiVersion: 'v1', kind: 'MCPServer', metadata: { name: 'x' }, spec: { image: 'ghcr.io/kubemoot/code-sandbox:0.0.0', args: ['--n', 'y:0.0.0'], replicas: 2 } }] as unknown as Manifest[];
    expect(manifestImagesLeft(manifests)).toEqual(['code-sandbox:0.0.0', 'y:0.0.0']);
    const stamped = stampManifests(manifests, '1.2.3');
    expect(JSON.stringify(stamped)).toContain('code-sandbox:1.2.3');
    expect(manifestImagesLeft(stamped)).toEqual([]);
    expect(JSON.stringify(manifests)).toContain('code-sandbox:0.0.0');
  });

  it('copies a chart with its version and images stamped, never changing the source', async () => {
    const root = path.join(temp(), 'demo');
    fs.mkdirSync(path.join(root, 'templates'), { recursive: true });
    fs.mkdirSync(path.join(root, '.git'));
    fs.writeFileSync(path.join(root, '.git', 'config'), 'x');
    fs.writeFileSync(path.join(root, 'Chart.yaml'), 'apiVersion: v2\nname: demo\nversion: 0.0.0\nappVersion: 0.0.0\n');
    fs.writeFileSync(path.join(root, 'README.md'), 'not yaml: a/b:0.0.0\n');
    fs.writeFileSync(path.join(root, 'values.yaml'), 'image: ghcr.io/kubemoot/code-sandbox:0.0.0\n');
    fs.writeFileSync(path.join(root, 'templates', 'a.yaml'), 'image: "x/agent:0.0.0"\n');
    const copy = await stampedChartCopy(root, '1.2.3', 'demo');
    dirs.push(path.dirname(copy));
    expect(fs.readFileSync(path.join(copy, 'Chart.yaml'), 'utf8')).toContain('version: 1.2.3');
    expect(fs.readFileSync(path.join(copy, 'Chart.yaml'), 'utf8')).toContain('appVersion: "1.2.3"');
    expect(fs.readFileSync(path.join(copy, 'values.yaml'), 'utf8')).toContain('code-sandbox:1.2.3');
    expect(fs.readFileSync(path.join(copy, 'templates', 'a.yaml'), 'utf8')).toContain('x/agent:1.2.3');
    expect(fs.existsSync(path.join(copy, '.git'))).toBe(false);
    expect(fs.readFileSync(path.join(copy, 'README.md'), 'utf8')).toContain('a/b:0.0.0');
    expect(fs.readFileSync(path.join(root, 'values.yaml'), 'utf8')).toContain(':0.0.0');
  });
});

describe('a deploy from source', () => {
  const ran: { command: string; args: string[]; input?: string }[] = [];
  const exec = (tagged: string): Exec => async (command, args, options) => {
    ran.push({ command, args, input: options?.input });
    if (command === 'git') return { code: 0, stdout: tagged, stderr: '' };
    return { code: 0, stdout: 'ok', stderr: '' };
  };
  const bundleText = 'apiVersion: kubemoot.ai/v1alpha1\nkind: Crew\nmetadata:\n  name: demo\nspec:\n  image: ghcr.io/kubemoot/code-sandbox:0.0.0\n';
  const deployer = (tagged: string) => {
    const e = exec(tagged);
    return new Deployer(new KubeTools(e, '/k', 'lab'), new FakeCluster(), { exec: e, readYamlFiles: async () => [{ file: 'a.yaml', text: bundleText }] });
  };
  const request = { entry: { source: { kind: 'bundle' as const, root: '/w/demo', label: 'demo' }, identity: { id: 'local:demo' }, crewName: 'demo' }, identity: { id: 'local:demo' }, namespace: 'team-a', channel: 'bundle' as const };

  it('sends the images stamped with the newest final tag of the repository', async () => {
    ran.length = 0;
    await deployer('v0.4.0\nv0.5.2\n').deploy(request);
    const applied = ran.find((r) => r.command === 'kubectl')!;
    expect(applied.input).toContain('code-sandbox:0.5.2');
    expect(applied.input).not.toContain('0.0.0');
  });

  it('deploys as it is, and says once that no tag was found, when the repository has none', async () => {
    ran.length = 0;
    const said: string[] = [];
    await deployer('').deploy(request, (text) => said.push(text));
    expect(said).toEqual(["no release tag found, deployed the chart's own version"]);
    expect(ran.find((r) => r.command === 'kubectl')?.input).toContain('code-sandbox:0.0.0');
  });

  it('deploys as it is with no one listening, stamps the version asked for, and says nothing then', async () => {
    ran.length = 0;
    await deployer('').deploy(request);
    expect(ran.find((r) => r.command === 'kubectl')?.input).toContain('code-sandbox:0.0.0');
    ran.length = 0;
    const said: string[] = [];
    await deployer('').deploy({ ...request, version: '2.3.4' }, (t) => said.push(t));
    expect(ran.find((r) => r.command === 'kubectl')?.input).toContain('code-sandbox:2.3.4');
    expect(said).toEqual([]);
  });

  it('says nothing about tags when the objects hold no placeholder, and does not even ask git', async () => {
    const e = exec('');
    const clean = 'apiVersion: kubemoot.ai/v1alpha1\nkind: Crew\nmetadata:\n  name: demo\nspec:\n  image: ghcr.io/kubemoot/x:1.0.0\n';
    const d = new Deployer(new KubeTools(e, '/k', 'lab'), new FakeCluster(), { exec: e, readYamlFiles: async () => [{ file: 'a.yaml', text: clean }] });
    ran.length = 0;
    const said: string[] = [];
    await d.deploy(request, (text) => said.push(text));
    expect(said).toEqual([]);
    expect(ran.filter((r) => r.command === 'git')).toEqual([]);
  });

  it('refuses when a placeholder is left in the rendered objects', async () => {
    const e = exec('v1.0.0');
    const text = 'apiVersion: kubemoot.ai/v1alpha1\nkind: Crew\nmetadata:\n  name: demo\nspec:\n  image: ghcr.io/kubemoot/x:0.0.0\n';
    const d = new Deployer(new KubeTools(e, '/k', 'lab'), new FakeCluster(), { exec: e, readYamlFiles: async () => [{ file: 'a.yaml', text }] });
    ran.length = 0;
    await d.deploy(request);
    expect(ran.find((r) => r.command === 'kubectl')?.input).not.toContain('0.0.0');
    const odd = 'apiVersion: kubemoot.ai/v1alpha1\nkind: Crew\nmetadata:\n  name: demo\nspec:\n  image: Registry.IO/Odd:0.0.0\n';
    const stuck = new Deployer(new KubeTools(e, '/k', 'lab'), new FakeCluster(), { exec: e, readYamlFiles: async () => [{ file: 'a.yaml', text: odd }] });
    ran.length = 0;
    await expect(stuck.deploy(request)).rejects.toThrow('still has Odd:0.0.0 after stamping');
    expect(ran.filter((r) => r.command === 'kubectl')).toEqual([]);
  });

  it('refuses a chart that keeps a placeholder after stamping, and leaves no copy behind', async () => {
    const root = path.join(temp(), 'demo');
    fs.mkdirSync(root);
    fs.writeFileSync(path.join(root, 'Chart.yaml'), 'name: demo\nversion: 0.0.0\n');
    fs.writeFileSync(path.join(root, 'values.yaml'), 'image: Registry.IO/Odd:0.0.0\n');
    const before = fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith('crewforge-stamp-')).length;
    await expect(stampedChartCopy(root, '1.2.3', 'demo')).rejects.toThrow('still has Odd:0.0.0');
    expect(fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith('crewforge-stamp-')).length).toBe(before);
  });
});

describe('a chart deploy with no commit and no tag', () => {
  const chartRoot = (values: string, version = '0.1.0') => {
    const root = path.join(temp(), 'hello');
    fs.mkdirSync(path.join(root, 'templates'), { recursive: true });
    fs.writeFileSync(path.join(root, 'Chart.yaml'), `name: hello\nversion: ${version}\n`);
    fs.writeFileSync(path.join(root, 'values.yaml'), values);
    return root;
  };
  const run = async (root: string) => {
    const calls: string[][] = [];
    const exec: Exec = async (command, args) => {
      calls.push([command, ...args]);
      return { code: command === 'git' ? 128 : 0, stdout: '', stderr: command === 'git' ? 'not a git repository' : '' };
    };
    const cluster = new FakeCluster();
    const said: string[] = [];
    const entry = { source: { kind: 'helm' as const, root, label: 'hello' }, crewName: 'hello' } as never;
    await new Deployer(new KubeTools(exec, '/k', 'lab'), cluster, { exec } as never).deploy({ entry, identity: { id: 'local:hello' }, namespace: 'team-a', channel: 'helm' }, (t) => said.push(t));
    return { calls, said };
  };

  it('deploys a scaffolded chart as it is: no placeholder, so no tag is looked for and nothing is said', async () => {
    const root = chartRoot('image: ghcr.io/kubemoot/agent:1.2.3\n');
    const { calls, said } = await run(root);
    expect(calls.map((c) => c[0])).toEqual(['helm']);
    expect(calls[0]).toContain(root);
    expect(said).toEqual([]);
  });

  it('deploys a chart that holds the placeholder as it is when there is no tag, and says so once', async () => {
    const root = chartRoot('image: ghcr.io/kubemoot/agent:0.0.0\n');
    const { calls, said } = await run(root);
    expect(calls.at(-1)).toContain(root);
    expect(said).toEqual(["no release tag found, deployed the chart's own version"]);
  });

  it('knows a placeholder in the chart version too', async () => {
    expect(await holdsPlaceholder(chartRoot('a: b\n', '0.0.0'))).toBe(true);
    expect(await holdsPlaceholder(chartRoot('a: b\n'))).toBe(false);
  });
});

describe('which repository the tags come from', () => {
  const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  const repo = (dir: string) => {
    fs.mkdirSync(dir, { recursive: true });
    git(dir, 'init', '-q', '-b', 'main');
    git(dir, 'config', 'user.email', 'd@example.com');
    git(dir, 'config', 'user.name', 'D');
    return (message: string, newTag?: string) => {
      fs.writeFileSync(path.join(dir, `${message}.txt`), message);
      git(dir, 'add', '.');
      git(dir, 'commit', '-q', '-m', message);
      if (newTag) git(dir, 'tag', newTag);
      return git(dir, 'rev-parse', 'HEAD');
    };
  };

  it('takes the tags of the crew\'s own repository, from its folder or a subfolder', async () => {
    const own = path.join(temp(), 'crews');
    const commit = repo(own);
    commit('first', 'v0.3.0');
    fs.mkdirSync(path.join(own, 'oguide'));
    expect(await newestFinalTag(execProgram, own)).toBe('0.3.0');
    expect(await newestFinalTag(execProgram, path.join(own, 'oguide'))).toBe('0.3.0');
  });

  it('refuses a crew inside an umbrella repository, whose tags are the umbrella\'s', async () => {
    const umbrella = temp();
    const commit = repo(umbrella);
    fs.writeFileSync(path.join(umbrella, '.gitmodules'), '[submodule "crews"]\n');
    commit('umbrella', 'v9.0.0');
    fs.mkdirSync(path.join(umbrella, 'my-crew'));
    expect(await newestFinalTag(execProgram, path.join(umbrella, 'my-crew'))).toBeUndefined();
    expect(await stampVersion(execProgram, path.join(umbrella, 'my-crew'))).toBeUndefined();
  });

  it('takes the newest final tag reachable from the revision deployed, not a later one', async () => {
    const own = temp();
    const commit = repo(own);
    const first = commit('one', 'v0.1.0');
    commit('two', 'v0.2.0');
    expect(await newestFinalTag(execProgram, own, first)).toBe('0.1.0');
    expect(await newestFinalTag(execProgram, own)).toBe('0.2.0');
    expect(await stampVersion(execProgram, own, first)).toBe('0.1.0');
  });
});

describe('a helm deploy that fails', () => {
  it('still removes the stamped copy it made', async () => {
    const root = path.join(temp(), 'hello');
    fs.mkdirSync(root);
    fs.writeFileSync(path.join(root, 'Chart.yaml'), 'name: hello\nversion: 0.0.0\n');
    const before = fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith('crewforge-stamp-')).length;
    const exec: Exec = async (command) => (command === 'git' ? { code: 0, stdout: 'v1.0.0\n', stderr: '' } : { code: 1, stdout: '', stderr: 'boom' });
    const entry = { source: { kind: 'helm' as const, root, label: 'hello' }, crewName: 'hello' } as never;
    await expect(new Deployer(new KubeTools(exec, '/k', 'lab'), new FakeCluster(), { exec } as never).deploy({ entry, identity: { id: 'x' }, namespace: 'n', channel: 'helm' })).rejects.toThrow();
    expect(fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith('crewforge-stamp-')).length).toBe(before);
  });
});

describe('listNames', () => {
  it('lists the names of a kind the cluster serves, and nothing for one it does not', async () => {
    const { listNames } = await import('../src/source/live');
    const client = { request: async () => JSON.stringify({ items: [{ metadata: { name: 'a' } }, { metadata: { name: 'a' } }, { metadata: {} }, { metadata: { name: 'b' } }] }), stream: async () => undefined };
    const kinds = new Map([['ModelServer', { kind: 'ModelServer', plural: 'modelservers', namespaced: true }]]);
    expect(await listNames(client as never, kinds, 'ModelServer')).toEqual(['a', 'b']);
    expect(await listNames(client as never, kinds, 'Nope')).toEqual([]);
  });
});
