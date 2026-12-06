import { MootDirectory, mootBeingCreated, type MootObject } from '../k8s/moot';
import type { KubeTransport } from '../k8s/request';
import { OidcError, SignInRequiredError } from './errors';
import type { OidcTarget } from './oidcFlow';

/** How a door checks who is asking, as far as CrewForge needs to know. */
/** `blocked`: the Moot has an `oidc` block CrewForge cannot use, so it sends no token rather than fall back to the Kubernetes one. */
export type CrewAccess = { kind: 'kubernetes'; /** The Moot lets people ask without a token. */ anonymous?: true } | { kind: 'oidc'; target: OidcTarget } | { kind: 'blocked'; reason: string };

/** The default client id of CrewForge at an identity provider; a public client with no secret. */
export const DEFAULT_CLIENT_ID = 'crewforge';

/**
 * Reads how a Moot's door checks who is asking: an `oidc` block in `spec.door.access` with an issuer
 * and an audience means people sign in at that provider; anything else, including a Moot this account may not read (the
 * door then takes Kubernetes tokens), keeps the Kubernetes token CrewForge has always sent.
 */
export function accessOf(moot: MootObject | undefined): CrewAccess {
  const oidc = moot?.spec?.door?.access?.oidc;
  if (oidc === undefined || oidc === null) return kubernetesAccess(moot);
  const issuerURL = text(oidc.issuerURL);
  const audience = text(oidc.audience);
  if (!issuerURL || !audience) return { kind: 'blocked', reason: 'The Moot sets spec.door.access.oidc without both an issuerURL and an audience, so CrewForge cannot sign you in and will not send your Kubernetes token in its place.' };
  const caBundle = text(oidc.caBundle);
  return { kind: 'oidc', target: { issuerURL, audience, ...(caBundle ? { caBundle } : {}) } };
}

/** A door that takes Kubernetes tokens, and whether it lets anyone ask unsigned. */
function kubernetesAccess(moot: MootObject | undefined): CrewAccess {
  return moot?.spec?.door?.access?.allowAnonymous === true ? { kind: 'kubernetes', anonymous: true } : { kind: 'kubernetes' };
}

function text(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() !== '' ? v.trim() : undefined;
}

/**
 * What the gateway client asks of a crew's sign-in: the bearer to send for the access the client
 * already read from the Moot. It never reads the Moot itself, so the token and the door it goes to
 * come from one answer.
 */
export function bearerSourceFor(identity: Pick<CrewIdentity, 'bearerFor'>, crew: string) {
  return { bearer: (access: CrewAccess) => identity.bearerFor(access, crew) };
}

/** What a person's sign-in is, as far as the code that sends the token needs: no session can be read or made without it. */
export interface SignInSessions {
  sessionFor(target: OidcTarget, clientId: string): PromiseLike<{ accessToken: string; account: { label: string } } | undefined>;
  signIn(target: OidcTarget, clientId: string, crew: string, signal?: AbortSignal): PromiseLike<{ accessToken: string; account: { label: string } }>;
  /** Tells when a sign-in is made, renewed or ended, in this window or by the Accounts menu. */
  onDidChangeSessions?(listener: () => unknown): { dispose(): unknown };
}

/** Which Kubernetes token CrewForge sends. */
export interface Credential {
  /** NAMESPACE/NAME of the ServiceAccount a token is minted for, when the setting names one. */
  serviceAccount?: string;
  /** The kubeconfig holds a bearer token. */
  token: boolean;
}

/** Where a crew's sign-in stands, for the chat page. */
export type IdentityView =
  /** `noToken`: the kubeconfig holds no bearer token (it signs in with a certificate), no ServiceAccount is set and the Moot does not let anyone ask unsigned, so the door has nothing to check. */
  | { mode: 'kubernetes'; user?: string; serviceAccount?: string; noToken?: true }
  | { mode: 'oidc'; issuerURL: string; signedIn: boolean; who?: string }
  | { mode: 'blocked'; reason: string };

/**
 * Who CrewForge is at one cluster's doors: reads the namespace's Moot through the Kubernetes API
 * and, for a door that signs people in, uses the person's ID token. The token goes only to the
 * door, and the kubeconfig is still how CrewForge reaches the cluster. A sign-in belongs to the
 * Moot's door audience, so one covers every crew of the Moot.
 */
export class CrewIdentity {
  constructor(
    api: KubeTransport,
    private readonly sessions: SignInSessions,
    private readonly clientId: () => string,
    now: () => number = Date.now,
    private readonly moots: MootDirectory = new MootDirectory(api, now),
    /** The user the kubeconfig's context names, which is who the Kubernetes token acts as. */
    private readonly user?: string,
    /** Which Kubernetes token CrewForge sends: one minted for the ServiceAccount setting, else the kubeconfig's when it has one. */
    private readonly credential: () => Promise<Credential> = async () => ({ token: true }),
  ) {}

  /** Calls `listener` whenever a sign-in changes, so a page can show that it ended. */
  onDidChange(listener: () => unknown): { dispose(): unknown } {
    return this.sessions.onDidChangeSessions?.(listener) ?? { dispose: () => undefined };
  }

  /**
   * How the door that answers for the crew checks callers: the Moot's `oidc` block, else the
   * Kubernetes token. A Moot this account may not read takes the Kubernetes token; a Moot that is
   * not there yet is "being created" and stops, as does any other failure to read it, so a door that
   * signs people in is never downgraded because a read failed.
   */
  async accessFor(namespace: string, _crew: string): Promise<CrewAccess> {
    const state = await this.moots.state(namespace);
    if (state.kind === 'creating') throw mootBeingCreated(namespace);
    return accessOf(state.kind === 'moot' ? state.moot : undefined);
  }

  async view(namespace: string, crew: string): Promise<IdentityView> {
    return this.viewOf(await this.accessFor(namespace, crew));
  }

  /** Who CrewForge acts as at a door that checks callers this way, for a page to say. Reads the session, never shows its token. */
  async viewOf(access: CrewAccess): Promise<IdentityView> {
    if (access.kind === 'blocked') return { mode: 'blocked', reason: access.reason };
    if (access.kind !== 'oidc') return this.kubernetesView(access);
    const session = await this.sessions.sessionFor(access.target, this.clientId());
    return { mode: 'oidc', issuerURL: access.target.issuerURL, signedIn: session !== undefined, who: session?.account.label };
  }

  /** The view of a door that takes Kubernetes tokens: who the token is, or that there is none to send. */
  private async kubernetesView(access: { anonymous?: true }): Promise<IdentityView> {
    const credential = await this.credential();
    if (credential.serviceAccount) return { mode: 'kubernetes', serviceAccount: credential.serviceAccount };
    const user = this.user ? { user: this.user } : {};
    return access.anonymous || credential.token ? { mode: 'kubernetes', ...user } : { mode: 'kubernetes', ...user, noToken: true };
  }

  /**
   * The ID token to send as the bearer to a crew that signs people in, or undefined for a crew
   * that takes the Kubernetes token. Throws SignInRequiredError when there is no sign-in.
   */
  async bearer(namespace: string, crew: string): Promise<string | undefined> {
    return this.bearerFor(await this.accessFor(namespace, crew), crew);
  }

  /** The same, for an access the caller already read, so no second read of the Moot can disagree with it. */
  async bearerFor(access: CrewAccess, crew: string): Promise<string | undefined> {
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
