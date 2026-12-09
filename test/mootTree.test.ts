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
    const [none] = await t.getChildren(empty);
    expect(none).toMatchObject({ kind: 'message', text: 'No crews yet' });
    expect(t.getTreeItem(none).id).toBe('no-crews:' + (empty as { group: { namespace: string } }).group.namespace);
    expect(t.getTreeItem(empty).collapsibleState).toBe(2);
    expect((t.getTreeItem(empty).iconPath as { id: string }).id).toBe('broadcast');
    expect(kindsOf(await t.getChildren(a))).toEqual(['crew', 'message']);
    expect(kindsOf(await t.getChildren(b))).toEqual(['crew', 'message']);
    expect(t.getTreeItem(a).collapsibleState).toBe(2);
  });

  it('is a tree of Moots, then crews, by default', () => {
    expect(new CrewTreeProvider().grouped).toBe(true);
  });

  it('shows two Moots with their crews, and a crew whose Moot is not there yet as starting', async () => {
    const c = new FakeCluster().add(obj('Crew', 'a', 'team-a'), obj('Crew', 'z', 'team-a'), moot('team-a'), obj('Crew', 'b', 'team-b'));
    const t = tree(c, true);
    const [a, b] = await t.getChildren();
    expect((await t.getChildren(a)).map((n) => (n.kind === 'crew' ? n.crew.name : n.kind))).toEqual(['a', 'z', 'message']);
    expect(t.getTreeItem(a).description).toBe('Ready');
    expect(t.getTreeItem(b).description).toBe('Starting');
    expect(t.getTreeItem(b).contextValue).toBe('moot-none');
    expect(String(t.getTreeItem(b).tooltip)).not.toContain('\n');
  });

  it('has no flat duplicate of the Moot list: the flat list holds crews only, each with its Moot beside its status', async () => {
    const t = tree(cluster(), false);
    const roots = await t.getChildren();
    expect(kindsOf(roots)).toEqual(['crew', 'crew']);
    expect(roots.map((n) => t.getTreeItem(n).description)).toEqual(['team-a \u00b7 Starting', 'team-b \u00b7 Starting']);
    expect(kindsOf(await tree(cluster(), true).getChildren())).toEqual(['namespace', 'namespace', 'namespace']);
  });

  it('names a Moot by its own name and finds its crews by status.namespace, without showing the namespace on the row', async () => {
    const c = new FakeCluster().add(obj('Crew', 'a', 'moot-pilot'), moot('pilot', 'moot-pilot'));
    const t = tree(c, true);
    const [pilot] = await t.getChildren();
    const item = t.getTreeItem(pilot);
    expect(item.label).toBe('pilot');
    expect(item.description).toBe('Ready');
    expect(String(item.tooltip)).not.toMatch(/namespace/i);
    expect(kindsOf(await t.getChildren(pilot))).toEqual(['crew', 'message']);
    expect(item.command).toMatchObject({ command: 'crewforge.openMootPage', arguments: [{ kind: 'namespace', group: { namespace: 'moot-pilot', moot: { name: 'pilot' } } }] });
  });

  it('describes a Moot by its state, opens its page on click, and has one menu', async () => {
    const t = tree(cluster(), true);
    const [, a] = await t.getChildren();
    const item = t.getTreeItem(a);
    expect(item.label).toBe('team-a');
    expect(item.description).toBe('Ready');
    expect(item.contextValue).toBe('moot');
    expect(item.id).toBe('namespace:team-a');
    expect(item.command).toMatchObject({ command: 'crewforge.openMootPage' });
    expect(item.tooltip).toBe('team-a (Moot): Ready');
    const [crewNode] = await t.getChildren(a);
    expect(t.getParent(crewNode)).toMatchObject({ kind: 'namespace', group: { namespace: 'team-a' } });
    expect(tree(cluster(), false).getParent(crewNode)).toBeUndefined();
  });

  it('lists crews alone for a cluster that serves no Moot, or refuses to list them', async () => {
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
    expect(kindsOf(roots)).toEqual(['crew']);
    expect(c.calls.map((x) => x.path)).toContain('/apis/reports.kubemoot.ai/v1alpha1/moots');
  });

  it('opens a Moot as live YAML through the same commands as a crew', async () => {
    const shown: unknown[] = [];
    const commands = new YamlCommands({} as never, { show: async (t: unknown) => void shown.push(t), targetOf: () => undefined } as never, {} as never);
    await commands.showLive({ kind: 'namespace', group: { namespace: 'team-a', crews: [], moot: { name: 'pilot', namespace: 'team-a' } } } as never, true);
    expect(shown).toEqual([{ kind: 'object', ref: { kind: 'Moot', name: 'pilot', namespace: '' }, raw: true }]);
    await commands.showLive({ kind: 'namespace', group: { namespace: 'team-a', crews: [], moot: { name: 'pilot', namespace: 'team-a' } } } as never);
    expect(shown[1]).toEqual({ kind: 'object', ref: { kind: 'Moot', name: 'pilot', namespace: '' }, raw: false });
    await commands.showLive({ kind: 'namespace', group: { namespace: 'x', crews: [] } } as never);
    expect(shown).toHaveLength(2);
  });
});

