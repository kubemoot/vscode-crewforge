import { beforeEach, describe, expect, it } from 'vitest';
import type { KubeClient } from '../src/k8s/request';
import { ANNOTATIONS } from '../src/source/deployments';
import { discoverKinds, liveObjects, objectPath } from '../src/source/live';
import { objectKey } from '../src/source/manifests';
import type { Exec } from '../src/source/render';
import { SourceService, type SourceDeps } from '../src/source/service';
import type { SourceEntry } from '../src/source/service';
import { SourceTreeProvider, type SourceNode } from '../src/views/sourceTree';
import { FakeCluster, obj } from './fakeCluster';
import { recorded, resetFake } from './vscodeFake';

const CHART = '/w/charts/demo-crew';
const RENDERED = [
  'apiVersion: kubemoot.ai/v1alpha1',
  'kind: Crew',
  'metadata:',
  '  name: demo',
  'spec:',
  '  description: new',
  '---',
  'apiVersion: kubemoot.ai/v1alpha1',
  'kind: PromptModule',
  'metadata:',
  '  name: demo-rules',
  'spec:',
  '  content: rules',
].join('\n');

const noGit: Exec = async (cmd) => (cmd === 'git' ? { code: 128, stdout: '', stderr: 'not a repo' } : { code: 0, stdout: RENDERED, stderr: '' });

function deps(exec: Exec = noGit, files = { charts: [`${CHART}/Chart.yaml`], yamls: [`${CHART}/templates/crew.yaml`] }): SourceDeps {
  return {
    exec,
    readText: async () => 'apiVersion: kubemoot.ai/v1alpha1\nkind: Crew\n',
    readYamlFiles: async () => [],
    addedRoots: () => [CHART],
    listFiles: async () => files,
  };
}

describe('live objects', () => {
  it('discovers kinds without subresources and builds paths', async () => {
    const kinds = await discoverKinds(new FakeCluster());
    expect(kinds.get('Agent')).toEqual({ kind: 'Agent', plural: 'agents', namespaced: true });
    expect([...kinds.keys()].some((k) => k.includes('/'))).toBe(false);
    expect(objectPath(kinds.get('Crew')!, 'ns', 'a b')).toBe('/apis/kubemoot.ai/v1alpha1/namespaces/ns/crews/a%20b');
    expect(() => objectPath(kinds.get('Crew')!, 'Bad NS')).toThrow('not a valid Kubernetes name');
  });

  it('keeps the rendered objects and the crew-labelled ones, and lists only rendered kinds', async () => {
    const cluster = new FakeCluster().add(
      obj('Crew', 'demo', 'ns'),
      obj('PromptModule', 'demo-rules', 'ns'),
      obj('PromptModule', 'old-rules', 'ns', {}, { 'kubemoot.ai/crew': 'demo' }),
      obj('PromptModule', 'someone-else', 'ns'),
      { ...obj('PromptModule', 'generated', 'ns', {}, { 'kubemoot.ai/crew': 'demo' }), metadata: { name: 'generated', namespace: 'ns', labels: { 'kubemoot.ai/crew': 'demo' }, ownerReferences: [{ kind: 'Crew' }] } },
      obj('Agent', 'unrendered-kind', 'ns', {}, { 'kubemoot.ai/crew': 'demo' }),
    );
    const kinds = await discoverKinds(cluster);
    const rendered = [obj('Crew', 'demo', 'ns'), obj('PromptModule', 'demo-rules', 'ns'), obj('Unknown', 'x', 'ns')];
    const live = await liveObjects(cluster, kinds, 'ns', rendered, 'demo');
    expect(live.map(objectKey).sort()).toEqual(['Crew/demo', 'PromptModule/demo-rules', 'PromptModule/old-rules']);
    expect(live[0].apiVersion).toBe('kubemoot.ai/v1alpha1');
    expect(cluster.calls.map((c) => c.path).filter((p) => p.includes('/namespaces/'))).toHaveLength(2);
  });
});

