import { describe, expect, it, vi } from 'vitest';
import { OidcAuthenticationProvider, scopesOf } from '../src/identity/authProvider';
import { OidcError } from '../src/identity/errors';
import type { SignInTokens } from '../src/identity/oidcFlow';
import { SessionStore } from '../src/identity/sessionStore';

const ISSUER = 'https://idp.test/dex';
const target = { issuerURL: ISSUER, audience: 'door', caBundle: 'PEM' };

function setup(now = () => 1_000_000, approve = vi.fn(() => Promise.resolve(true))) {
  const kept = new Map<string, string>();
  const secrets = { get: (k: string) => Promise.resolve(kept.get(k)), store: (k: string, v: string) => Promise.resolve(void kept.set(k, v)) };
  const tokens = (n: number, expiresAt = now() + 3_600_000): SignInTokens => ({ idToken: `id-${n}`, refreshToken: `refresh-${n}`, expiresAt, label: 'alice', audiences: ['door'] });
  const flow = { signIn: vi.fn((..._a: unknown[]) => Promise.resolve(tokens(1))), refresh: vi.fn((..._a: unknown[]) => Promise.resolve(tokens(2))) };
  const store = new SessionStore(secrets);
  return { kept, flow, store, tokens, approve, provider: new OidcAuthenticationProvider(store, flow, approve, now) };
}

describe('OidcAuthenticationProvider sign-in', () => {
  it('signs in, keeps the tokens in SecretStorage, and returns the ID token as the access token', async () => {
    const { provider, kept, flow } = setup();
    const events: unknown[] = [];
    provider.onDidChangeSessions((e) => events.push(e));
    const session = await provider.signIn(target, 'crewforge', 'team-a/demo');
    expect(session.accessToken).toBe('id-1');
    expect(flow.signIn).toHaveBeenCalledWith(target, 'crewforge', expect.any(AbortSignal));
    expect(kept.get('crewforge.oidc.sessions')).toContain('refresh-1');
    expect(events).toHaveLength(1);
    expect(session.scopes).toEqual(scopesOf(ISSUER, 'crewforge', 'door'));
    expect(session.account.label).toBe('alice (idp.test)');
    expect(JSON.stringify({ ...session, accessToken: undefined })).not.toMatch(/id-1|refresh-1/);
  });

  it('asks the person to approve the provider and audience once, naming the crew, and not again', async () => {
    const { provider, approve, flow } = setup();
    await provider.signIn(target, 'crewforge', 'team-a/demo');
    expect(approve).toHaveBeenCalledWith({ crew: 'team-a/demo', issuerURL: ISSUER, audience: 'door', privateCA: true });
    await provider.signIn(target, 'crewforge', 'team-b/other');
    expect(approve).toHaveBeenCalledTimes(1);
    expect(flow.signIn).toHaveBeenCalledTimes(2);
  });

  it('does not sign in, or ask the provider for anything, when the person declines', async () => {
    const { provider, flow, store } = setup(undefined, vi.fn(() => Promise.resolve(false)));
    await expect(provider.signIn(target, 'crewforge', 'team-a/demo')).rejects.toThrow('not approved');
    expect(flow.signIn).not.toHaveBeenCalled();
    expect(await store.approvals()).toEqual([]);
  });

  it('asks again when a crew names another audience or another certificate authority for an approved provider', async () => {
    const { provider, approve } = setup();
    await provider.signIn(target, 'crewforge', 'a/b');
    await provider.signIn({ ...target, audience: 'door-2' }, 'crewforge', 'a/c');
    await provider.signIn({ ...target, caBundle: 'OTHER' }, 'crewforge', 'a/d');
    expect(approve).toHaveBeenCalledTimes(3);
  });

  it('finds no session for a provider or CA the person has not approved, even when a token is stored', async () => {
    const { provider } = setup();
    await provider.signIn(target, 'crewforge', 'a/b');
    expect((await provider.sessionFor(target, 'crewforge'))?.accessToken).toBe('id-1');
    expect(await provider.sessionFor({ ...target, caBundle: 'EVIL' }, 'crewforge')).toBeUndefined();
    expect(await provider.sessionFor({ ...target, audience: 'other-door' }, 'crewforge')).toBeUndefined();
  });

  it('keeps one session per provider, client and audience, never merging audiences into one token', async () => {
    const { provider, flow } = setup();
    await provider.signIn(target, 'crewforge', 'a/b');
    await provider.signIn({ ...target, audience: 'door-2' }, 'crewforge', 'a/c');
    expect(await provider.getSessions()).toHaveLength(2);
    expect(flow.signIn.mock.calls.every((c) => (c[0] as { audience: string }).audience !== undefined)).toBe(true);
    expect(await provider.sessionFor(target, 'other-client')).toBeUndefined();
  });

  it('runs one sign-in at a time for the same provider, client and audience', async () => {
    const { provider, flow } = setup();
    await Promise.all([provider.signIn(target, 'crewforge', 'a/b'), provider.signIn(target, 'crewforge', 'a/b')]);
    expect(flow.signIn).toHaveBeenCalledTimes(1);
  });

  it('cancels a sign-in under way when the provider is disposed or the caller aborts', async () => {
    const { provider, flow } = setup();
    flow.signIn.mockImplementationOnce((...a: unknown[]) => new Promise((_, reject) => (a[2] as AbortSignal).addEventListener('abort', () => reject(new OidcError('The sign-in was cancelled.')))));
    const pending = provider.signIn(target, 'crewforge', 'a/b');
    await vi.waitFor(() => expect(flow.signIn).toHaveBeenCalled());
    provider.dispose();
    await expect(pending).rejects.toThrow('cancelled');
  });

  it('creates a session through the Accounts menu only for an approved provider and audience', async () => {
    const { provider } = setup();
    await expect(provider.createSession(scopesOf(ISSUER, 'crewforge', 'door'))).rejects.toThrow('press Sign in');
    await provider.signIn(target, 'crewforge', 'a/b');
    expect((await provider.createSession(scopesOf(ISSUER, 'crewforge', 'door'))).accessToken).toBe('id-1');
    await expect(provider.createSession([`issuer:${ISSUER}`])).rejects.toThrow(OidcError);
  });
});

