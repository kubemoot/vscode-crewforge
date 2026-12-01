import { describe, expect, it, vi } from 'vitest';
import { accessOf, bearerSourceFor, CrewIdentity } from '../src/identity/crewIdentity';
import { SignInRequiredError } from '../src/identity/errors';
import { KubeError } from '../src/k8s/request';
import { FakeTransport } from './fakes';

const crewWith = (access: unknown) => JSON.stringify({ spec: { discussion: { access } } });
const oidc = { issuerURL: 'https://idp.test/dex', audience: 'door', usernameClaim: 'sub', caBundle: ' PEM ' };
const session = { accessToken: 'id-token', account: { label: 'alice (idp.test)' } };

function setup(crew: string | Error, found: typeof session | null = session) {
  const api = new FakeTransport();
  api.responses.push(crew);
  const sessions = { sessionFor: vi.fn(() => Promise.resolve(found ?? undefined)), signIn: vi.fn(() => Promise.resolve(session)) };
  let now = 0;
  return { api, sessions, advance: (ms: number) => (now += ms), identity: new CrewIdentity(api, sessions, () => 'crewforge', () => now) };
}

describe('accessOf', () => {
  it('reads the oidc block, with its CA bundle trimmed', () => {
    expect(accessOf(JSON.parse(crewWith({ oidc })))).toEqual({ kind: 'oidc', target: { issuerURL: 'https://idp.test/dex', audience: 'door', caBundle: 'PEM' } });
  });
  it.each([
    ['no access', {}],
    ['tokenReview only', { tokenReview: true }],
  ])('keeps the Kubernetes token for %s', (_name, access) => {
    expect(accessOf(JSON.parse(crewWith(access)))).toEqual({ kind: 'kubernetes' });
  });
  it.each([
    ['an oidc block without an audience', { oidc: { issuerURL: 'https://idp.test' } }],
    ['an oidc block without an issuer', { oidc: { audience: 'door' } }],
    ['non-text values', { oidc: { issuerURL: 3, audience: ['x'] } }],
    ['an empty oidc block', { oidc: {} }],
  ])('blocks, and never falls back to the Kubernetes token, for %s', (_name, access) => {
    expect(accessOf(JSON.parse(crewWith(access)))).toMatchObject({ kind: 'blocked' });
  });
  it('keeps the Kubernetes token for something that is not a Crew', () => {
    expect(accessOf(undefined)).toEqual({ kind: 'kubernetes' });
    expect(accessOf({})).toEqual({ kind: 'kubernetes' });
  });
});

