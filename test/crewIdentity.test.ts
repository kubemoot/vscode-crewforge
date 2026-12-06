import { describe, expect, it, vi } from 'vitest';
import { accessOf, bearerSourceFor, CrewIdentity } from '../src/identity/crewIdentity';
import { SignInRequiredError } from '../src/identity/errors';
import { MootBeingCreatedError } from '../src/k8s/moot';
import { KubeError } from '../src/k8s/request';
import { FakeTransport } from './fakes';

const mootWith = (access: unknown) => JSON.stringify({ items: [{ metadata: { name: 'team-a' }, status: { namespace: 'team-a' }, spec: { door: { access } } }] });
const oidc = { issuerURL: 'https://idp.test/dex', audience: 'door', usernameClaim: 'sub', caBundle: ' PEM ' };
const session = { accessToken: 'id-token', account: { label: 'alice (idp.test)' } };

function setup(crew: string | Error, found: typeof session | null = session) {
  const api = new FakeTransport();
  api.responses.push(crew);
  const sessions = { sessionFor: vi.fn(() => Promise.resolve(found ?? undefined)), signIn: vi.fn(() => Promise.resolve(session)) };
  let now = 0;
  return { api, sessions, advance: (ms: number) => (now += ms), identity: new CrewIdentity(api, sessions, () => 'crewforge', () => now) };
}

describe('who CrewForge acts as', () => {
  it('is the kubeconfig user at a door that takes Kubernetes tokens, and nobody in particular without one', async () => {
    const api = new FakeTransport();
    const sessions = { sessionFor: vi.fn(), signIn: vi.fn() };
    const named = new CrewIdentity(api, sessions, () => 'crewforge', Date.now, undefined, 'kube-admin');
    expect(await named.viewOf({ kind: 'kubernetes' })).toEqual({ mode: 'kubernetes', user: 'kube-admin' });
    expect(await new CrewIdentity(api, sessions, () => 'crewforge').viewOf({ kind: 'kubernetes' })).toEqual({ mode: 'kubernetes' });
    expect(sessions.sessionFor).not.toHaveBeenCalled();
  });

  it('says there is no token to check for a certificate kubeconfig at a Moot that lets nobody ask unsigned, and names a ServiceAccount when one is set', async () => {
    const api = new FakeTransport();
    const sessions = { sessionFor: vi.fn(), signIn: vi.fn() };
    const make = (credential: () => Promise<{ serviceAccount?: string; token: boolean }>) => new CrewIdentity(api, sessions, () => 'crewforge', Date.now, undefined, 'admin', credential);
    expect(await make(async () => ({ token: false })).viewOf({ kind: 'kubernetes' })).toEqual({ mode: 'kubernetes', user: 'admin', noToken: true });
    expect(await make(async () => ({ token: false })).viewOf({ kind: 'kubernetes', anonymous: true })).toEqual({ mode: 'kubernetes', user: 'admin' });
    expect(await make(async () => ({ token: true })).viewOf({ kind: 'kubernetes' })).toEqual({ mode: 'kubernetes', user: 'admin' });
    expect(await make(async () => ({ serviceAccount: 'ns/ci', token: true })).viewOf({ kind: 'kubernetes' })).toEqual({ mode: 'kubernetes', serviceAccount: 'ns/ci' });
  });

  it('reads allowAnonymous from the Moot', () => {
    expect(accessOf({ spec: { door: { access: { allowAnonymous: true } } } } as never)).toEqual({ kind: 'kubernetes', anonymous: true });
    expect(accessOf({ spec: {} } as never)).toEqual({ kind: 'kubernetes' });
  });

  it('is the signed-in account at a door that signs people in, and says so when there is no session', async () => {
    const target = { issuerURL: 'https://idp.test/dex', audience: 'door' };
    expect(await setup(mootWith({})).identity.viewOf({ kind: 'oidc', target })).toEqual({ mode: 'oidc', issuerURL: target.issuerURL, signedIn: true, who: 'alice (idp.test)' });
    expect(await setup(mootWith({}), null).identity.viewOf({ kind: 'oidc', target })).toEqual({ mode: 'oidc', issuerURL: target.issuerURL, signedIn: false });
  });
});

