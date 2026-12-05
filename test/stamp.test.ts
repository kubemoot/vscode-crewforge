import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Deployer, KubeTools } from '../src/deploy/deployer';
import { imagesLeft, manifestImagesLeft, newestFinalTag, stampChartYaml, stampImageTags, stampManifests, stampVersion, stampedChartCopy } from '../src/deploy/stamp';
import type { Manifest } from '../src/source/manifests';
import type { Exec } from '../src/source/render';
import { FakeCluster } from './fakeCluster';

const tags = (...names: string[]): Exec => async () => ({ code: 0, stdout: names.join('\n'), stderr: '' });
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

  it('refuses with a clear message when the repository has no tag, or is no repository', async () => {
    await expect(stampVersion(tags(), '/r', 'oguide')).rejects.toThrow(/oguide cannot be deployed from source: its git repository has no release tag \(vX\.Y\.Z\)/);
    const notRepo: Exec = async () => ({ code: 128, stdout: '', stderr: 'not a git repository' });
    await expect(stampVersion(notRepo, '/r', 'oguide')).rejects.toThrow('no release tag');
    const missing: Exec = () => Promise.reject(new Error('git not found'));
    await expect(stampVersion(missing, '/r', 'oguide')).rejects.toThrow('no release tag');
    expect(await stampVersion(tags('v2.0.1'), '/r', 'oguide')).toBe('2.0.1');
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
    fs.writeFileSync(path.join(root, 'values.yaml'), 'image: ghcr.io/kubemoot/code-sandbox:0.0.0\n');
    fs.writeFileSync(path.join(root, 'templates', 'a.yaml'), 'image: "x/agent:0.0.0"\n');
    const copy = await stampedChartCopy(root, '1.2.3', 'demo');
    dirs.push(path.dirname(copy));
    expect(fs.readFileSync(path.join(copy, 'Chart.yaml'), 'utf8')).toContain('version: 1.2.3');
    expect(fs.readFileSync(path.join(copy, 'Chart.yaml'), 'utf8')).toContain('appVersion: "1.2.3"');
    expect(fs.readFileSync(path.join(copy, 'values.yaml'), 'utf8')).toContain('code-sandbox:1.2.3');
    expect(fs.readFileSync(path.join(copy, 'templates', 'a.yaml'), 'utf8')).toContain('x/agent:1.2.3');
    expect(fs.existsSync(path.join(copy, '.git'))).toBe(false);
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

  it('refuses a repository with no tag before it applies anything', async () => {
    ran.length = 0;
    await expect(deployer('').deploy(request)).rejects.toThrow('no release tag');
    expect(ran.filter((r) => r.command === 'kubectl')).toEqual([]);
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
