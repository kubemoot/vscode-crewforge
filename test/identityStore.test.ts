import { describe, expect, it, vi } from 'vitest';
import { SessionStore, type StoredSession } from '../src/identity/sessionStore';

function secrets() {
  const kept = new Map<string, string>();
  return {
    kept,
    get: vi.fn((k: string) => Promise.resolve(kept.get(k))),
    store: vi.fn((k: string, v: string) => Promise.resolve(void kept.set(k, v))),
  };
}

const session = (over: Partial<StoredSession> = {}): StoredSession => ({
  id: 'one',
  issuerURL: 'https://idp.test/dex',
  clientId: 'crewforge',
  audience: 'door',
  idToken: 'id-token-1',
  refreshToken: 'refresh-1',
  expiresAt: 1,
  label: 'alice',
  ...over,
});

describe('SessionStore', () => {
  it('keeps sessions in SecretStorage under one key, and nowhere else', async () => {
    const s = secrets();
    const store = new SessionStore(s);
    await store.put(session());
    expect(s.store).toHaveBeenCalledTimes(1);
    expect(s.store.mock.calls[0][0]).toBe('crewforge.oidc.sessions');
    expect(await store.list()).toEqual([session()]);
  });

  it('keeps one session per issuer and client id, returning the one it replaced', async () => {
    const store = new SessionStore(secrets());
    await store.put(session());
    const replaced = await store.put(session({ id: 'two', idToken: 'id-token-2' }));
    await store.put(session({ id: 'three', clientId: 'other' }));
    expect(replaced?.id).toBe('one');
    expect((await store.list()).map((x) => x.id).sort()).toEqual(['three', 'two']);
  });

  it('keeps one session per audience of the same provider and client', async () => {
    const store = new SessionStore(secrets());
    await store.put(session());
    await store.put(session({ id: 'two', audience: 'door-2' }));
    expect(await store.list()).toHaveLength(2);
  });

  it('replaces a session only while it is still stored', async () => {
    const store = new SessionStore(secrets());
    await store.put(session());
    expect(await store.replaceIfPresent(session({ idToken: 'renewed' }))).toBe(true);
    expect((await store.list())[0].idToken).toBe('renewed');
    await store.remove('one');
    expect(await store.replaceIfPresent(session())).toBe(false);
    expect(await store.list()).toEqual([]);
  });

  it('keeps approvals apart from sessions, one per issuer and audience', async () => {
    const s = secrets();
    const store = new SessionStore(s);
    await store.approve({ issuerURL: 'https://i', audience: 'a', caBundle: 'one' });
    await store.approve({ issuerURL: 'https://i', audience: 'a', caBundle: 'two' });
    await store.approve({ issuerURL: 'https://i', audience: 'b' });
    expect(await store.approvals()).toEqual([{ issuerURL: 'https://i', audience: 'a', caBundle: 'two' }, { issuerURL: 'https://i', audience: 'b' }]);
    expect(await store.list()).toEqual([]);
    s.kept.set('crewforge.oidc.approvals', 'garbage');
    expect(await store.approvals()).toEqual([]);
  });

  it('removes a session by id, and says when there was none', async () => {
    const store = new SessionStore(secrets());
    await store.put(session());
    expect((await store.remove('one'))?.idToken).toBe('id-token-1');
    expect(await store.remove('one')).toBeUndefined();
    expect(await store.list()).toEqual([]);
  });

  it('reads damaged or foreign data as no sessions', async () => {
    for (const text of ['not json', '{"a":1}', '[1,{"id":3}]']) {
      const s = secrets();
      s.kept.set('crewforge.oidc.sessions', text);
      expect(await new SessionStore(s).list()).toEqual([]);
    }
  });

  it('does not lose a session when two are saved at once', async () => {
    const store = new SessionStore(secrets());
    await Promise.all([store.put(session({ id: 'a', clientId: 'a' })), store.put(session({ id: 'b', clientId: 'b' }))]);
    expect(await store.list()).toHaveLength(2);
  });

  it('keeps going after a failed approval save', async () => {
    const s = secrets();
    s.store.mockRejectedValueOnce(new Error('keychain locked'));
    const store = new SessionStore(s);
    await expect(store.approve({ issuerURL: 'https://i', audience: 'a' })).rejects.toThrow('keychain locked');
    await store.approve({ issuerURL: 'https://i', audience: 'a' });
    expect(await store.approvals()).toHaveLength(1);
  });

  it('keeps going after a failed save', async () => {
    const s = secrets();
    s.store.mockRejectedValueOnce(new Error('keychain locked'));
    const store = new SessionStore(s);
    await expect(store.put(session())).rejects.toThrow('keychain locked');
    await store.put(session());
    expect(await store.list()).toHaveLength(1);
  });
});