describe('accessOf', () => {
  it('reads the oidc block, with its CA bundle trimmed', () => {
    expect(accessOf(JSON.parse(mootWith({ oidc })).items[0])).toEqual({ kind: 'oidc', target: { issuerURL: 'https://idp.test/dex', audience: 'door', caBundle: 'PEM' } });
  });
  it.each([
    ['no access', {}],
    ['tokenReview only', { tokenReview: true }],
  ])('keeps the Kubernetes token for %s', (_name, access) => {
    expect(accessOf(JSON.parse(mootWith(access)).items[0])).toEqual({ kind: 'kubernetes' });
  });
  it.each([
    ['an oidc block without an audience', { oidc: { issuerURL: 'https://idp.test' } }],
    ['an oidc block without an issuer', { oidc: { audience: 'door' } }],
    ['non-text values', { oidc: { issuerURL: 3, audience: ['x'] } }],
    ['an empty oidc block', { oidc: {} }],
  ])('blocks, and never falls back to the Kubernetes token, for %s', (_name, access) => {
    expect(accessOf(JSON.parse(mootWith(access)).items[0])).toMatchObject({ kind: 'blocked' });
  });
  it('keeps the Kubernetes token for something that is not a Moot', () => {
    expect(accessOf(undefined)).toEqual({ kind: 'kubernetes' });
    expect(accessOf({})).toEqual({ kind: 'kubernetes' });
  });
});

