import { beforeEach, describe, expect, it } from 'vitest';
import { listMoots } from '../src/k8s/moot';
import { KubeError } from '../src/k8s/request';
import type { KubeClient } from '../src/k8s/request';
import { YamlCommands } from '../src/views/yamlCommands';
import { CrewTreeProvider, type CrewNode } from '../src/views/crewTree';
import { askPickEntries, askPickHeading, groupByNamespace, mootDescription, mootTooltip } from '../src/views/treeModel';
import { FakeCluster, mootFor, obj } from './fakeCluster';
import { recorded, resetFake } from './vscodeFake';

/** A cluster-scoped Moot named for its project, owning `namespace` (the project's name unless given). */
const moot = (name: string, namespace = name) => ({
  ...mootFor(name, namespace),
  status: { namespace, doorAddress: `http://moot-door.${namespace}.svc.cluster.local`, conditions: [{ type: 'Ready', status: 'True' }], crews: [{ name: 'a', lifetime: 'standing' }] },
});

function tree(cluster: FakeCluster, grouped: boolean, namespace?: string) {
  const t = new CrewTreeProvider(() => ({ source: '/k', context: 'lab', client: cluster as unknown as KubeClient, namespace }));
  t.grouped = grouped;
  return t;
}

const kindsOf = (nodes: CrewNode[]) => nodes.map((n) => n.kind);

beforeEach(() => {
  resetFake();
  recorded.settings.set('crewforge.namespaces', ['*']);
});

describe('the Moots view with a Moot', () => {
  const cluster = () => new FakeCluster().add(obj('Crew', 'a', 'team-a'), moot('team-a'), obj('Crew', 'b', 'team-b'), moot('empty'));

  it('lists the Moots by name, a Moot with no crews among them, and a Moot expands to its crews', async () => {
    const t = tree(cluster(), true);
    const roots = await t.getChildren();
    expect(roots.map((n) => t.getTreeItem(n).label)).toEqual(['empty', 'team-a', 'team-b']);
    const [empty, a, b] = roots;
    expect(kindsOf(await t.getChildren(empty))).toEqual([]);
    expect(t.getTreeItem(empty).collapsibleState).toBe(0);
    expect(kindsOf(await t.getChildren(a))).toEqual(['crew']);
    expect(kindsOf(await t.getChildren(b))).toEqual(['crew']);
    expect(t.getTreeItem(a).collapsibleState).toBe(2);
  });

  it('is a tree of Moots, then crews, by default', () => {
    expect(new CrewTreeProvider().grouped).toBe(true);
  });

  it('shows two Moots with their crews, and a crew whose Moot is not there yet as starting', async () => {
    const c = new FakeCluster().add(obj('Crew', 'a', 'team-a'), obj('Crew', 'z', 'team-a'), moot('team-a'), obj('Crew', 'b', 'team-b'));
    const t = tree(c, true);
    const [a, b] = await t.getChildren();
    expect((await t.getChildren(a)).map((n) => (n.kind === 'crew' ? n.crew.name : n.kind))).toEqual(['a', 'z']);
    expect(t.getTreeItem(a).description).toBe('Ready · 1 crew');
    expect(t.getTreeItem(b).description).toBe('Starting · 1 crew');
    expect(t.getTreeItem(b).contextValue).toBe('moot-none');
    expect(t.getTreeItem(b).tooltip).toContain('not there yet');
  });

  it('lists Moots before the crews in the flat list, each by its own name', async () => {
    const t = tree(cluster(), false);
    const roots = await t.getChildren();
    expect(kindsOf(roots)).toEqual(['moot', 'moot', 'crew', 'crew']);
    const item = t.getTreeItem(roots[1]);
    expect(item.label).toBe('team-a');
    expect(item.id).toBe('moot:team-a');
    expect(item.description).toBe('Ready · 1 crew');
  });

  it('names a Moot by its own name, finds its crews by status.namespace, and shows the namespace when it is not the name', async () => {
    const c = new FakeCluster().add(obj('Crew', 'a', 'moot-pilot'), moot('pilot', 'moot-pilot'));
    const t = tree(c, true);
    const [pilot] = await t.getChildren();
    const item = t.getTreeItem(pilot);
    expect(item.label).toBe('pilot');
    expect(item.description).toBe('namespace moot-pilot · Ready · 1 crew');
    expect(item.tooltip).toContain('Namespace: moot-pilot');
    expect(kindsOf(await t.getChildren(pilot))).toEqual(['crew']);
    expect(item.command).toMatchObject({ arguments: [{ kind: 'moot', moot: { name: 'pilot', namespace: 'moot-pilot' } }] });
  });

  it('describes a Moot: ready, its door, who signs in where, and has the live YAML for its menu', async () => {
    const t = tree(cluster(), true);
    const [, a] = await t.getChildren();
    const item = t.getTreeItem(a);
    expect(item.label).toBe('team-a');
    expect(item.description).toBe('Ready · 1 crew');
    expect(item.contextValue).toBe('moot');
    expect(item.id).toBe('namespace:team-a');
    expect(item.command).toMatchObject({ command: 'crewforge.showLiveYaml', arguments: [{ kind: 'moot', moot: { name: 'team-a', namespace: 'team-a' } }] });
    expect(item.tooltip).toContain('Door: http://moot-door.team-a.svc.cluster.local');
    expect(item.tooltip).toContain('Kubernetes tokens');
    const [crewNode] = await t.getChildren(a);
    expect(t.getParent(crewNode)).toMatchObject({ kind: 'namespace', group: { namespace: 'team-a' } });
    expect(tree(cluster(), false).getParent(crewNode)).toBeUndefined();
  });

  it('says which crews belong to a namespace whose Moot is not listed, and shows no Moot for a cluster that serves none', async () => {
    const plain = new FakeCluster().add(obj('Crew', 'a', 'team-a'));
    expect(kindsOf(await tree(plain, false).getChildren())).toEqual(['crew']);
    const refused = new FakeCluster().add(obj('Crew', 'a', 'team-a'), moot('team-a'));
    refused.failures.set('/apis/reports.kubemoot.ai/v1alpha1/moots', new KubeError('forbidden', 403));
    expect(kindsOf(await tree(refused, false).getChildren())).toEqual(['crew']);
  });

  it('reads the Moots of the namespaces the crews were read from', async () => {
    recorded.settings.set('crewforge.namespaces', ['team-a']);
    const c = cluster();
    const roots = await tree(c, false, 'team-a').getChildren();
    expect(kindsOf(roots)).toEqual(['moot', 'crew']);
    expect(c.calls.map((x) => x.path)).toContain('/apis/reports.kubemoot.ai/v1alpha1/moots');
  });

  it('opens a Moot as live YAML through the same commands as a crew', async () => {
    const shown: unknown[] = [];
    const commands = new YamlCommands({} as never, { show: async (t: unknown) => void shown.push(t), targetOf: () => undefined } as never, {} as never);
    await commands.showLive({ kind: 'moot', moot: { name: 'pilot', namespace: 'team-a' } } as never, true);
    expect(shown).toEqual([{ kind: 'object', ref: { kind: 'Moot', name: 'pilot', namespace: '' }, raw: true }]);
    await commands.showLive({ kind: 'namespace', group: { namespace: 'team-a', crews: [], moot: { name: 'pilot', namespace: 'team-a' } } } as never);
    expect(shown[1]).toEqual({ kind: 'object', ref: { kind: 'Moot', name: 'pilot', namespace: '' }, raw: false });
    await commands.showLive({ kind: 'namespace', group: { namespace: 'x', crews: [] } } as never);
    expect(shown).toHaveLength(2);
  });
});