describe('SourceService', () => {
  it('loads sources with their crew name, or the reason there is none', async () => {
    const [ok] = await new SourceService(deps()).load();
    expect(ok).toMatchObject({ crewName: 'demo', identity: { id: 'local:demo-crew' } });
    const noCrew: Exec = async (cmd) => ({ code: 0, stdout: cmd === 'helm' ? 'apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: c\n' : '', stderr: '' });
    expect((await new SourceService(deps(noCrew)).load())[0].error).toBe('renders no Crew');
    const broken: Exec = async (cmd) => ({ code: cmd === 'helm' ? 1 : 128, stdout: '', stderr: 'boom' });
    expect((await new SourceService(deps(broken)).load())[0].error).toContain('boom');
  });

  it('compares a deployment with the source, discovering kinds once per client', async () => {
    const service = new SourceService(deps());
    const [entry] = await service.load();
    const cluster = new FakeCluster().add(obj('Crew', 'demo', 'ns', { description: 'old' }));
    const [deployment] = service.deployments(entry, [{ name: 'demo', namespace: 'ns', ready: true, phase: 'Ready' }]);
    const drift = await service.drift(entry, deployment, cluster);
    expect(drift.map((d) => `${d.kind}:${d.state}`)).toEqual(['Crew:changed', 'PromptModule:missing']);
    await service.drift(entry, deployment, cluster);
    expect(cluster.calls.filter((c) => c.path === '/apis/kubemoot.ai/v1alpha1')).toHaveLength(1);
    expect(service.deployments({ ...entry, crewName: undefined }, [])).toEqual([]);
  });

  it('compares like with like: a source image at git\'s 0.0.0 is not a difference from the stamped image the deploy sent', async () => {
    const text = (image: string) => `apiVersion: kubemoot.ai/v1alpha1\nkind: MCPServer\nmetadata:\n  name: demo-sandbox\nspec:\n  image: ${image}\n---\napiVersion: kubemoot.ai/v1alpha1\nkind: Crew\nmetadata:\n  name: demo\nspec:\n  description: new\n`;
    const tagged: Exec = async (cmd, args, o) => (cmd === 'git' ? (args[0] === 'rev-parse' && args[1] === '--show-toplevel' ? { code: 0, stdout: `${o?.cwd}\n`, stderr: '' } : args[0] === 'tag' ? { code: 0, stdout: 'v1.4.0\n', stderr: '' } : { code: 128, stdout: '', stderr: '' }) : { code: 0, stdout: text('ghcr.io/kubemoot/code-sandbox:0.0.0'), stderr: '' });
    const service = new SourceService(deps(tagged));
    const [entry] = await service.load();
    const cluster = new FakeCluster().add(obj('MCPServer', 'demo-sandbox', 'ns', { image: 'ghcr.io/kubemoot/code-sandbox:1.4.0' }), obj('Crew', 'demo', 'ns', { description: 'new' }));
    const [deployment] = service.deployments(entry, [{ name: 'demo', namespace: 'ns', ready: true, phase: 'Ready' }]);
    expect((await service.drift(entry, deployment, cluster)).map((d) => `${d.kind}:${d.state}`)).toEqual(['Crew:in-sync', 'MCPServer:in-sync']);
  });

  it('forgets a failed discovery so the next comparison retries', async () => {
    const service = new SourceService(deps());
    const [entry] = await service.load();
    const cluster = new FakeCluster();
    cluster.failures.set('/apis/kubemoot.ai/v1alpha1', new Error('forbidden'));
    const deployment = service.deployments(entry, [{ name: 'demo', namespace: 'ns', ready: true, phase: 'Ready' }])[0];
    await expect(service.drift(entry, deployment, cluster)).rejects.toThrow('forbidden');
    cluster.failures.clear();
    await expect(service.drift(entry, deployment, cluster)).resolves.toHaveLength(2);
  });
});

