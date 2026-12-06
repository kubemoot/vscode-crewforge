import { describe, expect, it } from 'vitest';
import { listMootObjects, listMoots, MOOT_TTL_MS, MootDirectory, parseMootList, readMoot, readMootByName } from '../src/k8s/moot';
import { MOOTS_CLUSTER_PATH, mootPath } from '../src/k8s/paths';
import { KubeError } from '../src/k8s/request';
import { moot, MOOT_PATH, mootObject, PathTransport } from './mootClient';

describe('readMoot', () => {
  it('reads the Moot whose status.namespace is the namespace', async () => {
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

  it("finds a namespace's Moot by status.namespace, not by the Moot's name", async () => {
    const other = { ...mootObject('http://other.svc'), metadata: { name: 'team-a-moot' }, status: { namespace: 'elsewhere', doorAddress: 'http://other.svc' } };
    const mine = { ...mootObject('http://moot-door.pilot.svc'), metadata: { name: 'pilot' }, status: { namespace: 'team-a', doorAddress: 'http://moot-door.pilot.svc' } };
    const api = new PathTransport({ [MOOT_PATH]: JSON.stringify({ items: [other, mine] }) });
    expect(await readMoot(api, 'team-a')).toMatchObject({ kind: 'moot', moot: { metadata: { name: 'pilot' } } });
    expect(await readMoot(api, 'nowhere')).toEqual({ kind: 'creating' });
  });
});

describe('listMootObjects and readMootByName', () => {
  it('lists through the reports API first, and asks for every Moot only when the cluster does not serve it', async () => {
    const reports = new PathTransport({ [MOOT_PATH]: moot('http://a.svc') });
    expect(await listMootObjects(reports)).toHaveLength(1);
    expect(reports.calls).toEqual([`GET ${MOOT_PATH}`]);
    const cluster = new PathTransport({ [MOOTS_CLUSTER_PATH]: moot('http://a.svc') });
    expect(await listMootObjects(cluster)).toHaveLength(1);
    expect(cluster.calls).toEqual([`GET ${MOOT_PATH}`, `GET ${MOOTS_CLUSTER_PATH}`]);
    expect(await listMootObjects(new PathTransport())).toEqual([]);
  });

  it('throws a refusal or failure of either list, and leaves out a Moot being deleted', async () => {
    await expect(listMootObjects(new PathTransport({ [MOOT_PATH]: new KubeError('forbidden', 403) }))).rejects.toThrow('forbidden');
    await expect(listMootObjects(new PathTransport({ [MOOTS_CLUSTER_PATH]: new KubeError('down', 500) }))).rejects.toThrow('down');
    expect(await listMootObjects(new PathTransport({ [MOOT_PATH]: moot('http://x', undefined, { deletionTimestamp: 'now' }) }))).toEqual([]);
  });

  it('reads one Moot by its own name, undefined when there is none, and refuses a name that is not one before any request', async () => {
    const api = new PathTransport({ [mootPath('team-a')]: JSON.stringify(mootObject('http://a.svc')) });
    expect(await readMootByName(api, 'team-a')).toMatchObject({ metadata: { name: 'team-a' } });
    expect(await readMootByName(api, 'gone')).toBeUndefined();
    api.answers[mootPath('down')] = new KubeError('down', 500);
    await expect(readMootByName(api, 'down')).rejects.toThrow('down');
    const before = api.calls.length;
    expect(() => mootPath('Bad Name')).toThrow('not a valid Kubernetes name');
    expect(api.calls).toHaveLength(before);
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
      JSON.parse(moot('http://moot-door.team-a.svc.cluster.local', { issuerURL: 'https://idp.test', audience: 'door' })).items[0],
      { metadata: { name: 'a-first' }, status: { namespace: 'moot-a-first' } },
      { metadata: { name: 'going', deletionTimestamp: 'now' }, status: { namespace: 'going' } },
      { metadata: { name: 'no-namespace-yet' }, status: {} },
      { status: { namespace: 'nameless' } },
    ],
  });

  it('summarizes each Moot by its own name, a Moot being deleted marked, with the namespace it owns, its door and sign-in', () => {
    expect(parseMootList(list)).toEqual([
      { name: 'a-first', namespace: 'moot-a-first', ready: false, doorAddress: undefined, created: undefined, conditions: [], crews: 0 },
      { name: 'going', namespace: 'going', ready: false, doorAddress: undefined, created: undefined, conditions: [], crews: 0, deleting: true },
      { name: 'no-namespace-yet', namespace: '', ready: false, doorAddress: undefined, created: undefined, conditions: [], crews: 0 },
      {
        name: 'team-a',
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

  it('lists through the reports API, only the given namespaces when some are given, and shows none for what cannot be read', async () => {
    const api = new PathTransport({ [MOOT_PATH]: list });
    expect(await listMoots(api, [])).toHaveLength(4);
    expect((await listMoots(api, ['moot-a-first'])).map((m) => m.name)).toEqual(['a-first']);
    expect(await listMoots(api, ['gone'])).toEqual([]);
    expect(await listMoots(new PathTransport({ [MOOT_PATH]: new KubeError('forbidden', 403) }), [])).toEqual([]);
    expect(await listMoots(new PathTransport(), [])).toEqual([]);
  });
});

describe('hashKeySecrets', () => {
  const PATH = '/api/v1/namespaces/moot-a/secrets?fieldSelector=type%3DOpaque&limit=500';
  it('lists only the Secrets of the Moot\'s own space that hold the key, sorted, and reads no other namespace', async () => {
    const { hashKeySecrets } = await import('../src/k8s/moot');
    const { PathTransport } = await import('./mootClient');
    const body = JSON.stringify({ items: [{ metadata: { name: 'b' }, data: { 'hash-key': 'x' } }, { metadata: { name: 'a' }, data: { 'hash-key': 'x' } }, { metadata: { name: 'other' }, data: { token: 'x' } }, { metadata: { name: 'nodata' } }, { data: { 'hash-key': 'x' } }] });
    const api = new PathTransport({ [PATH]: body });
    expect(await hashKeySecrets(api, 'moot-a')).toEqual(['a', 'b']);
    expect(api.calls).toEqual([`GET ${PATH}`]);
    expect(await hashKeySecrets(new PathTransport({ [PATH]: body }), 'moot-a', 'token')).toEqual(['other']);
    expect(await hashKeySecrets(new PathTransport({ [PATH]: '{}' }), 'moot-a')).toEqual([]);
    expect(await hashKeySecrets(new PathTransport({}), 'moot-a')).toEqual([]);
  });

  it('lists nothing, and asks nothing, for a Moot with no space yet', async () => {
    const { hashKeySecrets } = await import('../src/k8s/moot');
    const { PathTransport } = await import('./mootClient');
    const api = new PathTransport({});
    expect(await hashKeySecrets(api, undefined)).toEqual([]);
    expect(await hashKeySecrets(api, '')).toEqual([]);
    expect(api.calls).toEqual([]);
  });
});

describe('a Moot being deleted', () => {
  it('reads Deleting in the tree row and greys Ask and Edit on its page with the reason', async () => {
    const { mootState } = await import('../src/k8s/moot');
    const { mootContext, enabledOn, MOOT_ACTIONS } = await import('../src/actionModel');
    expect(mootState({ name: 'a', namespace: 'a', ready: true, conditions: [], crews: 1, deleting: true })).toBe('Deleting');
    const context = mootContext(true, 1, true);
    expect(context).toBe('moot-deleting');
    expect(MOOT_ACTIONS.actions.filter((a) => !enabledOn(a, context)).map((a) => a.label)).toEqual(expect.arrayContaining(['Ask', 'Edit...', 'Delete...']));
    expect(new RegExp(MOOT_ACTIONS.rows).test(context)).toBe(true);
    const { mootButtons } = await import('../src/dashboard/mootPage');
    const ask = mootButtons({ object: { metadata: { name: 'a', deletionTimestamp: 'now' } }, crews: [{}] as never, identity: undefined }).find((b) => b.label === 'Ask');
    expect(ask?.disabled).toContain('deleting this Moot');
  });
});