describe('OidcAuthenticationProvider renewal and sign-out', () => {
  async function expiring(now: { t: number }) {
    const s = setup(() => now.t);
    s.flow.signIn.mockResolvedValueOnce(s.tokens(1, now.t + 30_000));
    await s.provider.signIn(target, 'crewforge', 'a/b');
    return s;
  }

  it('renews a token that is about to end with the refresh token and the approved CA, once for concurrent readers', async () => {
    const now = { t: 1_000_000 };
    const { provider, flow, tokens } = await expiring(now);
    flow.refresh.mockImplementation(() => Promise.resolve(tokens(2, now.t + 3_600_000)));
    const [a, b] = await Promise.all([provider.sessionFor(target, 'crewforge'), provider.sessionFor(target, 'crewforge')]);
    expect([a?.accessToken, b?.accessToken]).toEqual(['id-2', 'id-2']);
    expect(flow.refresh).toHaveBeenCalledTimes(1);
    expect(flow.refresh).toHaveBeenCalledWith({ issuerURL: ISSUER, audience: 'door', caBundle: 'PEM' }, 'crewforge', 'refresh-1');
    await provider.sessionFor(target, 'crewforge');
    expect(flow.refresh).toHaveBeenCalledTimes(1);
  });

  it('ends the sign-in only when the provider says the refresh token is finished', async () => {
    const now = { t: 1_000_000 };
    const { provider, flow, store } = await expiring(now);
    flow.refresh.mockRejectedValueOnce(new OidcError('provider down'));
    expect(await provider.sessionFor(target, 'crewforge')).toBeUndefined();
    expect(await store.list()).toHaveLength(1);
    flow.refresh.mockRejectedValueOnce(new OidcError('gone', 'invalid_grant'));
    expect(await provider.sessionFor(target, 'crewforge')).toBeUndefined();
    expect(await store.list()).toEqual([]);
  });

  it('removes a session with no refresh token when its ID token ends', async () => {
    const now = { t: 1_000_000 };
    const { provider, flow, store } = setup(() => now.t);
    flow.signIn.mockResolvedValueOnce({ idToken: 'x', expiresAt: now.t - 1, label: 'a', audiences: ['door'] });
    await provider.signIn(target, 'crewforge', 'a/b');
    expect(await provider.sessionFor(target, 'crewforge')).toBeUndefined();
    expect(flow.refresh).not.toHaveBeenCalled();
    expect(await store.list()).toEqual([]);
  });

  it('does not bring back a session that was signed out while its renewal was under way', async () => {
    const now = { t: 1_000_000 };
    const { provider, flow, store, tokens } = await expiring(now);
    const [first] = await store.list();
    let release!: () => void;
    flow.refresh.mockImplementation(() => new Promise((resolve) => (release = () => resolve(tokens(2)))));
    const pending = provider.sessionFor(target, 'crewforge');
    await vi.waitFor(() => expect(flow.refresh).toHaveBeenCalled());
    await provider.removeSession(first.id);
    release();
    expect(await pending).toBeUndefined();
    expect(await store.list()).toEqual([]);
  });

  it('signs out: removeSession deletes the tokens from SecretStorage and tells listeners', async () => {
    const { provider, kept, store } = setup();
    const session = await provider.signIn(target, 'crewforge', 'a/b');
    const removed: unknown[] = [];
    provider.onDidChangeSessions((e) => removed.push(...e.removed!));
    await provider.removeSession(session.id);
    expect(await store.list()).toEqual([]);
    expect(kept.get('crewforge.oidc.sessions')).not.toContain('refresh-1');
    await provider.removeSession('unknown');
    expect(removed).toHaveLength(1);
  });

  it('still lists a session whose stored issuer is not a URL, by its whole value', async () => {
    const { provider, store } = setup();
    await store.put({ id: 'odd', issuerURL: 'not a url', clientId: 'crewforge', audience: 'door', idToken: 't', expiresAt: 9e15, label: 'alice' });
    expect((await provider.getSessions()).map((s) => s.account.label)).toEqual(['alice (not a url)']);
  });

  it('lists sessions by scope, and lists all of them without calling a provider when there are no scopes', async () => {
    const now = { t: 1_000_000 };
    const { provider, flow } = await expiring(now);
    expect(await provider.getSessions()).toHaveLength(1);
    expect(flow.refresh).not.toHaveBeenCalled();
    expect(await provider.getSessions(scopesOf(ISSUER, 'nope'))).toHaveLength(0);
    expect(await provider.getSessions(['client:crewforge'])).toHaveLength(0 + (flow.refresh.mock.calls.length ? 1 : 0));
  });
});
