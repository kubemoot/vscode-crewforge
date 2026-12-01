import * as crypto from 'node:crypto';
import * as http from 'node:http';
import type { OidcFetch } from '../src/identity/fetch';
import type { FlowDeps } from '../src/identity/oidcFlow';
import { startLoopback, type Externalize } from '../src/identity/loopback';

export const ISSUER = 'https://idp.test/dex';

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');

/** An unsigned-looking JWT: the client does not check the signature of a token it got from the token endpoint over TLS. */
export function idTokenFor(claims: Record<string, unknown>): string {
  return `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64(claims)}.c2ln`;
}

/** What the fake provider saw, and what it answers. */
export interface FakeProvider {
  fetch: OidcFetch;
  /** Metadata fields to change in the discovery document. */
  metadata?: Record<string, unknown>;
  /** The authorization request the browser was sent to. */
  authorization?: URL;
  /** The token endpoint requests, as form fields. */
  tokenRequests: URLSearchParams[];
  /** Replaces the answer of the token endpoint. */
  tokenAnswer?: (form: URLSearchParams) => { status: number; body: unknown };
  /** The subject of the ID tokens. */
  claims: Record<string, unknown>;
  lifetimeSeconds: number;
}

export function fakeProvider(): FakeProvider {
  const provider: FakeProvider = {
    tokenRequests: [],
    claims: { sub: 'alice', email: 'alice@example.org' },
    lifetimeSeconds: 3600,
    fetch: async (url, options) => {
      const target = new URL(url);
      if (target.pathname.endsWith('/.well-known/openid-configuration')) {
        return json(200, {
          issuer: ISSUER,
          authorization_endpoint: `${ISSUER}/auth`,
          token_endpoint: `${ISSUER}/token`,
          jwks_uri: `${ISSUER}/keys`,
          response_types_supported: ['code'],
          subject_types_supported: ['public'],
          id_token_signing_alg_values_supported: ['RS256'],
          code_challenge_methods_supported: ['S256'],
          ...provider.metadata,
        });
      }
      if (target.pathname.endsWith('/token')) {
        const form = new URLSearchParams(String(options.body));
        provider.tokenRequests.push(form);
        const answer = provider.tokenAnswer?.(form) ?? { status: 200, body: tokens(provider, form) };
        return json(answer.status, answer.body);
      }
      return json(404, {});
    },
  };
  return provider;
}

function tokens(provider: FakeProvider, form: URLSearchParams) {
  const auth = provider.authorization;
  const exp = Math.floor(Date.now() / 1000) + provider.lifetimeSeconds;
  const cross = /audience:server:client_id:(\S+)/.exec(auth?.searchParams.get('scope') ?? '')?.[1];
  const claims = { iss: ISSUER, aud: cross ?? form.get('client_id'), iat: exp - 10, exp, ...(auth?.searchParams.get('nonce') ? { nonce: auth.searchParams.get('nonce') } : {}), ...provider.claims };
  return { access_token: 'opaque-access', token_type: 'Bearer', id_token: idTokenFor(claims), refresh_token: 'refresh-1', expires_in: provider.lifetimeSeconds };
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

/** The S256 challenge of a verifier. */
export const challengeOf = (verifier: string) => crypto.createHash('sha256').update(verifier).digest('base64url');

/** Sends the browser's redirect to the loopback address. Resolves with the HTTP status the loopback answered. */
export function visit(url: string, headers: Record<string, string> = {}): Promise<number> {
  return new Promise((resolve, reject) => {
    http.get(url, { headers }, (res) => {
      res.resume();
      res.on('end', () => resolve(res.statusCode ?? 0));
    }).on('error', reject);
  });
}

/**
 * Flow dependencies where the "browser" is the test: it records the authorization URL and,
 * unless told otherwise, returns to the redirect with the code and the state the request carried.
 */
export function fakeDeps(provider: FakeProvider, behaviour: { state?: (sent: string) => string; open?: boolean; timeoutMs?: number; externalize?: Externalize } = {}): FlowDeps & { opened: string[]; localUri?: string } {
  const opened: string[] = [];
  let localUri: string | undefined;
  const deps: FlowDeps & { opened: string[]; localUri?: string } = {
    opened,
    get localUri() {
      return localUri;
    },
    now: Date.now,
    fetchFor: () => provider.fetch,
    listen: (state, signal) =>
      startLoopback(state, signal, behaviour.timeoutMs, behaviour.externalize && ((local) => ((localUri = local), behaviour.externalize!(local)))),
    openBrowser: async (url) => {
      opened.push(url);
      if (behaviour.open === false) return false;
      const auth = new URL(url);
      provider.authorization = auth;
      const redirect = new URL(auth.searchParams.get('redirect_uri') ?? '');
      redirect.searchParams.set('code', 'the-code');
      redirect.searchParams.set('state', behaviour.state?.(auth.searchParams.get('state') ?? '') ?? (auth.searchParams.get('state') ?? ''));
      // A forwarded request reaches the listener's own port with the Host the browser used.
      const reach = localUri ? new URL(redirect.pathname + redirect.search, localUri) : redirect;
      void visit(reach.href, localUri ? { Host: redirect.host } : {}).catch(() => undefined);
      return true;
    },
  };
  return deps;
}
