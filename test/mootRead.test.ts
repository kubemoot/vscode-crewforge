import { describe, expect, it } from 'vitest';
import { listMoots, MOOT_TTL_MS, MootDirectory, parseMootList, readMoot } from '../src/k8s/moot';
import { KubeError } from '../src/k8s/request';
import { moot, MOOT_PATH, PathTransport } from './mootClient';

describe('readMoot', () => {
  it('reads the namespace Moot', async () => {
    const state = await readMoot(new PathTransport({ [MOOT_PATH]: moot('http://moot-door.team-a.svc.cluster.local') }), 'team-a');
    expect(state).toMatchObject({ kind: 'moot', moot: { status: { doorAddress: 'http://moot-door.team-a.svc.cluster.local' } } });
  });

  it('says it is being created for a namespace without a Moot (404) and for one being deleted', async () => {
    expect(await readMoot(new PathTransport(), 'team-a')).toEqual({ kind: 'creating' });
    expect(await readMoot(new PathTransport({ [MOOT_PATH]: moot('http://x', undefined, { deletionTimestamp: '2026-12-01T01:00:00Z' }) }), 'team-a')).toEqual({ kind: 'creating' });
  });

  it('says it cannot tell when the account may not read Moots (403), and throws any other failure', async () => {
    expect(await readMoot(new PathTransport({ [MOOT_PATH]: new KubeError('forbidden', 403) }), 'team-a')).toEqual({ kind: 'unreadable' });
    await expect(readMoot(new PathTransport({ [MOOT_PATH]: new KubeError('down', 500) }), 'team-a')).rejects.toThrow('down');
    await expect(readMoot(new PathTransport({ [MOOT_PATH]: new Error('boom') }), 'team-a')).rejects.toThrow('boom');
  });

  it('refuses a namespace that is not a name, before any request', async () => {
    const api = new PathTransport();
    await expect(readMoot(api, 'Bad NS')).rejects.toThrow('not a valid Kubernetes name');
    expect(api.calls).toEqual([]);
  });
});

describe('MootDirectory', () => {
  it('reads once for a while, then again', async () => {
    const api = new PathTransport({ [MOOT_PATH]: moot('http://a.team-a.svc') });
    let now = 0;
    const directory = new MootDirectory(api, () => now);
    await directory.state('team-a');
    await directory.state('team-a');
    expect(api.calls).toHaveLength(1);
    now = MOOT_TTL_MS + 1;
    await directory.state('team-a');
    expect(api.calls).toHaveLength(2);
  });

  it('keeps a Moot it read when a later read fails or is refused, and forgets it only on a 404', async () => {
    const api = new PathTransport({ [MOOT_PATH]: moot('http://a.team-a.svc') });
    let now = 0;
    const directory = new MootDirectory(api, () => now);
    expect((await directory.state('team-a')).kind).toBe('moot');
    api.answers[MOOT_PATH] = new KubeError('down', 500);
    now += MOOT_TTL_MS + 1;
    expect((await directory.state('team-a')).kind).toBe('moot');
    api.answers[MOOT_PATH] = new KubeError('forbidden', 403);
    now += MOOT_TTL_MS + 1;
    expect((await directory.state('team-a')).kind).toBe('moot');
    delete api.answers[MOOT_PATH];
    now += MOOT_TTL_MS + 1;
    expect((await directory.state('team-a')).kind).toBe('creating');
  });

  it('does not carry a "creating" or a refusal across a failed read, so a Moot that appeared meanwhile is not missed', async () => {
    for (const first of [undefined, new KubeError('forbidden', 403)]) {
      const api = new PathTransport(first ? { [MOOT_PATH]: first } : {});
      let now = 0;
      const directory = new MootDirectory(api, () => now);
      expect((await directory.state('team-a')).kind).toBe(first ? 'unreadable' : 'creating');
      api.answers[MOOT_PATH] = new KubeError('down', 500);
      now += MOOT_TTL_MS + 1;
      await expect(directory.state('team-a')).rejects.toThrow('down');
    }
  });

  it('does not keep a Moot that is not there yet: one that appears is seen at once', async () => {
    const api = new PathTransport();
    const directory = new MootDirectory(api, () => 0);
    expect((await directory.state('team-a')).kind).toBe('creating');
    api.answers[MOOT_PATH] = moot('http://moot-door.team-a.svc');
    expect((await directory.state('team-a')).kind).toBe('moot');
  });

  it('reads once for callers that ask at the same time', async () => {
    const api = new PathTransport({ [MOOT_PATH]: moot('http://moot-door.team-a.svc') });
    const directory = new MootDirectory(api);
    const [a, b] = await Promise.all([directory.state('team-a'), directory.state('team-a')]);
    expect(a).toBe(b);
    expect(api.calls).toHaveLength(1);
  });

  it('throws a failure when there is nothing it read before', async () => {
    const directory = new MootDirectory(new PathTransport({ [MOOT_PATH]: new KubeError('down', 500) }));
    await expect(directory.state('team-a')).rejects.toThrow('down');
  });
});

describe('parseMootList and listMoots', () => {
  const list = JSON.stringify({
    items: [
      JSON.parse(moot('http://moot-door.team-a.svc.cluster.local', { issuerURL: 'https://idp.test', audience: 'door' })),
      { metadata: { name: 'moot', namespace: 'a-first' }, status: {} },
      { metadata: { name: 'moot', namespace: 'going', deletionTimestamp: 'now' } },
      { metadata: { name: 'other', namespace: 'x' } },
      { metadata: { name: 'moot' } },
    ],
  });

  it('summarizes each Moot in use, by namespace, with its door and sign-in', () => {
    expect(parseMootList(list)).toEqual([
      { name: 'moot', namespace: 'a-first', ready: false, doorAddress: undefined, created: undefined, conditions: [], crews: 0 },
      {
        name: 'moot',
        namespace: 'team-a',
        ready: true,
        doorAddress: 'http://moot-door.team-a.svc.cluster.local',
        created: '2026-12-01T00:00:00Z',
        conditions: [{ type: 'Ready', status: 'True' }],
        crews: 1,
        issuer: 'https://idp.test',
      },
    ]);
    expect(parseMootList('{}')).toEqual([]);
  });

  it('lists the given namespaces, or every namespace, and shows none for what cannot be read', async () => {
    const api = new PathTransport({ '/apis/kubemoot.ai/v1alpha1/moots': list, '/apis/kubemoot.ai/v1alpha1/namespaces/team-a/moots': list, '/apis/kubemoot.ai/v1alpha1/namespaces/gone/moots': new KubeError('forbidden', 403) });
    expect(await listMoots(api, [])).toHaveLength(2);
    expect(await listMoots(api, ['team-a', 'gone'])).toHaveLength(2);
    expect(await listMoots(new PathTransport(), [])).toEqual([]);
  });
});
