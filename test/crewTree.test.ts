import * as path from 'node:path';
import * as os from 'node:os';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { KubeClient } from '../src/k8s/request';
import { KubeError } from '../src/k8s/request';
import { crewContext, CrewTreeProvider, type CrewNode } from '../src/views/crewTree';
import { startFakeApi, type FakeApi } from './fakeApiServer';
import { FakeCluster, seedCrew } from './fakeCluster';
import { recorded, resetFake, ThemeIcon, TreeItemCollapsibleState } from './vscodeFake';

const onCluster = (cluster: FakeCluster) => Object.assign(new CrewTreeProvider(() => ({ source: '/k/config', context: 'lab', client: cluster as unknown as KubeClient })), { grouped: true });

let api: FakeApi;
beforeAll(async () => (api = await startFakeApi()));
afterAll(() => api.close());
beforeEach(() => {
  resetFake();
  recorded.settings.set('crewforge.kubeconfig', api.kubeconfig);
});

describe('CrewTreeProvider', () => {
  it('finds a crew again for revealing it, with its namespace as parent and stable ids', async () => {
    const tree = onCluster(seedCrew(new FakeCluster()));
    const found = await tree.nodeFor('team-a', 'lab-ops');
    expect(found).toMatchObject({ kind: 'crew', crew: { name: 'lab-ops' } });
    expect(tree.getTreeItem(found!)).toMatchObject({ id: 'crew:team-a/lab-ops' });
    const parent = tree.getParent(found!);
    expect(parent).toMatchObject({ kind: 'namespace', group: { namespace: 'team-a' } });
    expect(tree.getTreeItem(parent!)).toMatchObject({ id: 'namespace:team-a' });
    expect(tree.getParent(parent!)).toBeUndefined();
    expect(tree.getParent({ kind: 'crew', crew: { name: 'x', namespace: 'gone', ready: true, phase: 'Ready' } })).toBeUndefined();
    expect(await tree.nodeFor('team-z', 'lab-ops')).toBeUndefined();
  });

  it('lists namespaces, then the crews in each, with their readiness', async () => {
    const tree = Object.assign(new CrewTreeProvider(), { grouped: true });
    const roots = await tree.getChildren();
    expect(roots.map((n) => n.kind === 'namespace' && n.group.namespace)).toEqual(['team-a', 'team-b']);
    const ns = tree.getTreeItem(roots[0]);
    expect(ns.label).toBe('team-a');
    expect(ns.collapsibleState).toBe(TreeItemCollapsibleState.Expanded);

    const crews = await tree.getChildren(roots[0]);
    const item = tree.getTreeItem(crews[0]);
    expect(item.label).toBe('lab-ops');
    expect(item.description).toBe('Ready');
    expect(item.contextValue).toBe('crew');
    expect((item.iconPath as ThemeIcon).id).toBe('pass-filled');
    expect(item.command?.command).toBe('crewforge.openCrewDashboard');

    const notReady = tree.getTreeItem((await tree.getChildren(roots[1]))[0]);
    expect((notReady.iconPath as ThemeIcon).id).toBe('circle-large-outline');
    expect(tree.known.map((c) => c.name)).toEqual(['lab-ops', 'quiz']);
    expect(tree.connection?.context).toBe('fake');
  });

  it('shows why when the cluster cannot be read', async () => {
    recorded.settings.set('crewforge.kubeconfig', path.join(os.tmpdir(), 'no-such-kubeconfig'));
    const tree = Object.assign(new CrewTreeProvider(), { grouped: true });
    const [node] = await tree.getChildren();
    expect(node.kind).toBe('message');
    const item = tree.getTreeItem(node);
    expect((item.iconPath as ThemeIcon).id).toBe('warning');
    expect(String(item.tooltip)).toMatch(/no-such-kubeconfig|ENOENT/);
    expect(tree.known).toEqual([]);
  });

  it('expands a crew into its sections, has no children below a leaf, and refresh notifies the view', async () => {
    const tree = onCluster(seedCrew(new FakeCluster()));
    const [ns] = await tree.getChildren();
    const [crewNode] = await tree.getChildren(ns);
    const crewItem = tree.getTreeItem(crewNode);
    expect(crewItem.collapsibleState).toBe(TreeItemCollapsibleState.Collapsed);
    expect(crewItem.description).toBe('Ready');
    expect(crewItem.contextValue).toBe('crew');
    expect(String(crewItem.tooltip)).toBe('lab-ops (Crew): Ready');

    const sections = await tree.getChildren(crewNode);
    expect(sections.map((n) => String(tree.getTreeItem(n).label))).toEqual(['Agents', 'Prompts', 'Skills', 'Models', 'Tools', 'Policies', 'Archetypes', 'Deployment', 'Memory']);
    const agents = await tree.getChildren(sections[0]);
    expect(agents.map((n) => tree.getTreeItem(n).label)).toEqual(['coordinator', 'k8s']);
    expect(await tree.getChildren(agents[0])).toEqual([]);

    let fired = 0;
    tree.onDidChangeTreeData(() => fired++);
    tree.refresh();
    expect(fired).toBe(1);
  });

  it('gives every row one short hover (name, kind, status) with no engineering sentence, and a short screen reader label', async () => {
    const tree = onCluster(seedCrew(new FakeCluster()));
    const rows: { node: CrewNode; item: ReturnType<typeof tree.getTreeItem> }[] = [];
    const walk = async (node?: CrewNode): Promise<void> => {
      for (const child of await tree.getChildren(node)) {
        rows.push({ node: child, item: tree.getTreeItem(child) });
        await walk(child);
      }
    };
    await walk();
    expect(new Set(rows.map((r) => r.node.kind))).toContain('member');
    expect(new Set(rows.map((r) => r.node.kind))).toContain('section');
    for (const { item } of rows) {
      const label = String(item.label);
      expect(String(item.tooltip).length, label).toBeLessThanOrEqual(100);
      expect(String(item.tooltip), label).toContain(label);
      expect(String(item.tooltip), label).not.toMatch(/kubemoot\.ai\/|labeled|label selector|\. [A-Z]/);
      const named = ['Moot', 'Crew'].some((k) => String(item.tooltip).includes(`(${k})`)) ? `${String(item.tooltip).includes('(Moot)') ? 'Moot' : 'Crew'} ${label}` : label;
      expect(item.accessibilityInformation?.label, label).toBe(item.description ? `${named}, ${String(item.description)}` : named);
    }
  });

  it('lists what it cannot read under the crew, and says why a crew cannot be read at all', async () => {
    const cluster = seedCrew(new FakeCluster());
    cluster.failures.set('/apis/kubemoot.ai/v1alpha1/namespaces/team-a/skills', new KubeError('skills is forbidden. Ask your admin.', 403));
    const tree = onCluster(cluster);
    const [ns] = await tree.getChildren();
    const [crewNode] = await tree.getChildren(ns);
    const children = await tree.getChildren(crewNode);
    const last = tree.getTreeItem(children.at(-1)!);
    expect(last.label).toBe('Cannot read Skill: skills is forbidden.');
    expect(last.tooltip).toBe('Skill: skills is forbidden. Ask your admin.');

    const gone: CrewNode = { kind: 'crew', crew: { name: 'gone', namespace: 'team-a', ready: false, phase: 'Unknown' } };
    const [message] = await tree.getChildren(gone);
    expect(message.kind).toBe('message');
    expect(String(tree.getTreeItem(message).tooltip)).toContain('not found');
  });

  it('shows no MootArchetype in the crew tree, and reads nothing on hover', async () => {
    const tree = onCluster(seedCrew(new FakeCluster()));
    const [ns] = await tree.getChildren();
    const [crewNode] = await tree.getChildren(ns);
    expect(String(tree.getTreeItem(crewNode).tooltip)).not.toMatch(/archetype/i);
    expect((tree as unknown as { resolveTreeItem?: unknown }).resolveTreeItem).toBeUndefined();
    const policies = (await tree.getChildren(crewNode)).find((n) => n.kind === 'section' && n.section === 'policies')!;
    const rows = (await tree.getChildren(policies)).map((n) => String(tree.getTreeItem(n).label));
    expect(rows).not.toContain('consent-3');
  });

  it('asks the API server which kinds it serves again after discovery fails', async () => {
    const cluster = seedCrew(new FakeCluster());
    cluster.failures.set('/apis/kubemoot.ai/v1alpha1', new Error('discovery down'));
    const tree = onCluster(cluster);
    const crew = { name: 'lab-ops', namespace: 'team-a', ready: true, phase: 'Ready' };
    await expect(tree.detailsOf(crew)).rejects.toThrow('discovery down');
    cluster.failures.clear();
    expect((await tree.detailsOf(crew)).agents).toHaveLength(2);
  });

  it('gives Flux-managed crews their own menu', () => {
    expect(crewContext({ name: 'x', namespace: 'n', ready: true, phase: 'Ready', labels: { 'helm.toolkit.fluxcd.io/name': 'x' } })).toBe('crew-flux');
    expect(crewContext({ name: 'x', namespace: 'n', ready: true, phase: 'Ready', labels: { 'app.kubernetes.io/managed-by': 'Helm' } })).toBe('crew');
  });

  it('asks only the namespaces in the filter setting', async () => {
    recorded.settings.set('crewforge.namespaces', ['team-a', ' ']);
    const tree = Object.assign(new CrewTreeProvider(), { grouped: true });
    const [node] = await tree.getChildren();
    // the fake API only answers the cluster-wide list, so a per-namespace ask fails visibly
    expect(node.kind).toBe('message');
  });
});