describe('CrewIdentity', () => {
  it('chooses the bearer by the crew access mode: the ID token for oidc, nothing for tokenReview', async () => {
    const a = setup(crewWith({ oidc }));
    expect(await a.identity.bearer('team-a', 'demo')).toBe('id-token');
    expect(a.sessions.sessionFor).toHaveBeenCalledWith({ issuerURL: 'https://idp.test/dex', audience: 'door', caBundle: 'PEM' }, 'crewforge');
    const b = setup(crewWith({ tokenReview: true }));
    expect(await b.identity.bearer('team-a', 'demo')).toBeUndefined();
    expect(b.sessions.sessionFor).not.toHaveBeenCalled();
  });

  it('asks to sign in when the crew needs a sign-in and there is none', async () => {
    const { identity } = setup(crewWith({ oidc }), null);
    await expect(identity.bearer('team-a', 'demo')).rejects.toBeInstanceOf(SignInRequiredError);
  });

  it('says where the sign-in stands, without the token', async () => {
    expect(await setup(crewWith({ oidc })).identity.view('team-a', 'demo')).toEqual({ mode: 'oidc', issuerURL: 'https://idp.test/dex', signedIn: true, who: 'alice (idp.test)' });
    expect(await setup(crewWith({ oidc }), null).identity.view('team-a', 'demo')).toMatchObject({ mode: 'oidc', signedIn: false });
    expect(await setup(crewWith({})).identity.view('team-a', 'demo')).toEqual({ mode: 'kubernetes' });
  });

  it('signs in only for a crew that signs people in', async () => {
    const a = setup(crewWith({ oidc }));
    await a.identity.signIn('team-a', 'demo');
    expect(a.sessions.signIn).toHaveBeenCalledOnce();
    const b = setup(crewWith({}));
    await b.identity.signIn('team-a', 'demo');
    expect(b.sessions.signIn).not.toHaveBeenCalled();
  });

  it('reads the Crew once for a while, then again so a changed access block is noticed', async () => {
    const a = setup(crewWith({ oidc }));
    a.api.responses.push(crewWith({}));
    expect((await a.identity.accessFor('team-a', 'demo')).kind).toBe('oidc');
    expect((await a.identity.accessFor('team-a', 'demo')).kind).toBe('oidc');
    expect(a.api.calls).toHaveLength(1);
    a.advance(31_000);
    expect((await a.identity.accessFor('team-a', 'demo')).kind).toBe('kubernetes');
  });

  it('sends no token for a blocked crew, and says why', async () => {
    const a = setup(crewWith({ oidc: { issuerURL: 'https://idp.test' } }));
    await expect(a.identity.bearer('team-a', 'demo')).rejects.toThrow('will not send your Kubernetes token');
    await expect(a.identity.view('team-a', 'demo')).rejects.toThrow('issuerURL and an audience');
    await expect(a.identity.signIn('team-a', 'demo')).rejects.toThrow('audience');
    expect(a.sessions.sessionFor).not.toHaveBeenCalled();
  });

  it('passes the crew and the cancel signal to the sign-in', async () => {
    const a = setup(crewWith({ oidc }));
    const signal = new AbortController().signal;
    await a.identity.signIn('team-a', 'demo', signal);
    expect(a.sessions.signIn).toHaveBeenCalledWith(expect.anything(), 'crewforge', 'team-a/demo', signal);
  });

  it('uses the Kubernetes token only when the Crew definitely cannot be read, and fails closed on any other failure', async () => {
    const a = setup(new KubeError('forbidden', 403));
    expect(await a.identity.accessFor('team-a', 'demo')).toEqual({ kind: 'kubernetes' });
    const c = setup(new KubeError('down', 500));
    await expect(c.identity.accessFor('team-a', 'demo')).rejects.toThrow('down');
    await expect(c.identity.bearer('team-a', 'demo')).rejects.toBeDefined();
    const b = setup(crewWith({ oidc }));
    await b.identity.accessFor('team-a', 'demo');
    b.api.responses.push(new KubeError('down', 500));
    b.advance(31_000);
    expect((await b.identity.accessFor('team-a', 'demo')).kind).toBe('oidc');
    b.api.responses.push(new KubeError('forbidden', 403));
    b.advance(31_000);
    expect((await b.identity.accessFor('team-a', 'demo')).kind).toBe('oidc');
  });

  it('passes on the provider session changes to a listener', () => {
    const a = setup(crewWith({}));
    const dispose = vi.fn();
    expect(() => a.identity.onDidChange(() => undefined).dispose()).not.toThrow();
    const listening = new CrewIdentity(a.api, { ...a.sessions, onDidChangeSessions: () => ({ dispose }) }, () => 'crewforge');
    listening.onDidChange(() => undefined).dispose();
    expect(dispose).toHaveBeenCalled();
  });

  it('gives the gateway client the bearer and the issuer of the crew, per access mode', async () => {
    const oidcSource = bearerSourceFor(setup(crewWith({ oidc })).identity, 'team-a', 'demo');
    expect(await oidcSource.bearer()).toBe('id-token');
    expect(await oidcSource.issuer()).toBe('https://idp.test/dex');
    const kube = bearerSourceFor(setup(crewWith({})).identity, 'team-a', 'demo');
    expect(await kube.bearer()).toBeUndefined();
    expect(await kube.issuer()).toBeUndefined();
  });

  it('puts no token in the sign-in error message', () => {
    const err = new SignInRequiredError('demo', 'https://idp.test/dex');
    expect(err.message).not.toContain('id-token');
    expect(err.message).toContain('https://idp.test/dex');
  });
});
