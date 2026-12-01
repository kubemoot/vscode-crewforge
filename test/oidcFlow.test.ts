import { describe, expect, it } from 'vitest';
import { OidcError, redact } from '../src/identity/errors';
import { OidcFlow, parseIssuer, realFlowDeps, scopesFor } from '../src/identity/oidcFlow';
import { challengeOf, fakeDeps, fakeProvider, ISSUER } from './fakeProvider';

const target = { issuerURL: ISSUER, audience: 'kubemoot-door' };

describe('scopesFor', () => {
  it('asks the provider for the door audience through the cross-client scope', () => {
    expect(scopesFor('crewforge', ['kubemoot-door'])).toEqual(['openid', 'profile', 'email', 'groups', 'offline_access', 'audience:server:client_id:kubemoot-door']);
  });
  it('adds nothing when the client is the audience', () => {
    expect(scopesFor('kubemoot-door', ['kubemoot-door'])).not.toContain('audience:server:client_id:kubemoot-door');
  });
});

describe('parseIssuer', () => {
  it.each(['http://idp.test', 'ftp://idp.test', 'not a url', 'https://user:pw@idp.test'])('refuses %s', (value) => {
    expect(() => parseIssuer(value)).toThrow(OidcError);
  });
  it('accepts an https URL', () => {
    expect(parseIssuer('https://idp.test/dex').host).toBe('idp.test');
  });
});

describe('OidcFlow.signIn', () => {
  it('uses the authorization code flow with S256 PKCE, a state and a nonce, and a redirect on 127.0.0.1', async () => {
    const provider = fakeProvider();
    const deps = fakeDeps(provider);
    const tokens = await new OidcFlow(deps).signIn(target, 'crewforge');
    const auth = provider.authorization!;
    expect(auth.origin + auth.pathname).toBe(`${ISSUER}/auth`);
    expect(auth.searchParams.get('response_type')).toBe('code');
    expect(auth.searchParams.get('client_id')).toBe('crewforge');
    expect(auth.searchParams.get('code_challenge_method')).toBe('S256');
    expect(auth.searchParams.get('state')).toBeTruthy();
    expect(auth.searchParams.get('nonce')).toBeTruthy();
    expect(new URL(auth.searchParams.get('redirect_uri')!).hostname).toBe('127.0.0.1');
    expect(auth.searchParams.get('scope')).toContain('audience:server:client_id:kubemoot-door');
    expect(auth.searchParams.get('scope')).toContain('offline_access');
    const exchange = provider.tokenRequests[0];
    expect(exchange.get('grant_type')).toBe('authorization_code');
    expect(exchange.get('code')).toBe('the-code');
    expect(challengeOf(exchange.get('code_verifier')!)).toBe(auth.searchParams.get('code_challenge'));
    expect(exchange.get('client_secret')).toBeNull();
    expect(tokens.label).toBe('alice@example.org');
    expect(tokens.refreshToken).toBe('refresh-1');
    expect(tokens.expiresAt).toBeGreaterThan(Date.now());
  });

  it('never exchanges a code that came back with a wrong state', async () => {
    const provider = fakeProvider();
    const deps = fakeDeps(provider, { state: () => 'forged', timeoutMs: 300 });
    await expect(new OidcFlow(deps).signIn(target, 'crewforge')).rejects.toThrow('not finished in time');
    expect(provider.tokenRequests).toHaveLength(0);
  });

  it('refuses an ID token whose nonce is not the one it sent', async () => {
    const provider = fakeProvider();
    provider.claims = { sub: 'alice', nonce: 'someone-elses' };
    await expect(new OidcFlow(fakeDeps(provider)).signIn(target, 'crewforge')).rejects.toThrow(OidcError);
  });

  it('says when the browser could not be opened, and when the provider is not HTTPS', async () => {
    await expect(new OidcFlow(fakeDeps(fakeProvider(), { open: false })).signIn(target, 'crewforge')).rejects.toThrow('could not open your browser');
    await expect(new OidcFlow(fakeDeps(fakeProvider())).signIn({ ...target, issuerURL: 'http://idp.test' }, 'crewforge')).rejects.toThrow('not an HTTPS URL');
  });

  it('puts no token, code or provider text in an error', async () => {
    const provider = fakeProvider();
    provider.tokenAnswer = () => ({ status: 400, body: { error: 'invalid_grant', error_description: 'code the-code eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJhIn0.c2ln is bad' } });
    const err = await new OidcFlow(fakeDeps(provider)).signIn(target, 'crewforge').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(OidcError);
    const text = (err as Error).message;
    expect(text).toContain('invalid_grant');
    expect(text).not.toMatch(/the-code|eyJ|error_description/);
  });
});

describe('OidcFlow in a remote window', () => {
  /** What VS Code does in WSL: the port is forwarded to another one, and the browser uses localhost. */
  const forward = (port: number) => async (local: string) => `http://localhost:${port}${new URL(local).pathname}`;

  it('sends the forwarded redirect URI in the authorization request and in the token exchange', async () => {
    const provider = fakeProvider();
    const deps = fakeDeps(provider, { externalize: forward(61234) });
    await new OidcFlow(deps).signIn(target, 'crewforge');
    expect(deps.localUri).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/callback$/);
    expect(provider.authorization!.searchParams.get('redirect_uri')).toBe('http://localhost:61234/callback');
    expect(provider.tokenRequests[0].get('redirect_uri')).toBe('http://localhost:61234/callback');
  });

  it('sends the same redirect URI twice in a local window, where it is the loopback address itself', async () => {
    const provider = fakeProvider();
    await new OidcFlow(fakeDeps(provider)).signIn(target, 'crewforge');
    const sent = provider.authorization!.searchParams.get('redirect_uri')!;
    expect(sent).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/callback$/);
    expect(provider.tokenRequests[0].get('redirect_uri')).toBe(sent);
  });

  it('refuses a window that forwards the callback to anything but a loopback address, before opening a browser', async () => {
    const deps = fakeDeps(fakeProvider(), { externalize: async () => 'https://abc-1234.app.github.dev/callback' });
    await expect(new OidcFlow(deps).signIn(target, 'crewforge')).rejects.toThrow('forwarded loopback port');
    expect(deps.opened).toEqual([]);
  });
});

