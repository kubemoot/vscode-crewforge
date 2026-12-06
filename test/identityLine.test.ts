import { describe, expect, it } from 'vitest';
import { identityLine, issuerHost } from '../src/identity/line';
import { mootIdentity } from '../src/identity/mootIdentity';

const oidcMoot = { spec: { door: { access: { oidc: { issuerURL: 'https://idp.test:5556/dex', audience: 'door' } } } } } as never;

describe('the identity line', () => {
  it('says who is signed in, and where, without repeating the host the account label already carries', () => {
    const view = { mode: 'oidc', issuerURL: 'https://idp.test:5556/dex', signedIn: true, who: 'alice (idp.test:5556)' } as const;
    expect(identityLine(view)).toEqual({ text: 'Signed in as alice at idp.test:5556', signIn: false });
    expect(identityLine({ ...view, who: 'alice@example.org' })?.text).toBe('Signed in as alice@example.org at idp.test:5556');
    expect(identityLine({ ...view, who: undefined })?.text).toBe('Signed in as your account at idp.test:5556');
  });

  it('says "Not signed in" with Sign In when the door signs people in and there is no session', () => {
    expect(identityLine({ mode: 'oidc', issuerURL: 'https://idp.test/dex', signedIn: false })).toEqual({ text: 'Not signed in', signIn: true });
  });

  it('says the kubeconfig user at a door that takes Kubernetes tokens', () => {
    expect(identityLine({ mode: 'kubernetes', user: 'kube-admin' })).toEqual({ text: 'Acting as your kubeconfig user kube-admin', signIn: false });
    expect(identityLine({ mode: 'kubernetes' })?.text).toBe('Acting as your kubeconfig user');
    expect(identityLine({ mode: 'kubernetes', serviceAccount: 'ns/ci' })?.text).toBe('Asking as the ServiceAccount ns/ci');
  });

  it('says why no token is sent when CrewForge cannot use the Moot sign-in, and has no line before it is read', () => {
    expect(identityLine({ mode: 'blocked', reason: 'The Moot sets oidc without an audience.' })).toEqual({ text: 'No token is sent: The Moot sets oidc without an audience.', signIn: false });
    expect(identityLine(undefined)).toBeUndefined();
  });

  it('takes the host of an issuer, or the text when it is no URL', () => {
    expect(issuerHost('https://idp.test:5556/dex')).toBe('idp.test:5556');
    expect(issuerHost('not a url')).toBe('not a url');
  });
});

describe('who a Moot page says CrewForge acts as', () => {
  it('asks the sign-in for a door that checks callers, and answers without one from the Moot and the kubeconfig', async () => {
    const asked: unknown[] = [];
    const identity = { viewOf: async (access: unknown) => (asked.push(access), { mode: 'kubernetes' as const }) };
    expect(await mootIdentity({ identity: identity as never, user: 'u' }, oidcMoot)).toEqual({ mode: 'kubernetes' });
    expect(asked).toHaveLength(1);
    expect(await mootIdentity({ user: 'kube-admin' }, undefined)).toEqual({ mode: 'kubernetes', user: 'kube-admin' });
    expect(await mootIdentity({}, undefined)).toEqual({ mode: 'kubernetes' });
    expect(await mootIdentity({}, oidcMoot)).toEqual({ mode: 'oidc', issuerURL: 'https://idp.test:5556/dex', signedIn: false });
    expect(await mootIdentity({}, { spec: { door: { access: { oidc: {} } } } } as never)).toMatchObject({ mode: 'blocked' });
  });
});