describe('SourceTreeProvider', () => {
  let cluster: FakeCluster;

  beforeEach(() => {
    resetFake();
    cluster = new FakeCluster();
  });

  /** A source's children below what it declares: its deployments, or why there are none. */
  const live = async (tree: SourceTreeProvider, source: SourceNode) => (await tree.getChildren(source)).filter((n) => n.kind !== 'declared' && n.kind !== 'declSection');

  /** A provider whose connection is the fake cluster instead of a kubeconfig. */
  function provider(d: SourceDeps = deps()): SourceTreeProvider {
    return new SourceTreeProvider(new SourceService(d), () => ({ source: 'fake', context: 'lab', client: cluster as unknown as KubeClient }));
  }

  it('gives every row one short hover with its kind and no engineering sentence, and a screen reader label', async () => {
    cluster.add(
      { ...obj('Crew', 'demo', 'team-a', { description: 'new' }), metadata: { name: 'demo', namespace: 'team-a', annotations: { [ANNOTATIONS.source]: 'local:demo-crew' } } },
      obj('PromptModule', 'demo-rules', 'team-a', { content: 'rules' }),
    );
    const tree = provider();
    const rows: { item: ReturnType<typeof tree.getTreeItem> }[] = [];
    const walk = async (node?: SourceNode): Promise<void> => {
      for (const child of await tree.getChildren(node)) {
        rows.push({ item: tree.getTreeItem(child) });
        await walk(child);
      }
    };
    await walk();
    expect(rows.length).toBeGreaterThan(3);
    for (const { item } of rows) {
      const label = String(item.label);
      if (item.accessibilityInformation === undefined) continue;
      expect(String(item.tooltip).length, label).toBeLessThanOrEqual(100);
      expect(String(item.tooltip), label).not.toMatch(/kubemoot\.ai\/|labeled|label selector/);
      expect(item.accessibilityInformation.label, label).toContain(label);
    }
  });

  it('lists sources, their deployments with drift, and each resource', async () => {
    cluster.add(
      { ...obj('Crew', 'demo', 'team-a', { description: 'new' }), metadata: { name: 'demo', namespace: 'team-a', annotations: { [ANNOTATIONS.source]: 'local:demo-crew', [ANNOTATIONS.owner]: 'me', [ANNOTATIONS.revision]: 'abc' } } },
      obj('PromptModule', 'demo-rules', 'team-a', { content: 'rules' }),
      obj('Crew', 'demo', 'team-b', { description: 'old' }),
    );
    const tree = provider();
    const [source] = await tree.getChildren();
    expect(tree.getTreeItem(source)).toMatchObject({ label: 'demo', contextValue: 'source-helm' });
    expect(tree.known).toHaveLength(1);
    const deployments = await live(tree, source);
    const items = deployments.map((d) => tree.getTreeItem(d));
    expect(items.map((i) => [i.label, i.description])).toEqual([
      ['team-a', 'In sync'],
      ['team-b', '1 changed, 1 missing'],
    ]);
    // A row is a name and a short status: no owner, channel or chart on it, and a one-line tooltip.
    expect(items.map((i) => String(i.tooltip))).toEqual(['team-a (Deployment): In sync', 'team-b (Deployment): 1 changed, 1 missing']);
    const children = await tree.getChildren(deployments[1]);
    expect(children.at(-1)?.kind).toBe('fitness');
    const resources = children.slice(0, -1);
    const resourceItems = resources.map((r) => tree.getTreeItem(r));
    expect(resourceItems.map((i) => [i.label, i.description])).toEqual([
      ['Crew/demo', 'changed in source'],
      ['PromptModule/demo-rules', 'in source, not deployed'],
    ]);
    expect(String(resourceItems[0].tooltip).length).toBeLessThanOrEqual(100);
    expect(resourceItems[0].command).toMatchObject({ command: 'crewforge.showDrift' });
    expect(await tree.getChildren(resources[0])).toEqual([]);
  });

  it('gives the "Not deployed" line of two undeployed sources two different ids, so neither loses its children', async () => {
    const tree = provider();
    const [source] = await tree.getChildren();
    const second: SourceNode = { kind: 'source', entry: { ...(source as { entry: SourceEntry }).entry, source: { ...(source as { entry: SourceEntry }).entry.source, root: '/other/crew' } } };
    const [one] = await live(tree, source);
    const [two] = await live(tree, second);
    expect(tree.getTreeItem(one).label).toBe('Not deployed in lab');
    expect(tree.getTreeItem(one).id).not.toBe(tree.getTreeItem(two).id);
  });

  it('says when a source is not deployed, cannot render, or the cluster cannot be read', async () => {
    const tree = provider();
    const [source] = await tree.getChildren();
    const [none] = await live(tree, source);
    expect(tree.getTreeItem(none).label).toBe('Not deployed in lab');
    const broken = (await provider(deps(async (cmd) => ({ code: cmd === 'helm' ? 1 : 128, stdout: '', stderr: 'bad chart' }))).getChildren())[0];
    const [why] = await tree.getChildren(broken);
    expect(tree.getTreeItem(why).label).toContain('bad chart');
    cluster.failures.set('/apis/kubemoot.ai/v1alpha1/crews', new Error('Forbidden: crews\nmore detail'));
    const [denied] = await live(tree, source);
    expect(tree.getTreeItem(denied)).toMatchObject({ label: 'Forbidden: crews', tooltip: 'Forbidden: crews\nmore detail' });
  });

  it('shows a deployment it cannot compare, and an empty or failing workspace', async () => {
    cluster.add(obj('Crew', 'demo', 'team-a'));
    cluster.failures.set('/apis/kubemoot.ai/v1alpha1', new Error('no discovery'));
    const tree = provider();
    const [source] = await tree.getChildren();
    const [deployment] = await live(tree, source);
    expect(tree.getTreeItem(deployment).description).toContain('cannot compare');
    const [reason, fitness] = await tree.getChildren(deployment);
    expect(tree.getTreeItem(reason).label).toBe('no discovery');
    expect(fitness.kind).toBe('fitness');
    const empty = provider(deps(noGit, { charts: [], yamls: [] }));
    expect(await empty.getChildren()).toEqual([]);
    const failing = provider({ ...deps(), listFiles: () => Promise.reject(new Error('no workspace')) });
    expect((await failing.getChildren()).map((n) => failing.getTreeItem(n).label)).toEqual(['no workspace']);
  });

  it('fires a change on refresh', () => {
    const tree = provider();
    let fired = 0;
    tree.onDidChangeTreeData(() => fired++);
    tree.refresh();
    expect(fired).toBe(1);
  });

  it('connects with the settings by default', async () => {
    recorded.settings.set('crewforge.kubeconfig', '/no/such/kubeconfig');
    const tree = new SourceTreeProvider(new SourceService(deps()));
    expect(tree.hasLoaded).toBe(false);
    const [source] = await tree.getChildren();
    expect(tree.hasLoaded).toBe(true);
    const [message] = await live(tree, source);
    expect(message.kind).toBe('message');
  });
});
