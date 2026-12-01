import { crewPath } from '../k8s/paths';
import type { KubeTransport } from '../k8s/request';
import { KubeError } from '../k8s/request';
import { OidcError, SignInRequiredError } from './errors';
import type { OidcTarget } from './oidcFlow';

/** How a crew's door checks who is asking, as far as CrewForge needs to know. */
/** `blocked`: the Crew has an `oidc` block CrewForge cannot use, so it sends no token rather than fall back to the Kubernetes one. */
export type CrewAccess = { kind: 'kubernetes' } | { kind: 'oidc'; target: OidcTarget } | { kind: 'blocked'; reason: string };

/** The default client id of CrewForge at an identity provider; a public client with no secret. */
export const DEFAULT_CLIENT_ID = 'crewforge';

/**
 * Reads how a Crew checks who is asking: an `oidc` block with an issuer and an audience means
 * people sign in at that provider; anything else keeps the Kubernetes token CrewForge has always sent.
 */
export function accessOf(crew: unknown): CrewAccess {
  const oidc = oidcBlock(crew);
  if (oidc === undefined || oidc === null) return { kind: 'kubernetes' };
  const issuerURL = text(oidc.issuerURL);
  const audience = text(oidc.audience);
  if (!issuerURL || !audience) return { kind: 'blocked', reason: 'The Crew sets spec.discussion.access.oidc without both an issuerURL and an audience, so CrewForge cannot sign you in and will not send your Kubernetes token in its place.' };
  const caBundle = text(oidc?.caBundle);
  return { kind: 'oidc', target: { issuerURL, audience, ...(caBundle ? { caBundle } : {}) } };
}

function oidcBlock(crew: unknown): Record<string, unknown> | undefined {
  const access = (crew as { spec?: { discussion?: { access?: { oidc?: Record<string, unknown> } } } } | undefined)?.spec?.discussion?.access;
  return access?.oidc;
}

function text(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() !== '' ? v.trim() : undefined;
}

/** What the gateway client asks of a crew's sign-in: the bearer to send, and the provider it is from for a message. */
export function bearerSourceFor(identity: Pick<CrewIdentity, 'bearer' | 'accessFor'>, namespace: string, crew: string) {
  return {
    bearer: () => identity.bearer(namespace, crew),
    issuer: async () => {
      const access = await identity.accessFor(namespace, crew);
      return access.kind === 'oidc' ? access.target.issuerURL : undefined;
    },
  };
}

/** What a person's sign-in is, as far as the code that sends the token needs: no session can be read or made without it. */
export interface SignInSessions {
  sessionFor(target: OidcTarget, clientId: string): PromiseLike<{ accessToken: string; account: { label: string } } | undefined>;
  signIn(target: OidcTarget, clientId: string, crew: string, signal?: AbortSignal): PromiseLike<{ accessToken: string; account: { label: string } }>;
  /** Tells when a sign-in is made, renewed or ended, in this window or by the Accounts menu. */
  onDidChangeSessions?(listener: () => unknown): { dispose(): unknown };
}

/** Where a crew's sign-in stands, for the chat page. */
export type IdentityView = { mode: 'kubernetes' } | { mode: 'oidc'; issuerURL: string; signedIn: boolean; who?: string };

/** The Crew is read again after this long, so a changed `access` block is noticed without reopening the chat. */
const ACCESS_TTL_MS = 30_000;

/**
 * Who CrewForge is at one cluster's crews: reads each Crew's access block through the Kubernetes
 * API and, for a crew that signs people in at a provider, uses the person's ID token. The token
 * goes only to the crew's door, and the kubeconfig is still how CrewForge reaches the cluster.
 */
export class CrewIdentity {
  private readonly cache = new Map<string, { at: number; access: CrewAccess }>();

  constructor(
    private readonly api: KubeTransport,
    private readonly sessions: SignInSessions,
    private readonly clientId: () => string,
    private readonly now: () => number = Date.now,
  ) {}

  /** Calls `listener` whenever a sign-in changes, so a page can show that it ended. */
  onDidChange(listener: () => unknown): { dispose(): unknown } {
    return this.sessions.onDidChangeSessions?.(listener) ?? { dispose: () => undefined };
  }

  async accessFor(namespace: string, crew: string): Promise<CrewAccess> {
    const key = `${namespace}/${crew}`;
    const hit = this.cache.get(key);
    if (hit && this.now() - hit.at < ACCESS_TTL_MS) return hit.access;
    try {
      const access = accessOf(JSON.parse(await this.api.request('GET', crewPath(namespace, crew))));
      this.cache.set(key, { at: this.now(), access });
      return access;
    } catch (err) {
      // Only a definite "no get" or "not found" means today's Kubernetes token. Any other failure keeps what was last known, else stops: a crew that signs people in is never downgraded because a read failed.
      if (err instanceof KubeError && (err.status === 403 || err.status === 404)) return hit?.access ?? { kind: 'kubernetes' };
      if (hit) return hit.access;
      throw err;
    }
  }

  async view(namespace: string, crew: string): Promise<IdentityView> {
    const access = await this.accessFor(namespace, crew);
    if (access.kind === 'blocked') throw new OidcError(access.reason);
    if (access.kind !== 'oidc') return { mode: 'kubernetes' };
    const session = await this.sessions.sessionFor(access.target, this.clientId());
    return { mode: 'oidc', issuerURL: access.target.issuerURL, signedIn: session !== undefined, who: session?.account.label };
  }

  /**
   * The ID token to send as the bearer to a crew that signs people in, or undefined for a crew
   * that takes the Kubernetes token. Throws SignInRequiredError when there is no sign-in.
   */
  async bearer(namespace: string, crew: string): Promise<string | undefined> {
    const access = await this.accessFor(namespace, crew);
    if (access.kind === 'blocked') throw new OidcError(access.reason);
    if (access.kind !== 'oidc') return undefined;
    const session = await this.sessions.sessionFor(access.target, this.clientId());
    if (!session) throw new SignInRequiredError(crew, access.target.issuerURL);
    return session.accessToken;
  }

  /** Signs the person in at the crew's provider; a crew that takes the Kubernetes token has none to sign in at. */
  async signIn(namespace: string, crew: string, signal?: AbortSignal): Promise<void> {
    const access = await this.accessFor(namespace, crew);
    if (access.kind === 'blocked') throw new OidcError(access.reason);
    if (access.kind === 'oidc') await this.sessions.signIn(access.target, this.clientId(), `${namespace}/${crew}`, signal);
  }
}