describe('Available models under Models', () => {
  it('lists each model of the catalog servers of a crew with no Models of its own, and nothing for a crew with its own', async () => {
    const { availableModels } = await import('../src/views/crewDetailsTree');
    const { CATALOG_REASON } = await import('../src/crew/related');
    const server = { kind: 'ModelServer', name: 'vllm', reason: CATALOG_REASON, object: { metadata: { name: 'vllm' }, status: { models: [{ name: 'qwen3:8b', size: 'small', capabilities: ['tool-calling'], present: true }, { name: 'big', size: 'large', capabilities: [] }] } } };
    const rows = availableModels([server as never, { kind: 'Model', name: 'own', reason: 'declared for this crew' } as never]);
    expect(rows.map((r) => r.label)).toEqual(['qwen3:8b', 'big']);
    // The server's own readiness decides: this one says nothing, so no model of it is called Available.
    expect(rows[0]).toMatchObject({ status: 'No ready server has it', icon: 'chip' });
    const ready = { ...server, object: { ...server.object, status: { ...server.object.status, ready: true } } };
    const served = availableModels([ready as never]);
    expect(served[0]).toMatchObject({ status: 'Available', icon: 'chip' });
    expect(served[1].status).toBe('Available');
    expect(rows[0].description).toContain('small');
    expect(served[0].tooltip).toContain('ready on vllm');
    const { leafKind } = await import('../src/views/crewDetailsTree');
    expect(leafKind(rows[0])).toBe('model');
    expect(availableModels([{ ...server, reason: 'a Model runs on it' } as never])).toEqual([]);
  });

  it('lists a model once however many servers serve it, and calls it Available only when a ready server has it downloaded', async () => {
    const { availableModels } = await import('../src/views/crewDetailsTree');
    const { CATALOG_REASON } = await import('../src/crew/related');
    const on = (name: string, ready: boolean, present: boolean, model = 'qwen3:32b') => ({ kind: 'ModelServer', name, reason: CATALOG_REASON, object: { metadata: { name }, status: { ready, models: [{ name: model, size: 'large', present }] } } }) as never;
    const twice = availableModels([on('ollama-laptop', true, true, 'qwen3:14b'), on('vllm-cpu', true, true, 'qwen3:14b')]);
    expect(twice.map((r) => r.label)).toEqual(['qwen3:14b']);
    expect(twice[0].status).toBe('Available');
    const unready = availableModels([on('vllm-rig0', false, true), on('vllm-rig1', false, true)]);
    expect(unready.map((r) => [r.label, r.status])).toEqual([['qwen3:32b', 'No ready server has it']]);
    expect(unready[0].tooltip).toContain('none ready');
    expect(availableModels([on('vllm-rig0', false, true), on('vllm-cpu', true, false)])[0].status).toBe('No ready server has it');
    expect(availableModels([on('vllm-rig0', false, true)])[0]).toMatchObject({ available: false, catalogModel: true });
    expect((await import('../src/views/crewDetailsTree')).leafKind(availableModels([on('vllm-rig0', false, true)])[0])).toBe('model');
    expect(availableModels([on('vllm-rig0', false, true), on('ollama-laptop', true, true)])[0].status).toBe('Available');
  });
});