describe('CrewIdentity', () => {
  it('stops with "the Moot is being created" while the namespace has no Moot, and asks for no sign-in', async () => {
    for (const call of [
      (i: CrewIdentity) => i.accessFor('team-a', 'demo'),
      (i: CrewIdentity) => i.view('team-a', 'demo'),
      (i: CrewIdentity) => i.bearer('team-a', 'demo'),
      (i: CrewIdentity) => i.signIn('team-a', 'demo'),
    ]) {
      const { identity, sessions, api } = setup(new KubeError('moots not served', 404));
      api.responses.push(new KubeError('moots not found', 404));
      await expect(call(identity)).rejects.toBeInstanceOf(MootBeingCreatedError);
      expect(sessions.sessionFor).not.toHaveBeenCalled();
      expect(sessions.signIn).not.toHaveBeenCalled();
    }
  });

  it('chooses the bearer by the crew access mode: the ID token for oidc, nothing for tokenReview', async () => {
    const a = setup(mootWith({ oidc }));
    expect(await a.identity.bearer('team-a', 'demo')).toBe('id-token');
    expect(a.sessions.sessionFor).toHaveBeenCalledWith({ issuerURL: 'https://idp.test/dex', audience: 'door', caBundle: 'PEM' }, 'crewforge');
    const b = setup(mootWith({ tokenReview: true }));
    expect(await b.identity.bearer('team-a', 'demo')).toBeUndefined();
    expect(b.sessions.sessionFor).not.toHaveBeenCalled();
  });

  it('asks to sign in when the crew needs a sign-in and there is none', async () => {
    const { identity } = setup(mootWith({ oidc }), null);
    await expect(identity.bearer('team-a', 'demo')).rejects.toBeInstanceOf(SignInRequiredError);
  });

  it('says where the sign-in stands, without the token', async () => {
    expect(await setup(mootWith({ oidc })).identity.view('team-a', 'demo')).toEqual({ mode: 'oidc', issuerURL: 'https://idp.test/dex', signedIn: true, who: 'alice (idp.test)' });
    expect(await setup(mootWith({ oidc }), null).identity.view('team-a', 'demo')).toMatchObject({ mode: 'oidc', signedIn: false });
    expect(await setup(mootWith({})).identity.view('team-a', 'demo')).toEqual({ mode: 'kubernetes' });
  });

  it('signs in only for a crew that signs people in', async () => {
    const a = setup(mootWith({ oidc }));
    await a.identity.signIn('team-a', 'demo');
    expect(a.sessions.signIn).toHaveBeenCalledOnce();
    const b = setup(mootWith({}));
    await b.identity.signIn('team-a', 'demo');
    expect(b.sessions.signIn).not.toHaveBeenCalled();
  });

  it('reads the Moot once for a while, then again so a changed access block is noticed', async () => {
    const a = setup(mootWith({ oidc }));
    a.api.responses.push(mootWith({}));
    expect((await a.identity.accessFor('team-a', 'demo')).kind).toBe('oidc');
    expect((await a.identity.accessFor('team-a', 'demo')).kind).toBe('oidc');
    expect(a.api.calls).toHaveLength(1);
    a.advance(31_000);
    expect((await a.identity.accessFor('team-a', 'demo')).kind).toBe('kubernetes');
  });

  it('sends no token for a blocked crew, and says why', async () => {
    const a = setup(mootWith({ oidc: { issuerURL: 'https://idp.test' } }));
    await expect(a.identity.bearer('team-a', 'demo')).rejects.toThrow('will not send your Kubernetes token');
    expect(await a.identity.view('team-a', 'demo')).toMatchObject({ mode: 'blocked', reason: expect.stringContaining('issuerURL and an audience') });
    await expect(a.identity.signIn('team-a', 'demo')).rejects.toThrow('audience');
    expect(a.sessions.sessionFor).not.toHaveBeenCalled();
  });

  it('passes the crew and the cancel signal to the sign-in', async () => {
    const a = setup(mootWith({ oidc }));
    const signal = new AbortController().signal;
    await a.identity.signIn('team-a', 'demo', signal);
    expect(a.sessions.signIn).toHaveBeenCalledWith(expect.anything(), 'crewforge', 'team-a/demo', signal);
  });

  it('uses the Kubernetes token only when the Moot is definitely not there or may not be read, and fails closed on any other failure', async () => {
    const a = setup(new KubeError('forbidden', 403));
    expect(await a.identity.accessFor('team-a', 'demo')).toEqual({ kind: 'kubernetes' });
    const c = setup(new KubeError('down', 500));
    await expect(c.identity.accessFor('team-a', 'demo')).rejects.toThrow('down');
    await expect(c.identity.bearer('team-a', 'demo')).rejects.toBeDefined();
    const b = setup(mootWith({ oidc }));
    await b.identity.accessFor('team-a', 'demo');
    b.api.responses.push(new KubeError('down', 500));
    b.advance(31_000);
    expect((await b.identity.accessFor('team-a', 'demo')).kind).toBe('oidc');
    b.api.responses.push(new KubeError('forbidden', 403));
    b.advance(31_000);
    expect((await b.identity.accessFor('team-a', 'demo')).kind).toBe('oidc');
  });

  it('passes on the provider session changes to a listener', () => {
    const a = setup(mootWith({}));
    const dispose = vi.fn();
    expect(() => a.identity.onDidChange(() => undefined).dispose()).not.toThrow();
    const listening = new CrewIdentity(a.api, { ...a.sessions, onDidChangeSessions: () => ({ dispose }) }, () => 'crewforge');
    listening.onDidChange(() => undefined).dispose();
    expect(dispose).toHaveBeenCalled();
  });

  it('gives the gateway client the bearer for an access it already read, and reads no Moot itself', async () => {
    const a = setup(mootWith({ oidc }));
    const source = bearerSourceFor(a.identity, 'demo');
    expect(await source.bearer(accessOf(JSON.parse(mootWith({ oidc })).items[0]))).toBe('id-token');
    expect(await source.bearer({ kind: 'kubernetes' })).toBeUndefined();
    await expect(source.bearer({ kind: 'blocked', reason: 'no audience' })).rejects.toThrow('no audience');
    expect(a.api.calls).toHaveLength(0);
  });

  it('puts no token in the sign-in error message', () => {
    const err = new SignInRequiredError('demo', 'https://idp.test/dex');
    expect(err.message).not.toContain('id-token');
    expect(err.message).toContain('https://idp.test/dex');
  });
});