describe('Moot rows', () => {
  const summary = { name: 'moot', namespace: 'moot', ready: false, conditions: [], crews: 2 };

  it('says how a Moot stands, and how many crews it has', () => {
    expect(mootDescription({ ...summary, ready: true })).toBe('Ready · 2 crews');
    expect(mootDescription({ ...summary, doorAddress: 'http://d' })).toBe('Not ready · 2 crews');
    expect(mootDescription({ ...summary, namespace: 'moot-moot' })).toBe('namespace moot-moot · Starting · 2 crews');
  });

  it('names the door and the sign-in in the tooltip', () => {
    expect(mootTooltip(summary)).toContain('Door: not up yet');
    expect(mootTooltip(summary)).toContain('Namespace: moot');
    const text = mootTooltip({ ...summary, issuer: 'https://idp.test', created: '2026-12-01', doorAddress: 'http://d', conditions: [{ type: 'Authentication', status: 'True', reason: 'OIDC' }] });
    expect(text).toContain('People sign in at: https://idp.test');
    expect(text).toContain('Created: 2026-12-01');
    expect(text).toContain('Authentication=True (OIDC)');
  });

  it('groups a Moot with its namespace, and leaves a namespace without one as it was', () => {
    const groups = groupByNamespace([], [{ ...summary, namespace: 'b' }]);
    expect(groups).toEqual([{ namespace: 'b', crews: [], moot: { ...summary, namespace: 'b' } }]);
    expect(groupByNamespace([{ name: 'c', namespace: 'a', ready: true, phase: 'Ready' }])).toEqual([{ namespace: 'a', crews: [{ name: 'c', namespace: 'a', ready: true, phase: 'Ready' }] }]);
  });
});

describe('the Ask picker', () => {
  const crew = (name: string, namespace: string) => ({ name, namespace, ready: true, phase: 'Ready' });
  const mootOf = (namespace: string, extra: Record<string, unknown> = {}) => ({ name: `${namespace}-project`, namespace, ready: true, doorAddress: 'http://d', conditions: [], crews: 1, ...extra });

  it('lists each Moot by its own name, then its crews, and leaves out a namespace with no crew', () => {
    const entries = askPickEntries([crew('b2', 'b'), crew('b1', 'b'), crew('a1', 'a')], [mootOf('b'), mootOf('empty')]);
    expect(entries.map((e) => (e.kind === 'namespace' ? e.label : e.crew.name))).toEqual(['a', 'a1', 'b-project · Moot Ready', 'b1', 'b2']);
  });

  it('says how the Moot stands in the heading', () => {
    expect(askPickHeading({ namespace: 'x', crews: [] })).toBe('x');
    expect(askPickHeading({ namespace: 'x', crews: [], moot: mootOf('x', { ready: false }) })).toBe('x-project · Moot Not ready');
    expect(askPickHeading({ namespace: 'x', crews: [], moot: mootOf('x', { ready: false, doorAddress: undefined }) })).toBe('x-project · Moot Starting');
  });
});

describe('listMoots', () => {
  it('lists the Moots of a cluster in one call', async () => {
    const c = new FakeCluster().add(moot('b'), moot('a'));
    const list = await listMoots(c, []);
    expect(list.map((m) => m.name)).toEqual(['a', 'b']);
    expect(c.calls.map((x) => x.path)).toEqual(['/apis/reports.kubemoot.ai/v1alpha1/moots']);
  });
});