describe('a Moot with no namespace yet', () => {
  it('stands in the tree under its own name as Starting, and a Moot and a crew of one name read differently', async () => {
    const { groupByNamespace } = await import('../src/views/treeModel');
    const groups = groupByNamespace([], [{ name: 'fresh', namespace: '', ready: false, conditions: [], crews: 0 }]);
    expect(groups).toEqual([{ namespace: 'fresh', crews: [], moot: expect.objectContaining({ name: 'fresh' }) }]);
    const { mootState } = await import('../src/k8s/moot');
    expect(mootState(groups[0].moot as never)).toBe('Starting');
  });
});

describe('Tools counted once', () => {
  it('counts the tools the crew uses, so the tree and the page agree, and still shows MCP servers that have none', async () => {
    const { COUNTS, hasRows } = await import('../src/crew/groups');
    const d = { mcpServers: [{ name: 's' }], tools: [{ name: 'a', server: 's' }, { name: 'b' }] } as never;
    expect(COUNTS.tools(d)).toBe(2);
    expect(hasRows('tools', { mcpServers: [{ name: 's' }], tools: [] } as never)).toBe(true);
    expect(hasRows('tools', { mcpServers: [], tools: [] } as never)).toBe(false);
  });
});

describe('the hover of a Crew object row in Crew Sources', () => {
  it('says Crew for the crew, and Scenario only for a scenario', async () => {
    const { sourceKind } = await import('../src/views/sourceTree');
    const entry = {} as never;
    expect(sourceKind({ kind: 'declared', entry, item: { label: 'support-desk', description: 'Crew', tooltip: '', icon: '', line: 0 } } as never)).toBe('Crew');
    expect(sourceKind({ kind: 'declared', entry, item: { label: 's', tooltip: '', icon: '', line: 0, scenario: { kind: 'script-file' } } } as never)).toBe('Scenario');
    expect(sourceKind({ kind: 'declared', entry, item: { label: 'a', tooltip: '', icon: '', line: 0, object: { kind: 'Agent', name: 'a' } } } as never)).toBe('Agent');
  });
});
