import { beforeEach, describe, expect, it } from 'vitest';
import { confirmDeploy, mootNameIn } from '../src/deploy/confirmDeploy';
import type { KubeClient } from '../src/k8s/request';
import { FakeCluster, mootFor } from './fakeCluster';
import { recorded, resetFake } from './vscodeFake';

const connection = (client: unknown) => ({ source: '/k', context: 'lab', client: client as KubeClient }) as never;

beforeEach(resetFake);

describe('the last question of a deploy', () => {
  it('names the Moot that runs in the namespace, else the namespace, and the cluster', async () => {
    const cluster = new FakeCluster().add(mootFor('pilot', 'moot-pilot'));
    expect(await mootNameIn(connection(cluster), 'moot-pilot')).toBe('pilot');
    expect(await mootNameIn(connection(cluster), 'elsewhere')).toBe('elsewhere');
    recorded.warningAnswers.push('Deploy');
    expect(await confirmDeploy(connection(cluster), 'demo', 'moot-pilot')).toBe(true);
    expect(recorded.warnings).toEqual(['Deploy demo to pilot (lab)']);
  });

  it('says the namespace when the Moots cannot be read, and goes on only for Deploy', async () => {
    const broken = { request: () => Promise.reject(new Error('down')), stream: () => Promise.resolve() };
    expect(await mootNameIn(connection(broken), 'team-a')).toBe('team-a');
    recorded.warningAnswers.push(undefined);
    expect(await confirmDeploy(connection(broken), 'demo', 'team-a')).toBe(false);
  });
});
