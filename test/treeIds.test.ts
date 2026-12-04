import { beforeEach, describe, expect, it } from 'vitest';
import type { KubeClient } from '../src/k8s/request';
import { CrewTreeProvider, type CrewNode } from '../src/views/crewTree';
import { FakeCluster, seedCrew, seedInfrastructure } from './fakeCluster';
import { resetFake } from './vscodeFake';

let cluster: FakeCluster;
beforeEach(() => {
  resetFake();
  cluster = seedInfrastructure(seedCrew(new FakeCluster()));
});

const provider = () => Object.assign(new CrewTreeProvider(() => ({ source: '/k/config', context: 'lab', client: cluster as unknown as KubeClient })), { grouped: true });

/** Every row of the tree, depth first, as [id, label]; a row without an id fails the test that reads it. */
async function walk(tree: CrewTreeProvider, node?: CrewNode): Promise<[string | undefined, string][]> {
  const rows: [string | undefined, string][] = [];
  for (const child of await tree.getChildren(node)) {
    const item = tree.getTreeItem(child);
    rows.push([item.id, String(item.label)], ...(await walk(tree, child)));
  }
  return rows;
}

describe('stable tree ids, so a refresh keeps what is expanded and selected', () => {
  it('gives every row of the Moots tree an id, unique in the tree', async () => {
    const rows = await walk(provider());
    expect(rows.length).toBeGreaterThan(20);
    expect(rows.filter(([id]) => !id).map(([, label]) => label)).toEqual([]);
    const ids = rows.map(([id]) => id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('gives the same ids after the tree is refreshed and read again, from objects read afresh', async () => {
    const tree = provider();
    const before = (await walk(tree)).map(([id]) => id);
    tree.refresh();
    const after = (await walk(tree)).map(([id]) => id);
    expect(after).toEqual(before);
    expect(after.some((id) => id?.startsWith('member:team-a/lab-ops:agents:Agent:'))).toBe(true);
    expect(after).toContain('section:team-a/lab-ops:tools');
  });
});