describe('realFlowDeps', () => {
  it('listens on a forwarded address when given one, and on the loopback itself when not', async () => {
    const local = realFlowDeps(async () => true);
    const a = await local.listen('s');
    expect(a.redirectUri).toBe(`http://127.0.0.1:${a.port}/callback`);
    a.close();
    const remote = realFlowDeps(async () => true, async () => 'http://localhost:61234/callback');
    const b = await remote.listen('s');
    expect(b.redirectUri).toBe('http://localhost:61234/callback');
    b.close();
    expect(typeof local.now()).toBe('number');
    expect(typeof local.fetchFor()).toBe('function');
  });
});

describe('OidcFlow failures', () => {
  it('says the provider could not be reached when discovery fails, naming its address and no response text', async () => {
    const provider = fakeProvider();
    const real = provider.fetch;
    provider.fetch = async (url, options) => (url.endsWith('/.well-known/openid-configuration') ? new Response('secret-body eyJhbGciOiJSUzI1NiJ9.eyJhIjoxfQ.c2ln', { status: 503 }) : real(url, options));
    const err = await new OidcFlow(fakeDeps(provider)).signIn(target, 'crewforge').catch((e: unknown) => e);
    expect((err as Error).message).toContain('could not reach the identity provider at https://idp.test');
    expect((err as Error).message).not.toMatch(/secret-body|eyJ/);
    await expect(new OidcFlow(fakeDeps(provider)).refresh(target, 'crewforge', 'r')).rejects.toThrow('could not reach the identity provider');
  });

  it('refuses a token response that carries no ID token', async () => {
    const provider = fakeProvider();
    provider.tokenAnswer = () => ({ status: 200, body: { access_token: 'a', token_type: 'Bearer', refresh_token: 'r' } });
    await expect(new OidcFlow(fakeDeps(provider)).signIn(target, 'crewforge')).rejects.toThrow(OidcError);
    await expect(new OidcFlow(fakeDeps(provider)).refresh(target, 'crewforge', 'r')).rejects.toThrow(OidcError);
  });
});

describe('OidcFlow trust', () => {
  it('keeps no token that does not name the door audience', async () => {
    const provider = fakeProvider();
    provider.claims = { sub: 'alice', aud: 'some-other-client' };
    const err = await new OidcFlow(fakeDeps(provider)).signIn(target, 'crewforge').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(OidcError);
    expect((err as Error).message).toMatch(/could not sign you in/);
  });

  it.each([['authorization_endpoint', 'http://idp.test/auth'], ['token_endpoint', 'http://idp.test/token']])('refuses a provider whose %s is not HTTPS, before any browser is opened', async (field, value) => {
    const provider = fakeProvider();
    provider.metadata = { [field]: value };
    const deps = fakeDeps(provider);
    await expect(new OidcFlow(deps).signIn(target, 'crewforge')).rejects.toThrow('not HTTPS');
    expect(deps.opened).toEqual([]);
  });

  it('stops when the sign-in is cancelled before the browser answers', async () => {
    const provider = fakeProvider();
    const controller = new AbortController();
    const deps = fakeDeps(provider, { open: true });
    const open = deps.openBrowser;
    deps.openBrowser = async () => {
      controller.abort();
      return true;
    };
    void open;
    await expect(new OidcFlow(deps).signIn(target, 'crewforge', controller.signal)).rejects.toThrow('cancelled');
    expect(provider.tokenRequests).toHaveLength(0);
  });
});

describe('OidcFlow.refresh', () => {
  it('renews with the refresh token and keeps it when the provider does not rotate it', async () => {
    const provider = fakeProvider();
    provider.tokenAnswer = () => {
      const exp = Math.floor(Date.now() / 1000) + 600;
      return { status: 200, body: { token_type: 'Bearer', access_token: 'a', id_token: `${Buffer.from('{"alg":"RS256"}').toString('base64url')}.${Buffer.from(JSON.stringify({ iss: ISSUER, aud: 'kubemoot-door', sub: 'alice', exp, iat: exp - 5 })).toString('base64url')}.c2ln` } };
    };
    const tokens = await new OidcFlow(fakeDeps(provider)).refresh(target, 'crewforge', 'refresh-0');
    expect(provider.tokenRequests[0].get('grant_type')).toBe('refresh_token');
    expect(provider.tokenRequests[0].get('refresh_token')).toBe('refresh-0');
    expect(tokens.refreshToken).toBe('refresh-0');
    expect(tokens.label).toBe('alice');
  });

  it('fails with the OAuth error code when the refresh token is refused', async () => {
    const provider = fakeProvider();
    provider.tokenAnswer = () => ({ status: 400, body: { error: 'invalid_grant' } });
    await expect(new OidcFlow(fakeDeps(provider)).refresh(target, 'crewforge', 'old')).rejects.toThrow('(invalid_grant)');
  });
});

describe('redact', () => {
  it('removes JWTs and secret query parameters', () => {
    const text = redact('bad eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJhIn0.c2ln at /cb?code=abc&state=xyz&other=1');
    expect(text).not.toMatch(/eyJ|abc|xyz/);
    expect(text).toContain('other=1');
  });
});