describe('Moot rows', () => {
  const summary = { name: 'moot', namespace: 'moot', ready: false, conditions: [], crews: 2 };

  it('says how a Moot stands in a word or two, with no count and no namespace', () => {
    expect(mootDescription({ ...summary, ready: true })).toBe('Ready');
    expect(mootDescription({ ...summary, doorAddress: 'http://d' })).toBe('Not ready');
    expect(mootDescription({ ...summary, namespace: 'moot-moot' })).toBe('Starting');
  });

  it('keeps the tooltip to one short status line, and leaves the door and sign-in to the Moot page', () => {
    expect(mootTooltip(summary)).toBe('moot: Starting');
    const text = mootTooltip({ ...summary, issuer: 'https://idp.test', created: '2026-12-01', doorAddress: 'http://d', conditions: [{ type: 'Ready', status: 'False', message: 'Waiting for the door' }] });
    expect(text).not.toContain('\n');
    expect(text.length).toBeLessThanOrEqual(100);
    expect(text).not.toContain('idp.test');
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

describe('a Moot that is not Ready yet', () => {
  it('keeps the Moot icon, and the view reads again while anything is not Ready, and stops when all are', async () => {
    const starting = moot('team-a');
    starting.status = { ...starting.status, conditions: [{ type: 'Ready', status: 'False' }] };
    const c = new FakeCluster().add(starting);
    const t = tree(c, true);
    const [row] = await t.getChildren();
    expect((t.getTreeItem(row).iconPath as { id: string }).id).toBe('broadcast');
    expect(t.settling).toBe(true);
    starting.status = { ...starting.status, conditions: [{ type: 'Ready', status: 'True' }] };
    await t.getChildren();
    expect(t.settling).toBe(false);
  });
});

describe('a Moot being deleted', () => {
  it('reads Deleting in the tree for the whole deletion, with Ask greyed, and tells the Crew Sources view when the Moots change', async () => {
    const going = moot('team-a');
    const c = new FakeCluster().add(obj('Crew', 'a', 'team-a'), going);
    const t = tree(c, true);
    await t.getChildren();
    (going.metadata as Record<string, unknown>).deletionTimestamp = '2026-12-05T09:00:00Z';
    await t.getChildren();
    (going.metadata as Record<string, unknown>).deletionTimestamp = undefined;
    let changes = 0;
    t.onMootsChanged = () => void changes++;
    await t.getChildren();
    expect(changes).toBe(1);
    changes = 0;
    (going.metadata as Record<string, unknown>).deletionTimestamp = '2026-12-05T10:00:00Z';
    const [row] = await t.getChildren();
    expect(t.getTreeItem(row).description).toBe('Deleting');
    expect(t.getTreeItem(row).contextValue).toBe('moot-deleting');
    expect(changes).toBe(1);
    await t.getChildren();
    expect(changes).toBe(1);
  });
});

describe('a cluster whose Kubemoot has no Moot resource', () => {
  it('says so once, shows a namespace that holds crews as a namespace row with no Moot status, and never asks for Moots', async () => {
    const c = new FakeCluster().add(obj('Crew', 'a', 'team-a'));
    c.noMoots = true;
    const t = tree(c, true);
    const [row] = await t.getChildren();
    expect(t.mootsServed).toBe(false);
    expect(recorded.info).toEqual(["This cluster's Kubemoot has no Moots; Moots need Kubemoot 0.98 or later."]);
    expect(t.getTreeItem(row).description).toBe('1 crew');
    expect((t.getTreeItem(row).iconPath as { id: string }).id).toBe('folder');
    await t.getChildren();
    expect(recorded.info).toHaveLength(1);
    expect(c.calls.some((call) => call.path.includes('/moots'))).toBe(false);
  });
});

describe('settling', () => {
  it('does not poll for a crew that waits on an accelerator or reported an error, only for one still starting', async () => {
    const mk = (phase: string, extra: Record<string, unknown> = {}) => {
      const c = obj('Crew', 'a', 'team-a');
      c.status = { ready: false, phase, ...extra };
      return c;
    };
    const readyMoot = moot('team-a');
    for (const [phase, settling] of [['Pending', true], ['WaitingForCapacity', false], ['Error', false], ['Ready', true]] as const) {
      const t = tree(new FakeCluster().add(mk(phase), readyMoot), true);
      await t.getChildren();
      expect([phase, t.settling]).toEqual([phase, settling]);
    }
  });
});


describe('finding a Moot node to select', () => {
  it('reads the Moots again and returns the Moot by its name, or nothing when the view does not list it', async () => {
    const cluster = new FakeCluster();
    cluster.add(moot('team-a'));
    const t = tree(cluster, true);
    expect(await t.mootNodeFor('team-a')).toMatchObject({ kind: 'namespace', group: { namespace: 'team-a', moot: { name: 'team-a' } } });
    expect(await t.mootNodeFor('team-z')).toBeUndefined();
  });

  it('gives the memory rows a menu of their own, aimed at the Moot or crew they stand for', async () => {
    const cluster = new FakeCluster();
    cluster.add(moot('team-a'), obj('Crew', 'ops', 'team-a'));
    const t = tree(cluster, true);
    const [root] = await t.getChildren();
    const children = await t.getChildren(root);
    const mootMemory = children.find((c) => c.kind === 'message') as CrewNode & { kind: 'message' };
    expect(t.getTreeItem(mootMemory).contextValue).toBe('memory-moot');
    expect(mootMemory.target).toMatchObject({ kind: 'namespace' });
    const crew = children.find((c) => c.kind === 'crew') as CrewNode;
    const crewMemory = (await t.getChildren(crew)).find((c) => c.kind === 'message') as CrewNode & { kind: 'message' };
    expect(t.getTreeItem(crewMemory).contextValue).toBe('memory-crew');
    expect(crewMemory.target).toMatchObject({ kind: 'crew' });
  });
});
