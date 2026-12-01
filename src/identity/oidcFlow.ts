import * as oauth from 'oauth4webapi';
import { describeFailure, OidcError } from './errors';
import { providerFetch, type OidcFetch } from './fetch';
import { startLoopback, type Externalize, type Loopback } from './loopback';

/** What a crew's door says about its identity provider: the Crew's `spec.discussion.access.oidc`. */
export interface OidcTarget {
  issuerURL: string;
  /** The audience the door checks: the client id its tokens must be issued for. */
  audience: string;
  /** PEM of the certificate authority of a provider with a private one. */
  caBundle?: string;
}

/** What one sign-in leaves: the ID token the door accepts, and what renews it. */
export interface SignInTokens {
  idToken: string;
  refreshToken?: string;
  /** When the ID token expires, in milliseconds since the epoch. */
  expiresAt: number;
  /** A short name for the person, for the Accounts menu. */
  label: string;
  /** The audiences the ID token names. */
  audiences: string[];
}

/** The scopes every sign-in asks for. `groups` and `offline_access` let the door read groups and CrewForge renew the token. */
export const BASE_SCOPES = ['openid', 'profile', 'email', 'groups', 'offline_access'];

/**
 * The scopes for a sign-in. A client that is not the door's audience asks the provider (Dex's
 * cross-client scope) to put the door's audience in the token; a client that is the audience
 * needs nothing more.
 */
export function scopesFor(clientId: string, audiences: readonly string[]): string[] {
  const cross = audiences.filter((a) => a !== clientId).map((a) => `audience:server:client_id:${a}`);
  return [...BASE_SCOPES, ...cross];
}

/** What a sign-in needs from its surroundings; a test replaces each. */
export interface FlowDeps {
  /** Opens the authorization URL in the person's browser; resolves false when it could not. */
  openBrowser: (url: string) => PromiseLike<boolean>;
  now: () => number;
  fetchFor: (caBundle?: string) => OidcFetch;
  listen: (state: string, signal?: AbortSignal) => Promise<Loopback>;
}

export const realFlowDeps = (openBrowser: FlowDeps['openBrowser'], externalize?: Externalize): FlowDeps => ({
  openBrowser,
  now: Date.now,
  fetchFor: providerFetch,
  listen: (state, signal) => startLoopback(state, signal, undefined, externalize),
});

export class OidcFlow {
  constructor(private readonly deps: FlowDeps) {}

  /** Signs a person in with the authorization code flow and PKCE, returning to a loopback address. */
  async signIn(target: OidcTarget, clientId: string, signal?: AbortSignal): Promise<SignInTokens> {
    const server = await this.discover(target, signal);
    const state = oauth.generateRandomState();
    const nonce = oauth.generateRandomNonce();
    const verifier = oauth.generateRandomCodeVerifier();
    const loopback = await this.deps.listen(state, signal);
    try {
      const url = new URL(server.authorization_endpoint!);
      const query: Record<string, string> = {
        response_type: 'code',
        client_id: clientId,
        redirect_uri: loopback.redirectUri,
        scope: scopesFor(clientId, [target.audience]).join(' '),
        code_challenge: await oauth.calculatePKCECodeChallenge(verifier),
        code_challenge_method: 'S256',
        state,
        nonce,
      };
      for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);
      if (!(await this.deps.openBrowser(url.href))) throw new OidcError('CrewForge could not open your browser to sign in.');
      const returned = await loopback.callback;
      // The callback's own state was checked by the listener; the library checks it again and the provider's error response.
      const params = oauth.validateAuthResponse(server, { client_id: clientId }, returned, state);
      const response = await oauth.authorizationCodeGrantRequest(server, { client_id: clientId }, oauth.None(), params, loopback.redirectUri, verifier, this.options(target, signal));
      // The token names the door's audience, not this client's, when the provider issues it across clients, so it is checked against the audience.
      const result = await oauth.processAuthorizationCodeResponse(server, { client_id: target.audience }, response, { expectedNonce: nonce });
      return tokensOf(result, undefined, target.audience);
    } catch (err) {
      throw describeFailure(err, 'sign you in');
    } finally {
      loopback.close();
    }
  }

  /** Renews the ID token with the refresh token. The provider may rotate the refresh token. */
  async refresh(target: OidcTarget, clientId: string, refreshToken: string): Promise<SignInTokens> {
    const server = await this.discover(target);
    try {
      const response = await oauth.refreshTokenGrantRequest(server, { client_id: clientId }, oauth.None(), refreshToken, this.options(target));
      const result = await oauth.processRefreshTokenResponse(server, { client_id: target.audience }, response);
      return tokensOf(result, refreshToken, target.audience);
    } catch (err) {
      throw describeFailure(err, 'renew your sign-in');
    }
  }

  private options(target: OidcTarget, signal?: AbortSignal) {
    return { [oauth.customFetch]: this.deps.fetchFor(target.caBundle) as typeof fetch, ...(signal ? { signal } : {}) };
  }

  private async discover(target: OidcTarget, signal?: AbortSignal): Promise<oauth.AuthorizationServer> {
    const issuer = parseIssuer(target.issuerURL);
    let server: oauth.AuthorizationServer;
    try {
      const response = await oauth.discoveryRequest(issuer, this.options(target, signal));
      server = await oauth.processDiscoveryResponse(issuer, response);
    } catch (err) {
      throw describeFailure(err, `reach the identity provider at ${issuer.origin}`);
    }
    // A provider's own document must not lead the browser or the token request off HTTPS.
    for (const endpoint of [server.authorization_endpoint, server.token_endpoint]) {
      if (!endpoint || new URL(endpoint).protocol !== 'https:') throw new OidcError(`The identity provider at ${issuer.origin} names an endpoint that is not HTTPS, so CrewForge will not sign in there.`);
    }
    return server;
  }
}

/** The issuer as a URL, refused unless it is HTTPS: a sign-in over plain HTTP could be read or changed on the way. */
export function parseIssuer(value: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new OidcError('The crew names an identity provider URL that is not a valid URL.');
  }
  if (url.protocol !== 'https:' || url.username || url.password) throw new OidcError('The crew names an identity provider that is not an HTTPS URL, so CrewForge will not sign in there.');
  return url;
}

function tokensOf(response: oauth.TokenEndpointResponse, previous: string | undefined, audience: string): SignInTokens {
  const idToken = response.id_token;
  const claims = oauth.getValidatedIdTokenClaims(response);
  if (!idToken || !claims) throw new OidcError('The identity provider returned no ID token.');
  const audiences = [claims.aud].flat().filter((a): a is string => typeof a === 'string');
  // A token the door would refuse is never kept, and never sent anywhere.
  if (!audiences.includes(audience)) throw new OidcError('The identity provider did not issue a token for this crew\'s door. Ask the installer to let the CrewForge client name the door audience.');
  const label = [claims.email, claims.preferred_username, claims.name].find((v): v is string => typeof v === 'string' && v !== '') ?? claims.sub;
  return { idToken, refreshToken: response.refresh_token ?? previous, expiresAt: (claims.exp ?? 0) * 1000, audiences, label: String(label).slice(0, 64) };
}
