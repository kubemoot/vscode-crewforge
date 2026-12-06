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

describe('the one confirmation, asked after the Moot and the channel', () => {
  it('names the way it goes in plain words and counts the steps, with the command only in the steps', async () => {
    const cluster = new FakeCluster().add(mootFor('pilot', 'moot-pilot'));
    recorded.warningAnswers.push('Deploy', 'Deploy');
    await confirmDeploy(connection(cluster), 'demo', 'moot-pilot', 'helm');
    await confirmDeploy(connection(cluster), 'demo', 'moot-pilot', 'bundle');
    expect(recorded.warnings).toEqual(['Deploy demo to pilot (lab) as a Helm chart', 'Deploy demo to pilot (lab) as plain manifests']);
    expect(recorded.warningDetails[0]).toMatch(/^Step 3 of 3. This deploy takes 3 steps:\n1\. .*\n2\. install or upgrade the chart \(helm upgrade --install\)/);
    expect(recorded.warningDetails[1]).toContain('3 steps');
  });
});
