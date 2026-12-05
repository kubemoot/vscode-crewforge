import * as crypto from 'node:crypto';
import * as vscode from 'vscode';
import { OidcError } from './errors';
import type { OidcFlow, OidcTarget, SignInTokens } from './oidcFlow';
import type { Approval, SessionStore, StoredSession } from './sessionStore';

/** The id of CrewForge's authentication provider, as the Accounts menu and `vscode.authentication` know it. */
export const PROVIDER_ID = 'crewforge-oidc';
export const PROVIDER_LABEL = 'CrewForge Crew Sign-in';

/** A token that ends within this long is renewed before it is used. */
const RENEW_BEFORE_MS = 60_000;
/** The answers of a provider that mean the refresh token is finished, as opposed to a provider that could not be reached. */
const ENDED = new Set(['invalid_grant', 'invalid_token', 'invalid_client', 'unauthorized_client']);

/** The scopes that name one session: the issuer, the client id and the door audience. */
export function scopesOf(issuerURL: string, clientId: string, door?: string): string[] {
  return [`issuer:${issuerURL}`, `client:${clientId}`, ...(door ? [`door:${door}`] : [])];
}

function scopeValue(scopes: readonly string[], name: string): string | undefined {
  const prefix = `${name}:`;
  return scopes.find((s) => s.startsWith(prefix))?.slice(prefix.length);
}

/** What the person is asked to approve before CrewForge asks a provider for a token on a crew's behalf. */
export interface ApprovalRequest {
  crew: string;
  issuerURL: string;
  audience: string;
  privateCA: boolean;
}

const sameApproval = (a: Approval, b: Approval) => a.issuerURL === b.issuerURL && a.audience === b.audience && (a.caBundle ?? '') === (b.caBundle ?? '');

/**
 * A VS Code authentication provider for the OpenID Connect providers crews name. The session's
 * `accessToken` is the person's ID token, the credential a crew's door checks; its tokens live in
 * SecretStorage. A Crew is data anyone with rights in a namespace can write, so CrewForge asks
 * for a token at a provider and audience only after the person approved that pair, and uses the
 * certificate authority approved with it, never one a later Crew names.
 */
export class OidcAuthenticationProvider implements vscode.AuthenticationProvider, vscode.Disposable {
  private readonly changes = new vscode.EventEmitter<vscode.AuthenticationProviderAuthenticationSessionsChangeEvent>();
  readonly onDidChangeSessions = this.changes.event;
  private readonly renewing = new Map<string, Promise<StoredSession | undefined>>();
  private readonly signingIn = new Map<string, Promise<StoredSession>>();
  private readonly cancel = new AbortController();

  constructor(
    private readonly store: SessionStore,
    private readonly flow: Pick<OidcFlow, 'signIn' | 'refresh'>,
    private readonly approve: (request: ApprovalRequest) => PromiseLike<boolean>,
    private readonly now: () => number = Date.now,
  ) {}

  dispose(): void {
    this.cancel.abort();
    this.changes.dispose();
  }

  async getSessions(scopes?: readonly string[]): Promise<vscode.AuthenticationSession[]> {
    const issuer = scopes && scopeValue(scopes, 'issuer');
    const clientId = scopes && scopeValue(scopes, 'client');
    const door = scopes && scopeValue(scopes, 'door');
    const all = await this.store.list();
    const wanted = all.filter((s) => (!issuer || s.issuerURL === issuer) && (!clientId || s.clientId === clientId) && (!door || s.audience === door));
    // A listing with no scopes (the Accounts menu) shows what is stored and calls no provider.
    const live = scopes ? await Promise.all(wanted.map((s) => this.fresh(s))) : wanted;
    return live.filter((s): s is StoredSession => s !== undefined).map(asSession);
  }

  /** The Accounts menu's way in: only for a provider and audience a crew's chat already asked the person to approve. */
  async createSession(scopes: readonly string[]): Promise<vscode.AuthenticationSession> {
    const issuerURL = scopeValue(scopes, 'issuer');
    const clientId = scopeValue(scopes, 'client');
    const door = scopeValue(scopes, 'door');
    const approved = issuerURL && door ? (await this.store.approvals()).find((a) => a.issuerURL === issuerURL && a.audience === door) : undefined;
    if (!clientId || !approved) throw new OidcError("Open a crew's chat and press Sign in: CrewForge asks you to approve the identity provider there first.");
    return asSession(await this.signInAt(approved, clientId));
  }

  async removeSession(sessionId: string): Promise<void> {
    const removed = await this.store.remove(sessionId);
    if (removed) this.changes.fire({ added: [], removed: [asSession(removed)], changed: [] });
  }

  /** The signed-in session for the approved provider and the door's audience, renewed when it is about to end; undefined when there is none. */
  async sessionFor(target: OidcTarget, clientId: string): Promise<vscode.AuthenticationSession | undefined> {
    if (!(await this.isApproved(target))) return undefined;
    return (await this.getSessions(scopesOf(target.issuerURL, clientId, target.audience)))[0];
  }

  /**
   * Signs the person in at the crew's provider, after they approved the provider and the door
   * audience for this crew. One sign-in at a time runs for a provider, client and audience.
   */
  async signIn(target: OidcTarget, clientId: string, crew: string, signal?: AbortSignal): Promise<vscode.AuthenticationSession> {
    await this.ensureApproved(target, crew);
    return asSession(await this.signInAt(target, clientId, signal));
  }

  /** Asks the person to approve the provider and audience a crew names, unless they did; throws when they do not. */
  async ensureApproved(target: OidcTarget, crew: string): Promise<void> {
    if (await this.isApproved(target)) return;
    const ok = await this.approve({ crew, issuerURL: target.issuerURL, audience: target.audience, privateCA: Boolean(target.caBundle) });
    if (!ok) throw new OidcError('The sign-in was not approved.');
    await this.store.approve({ issuerURL: target.issuerURL, audience: target.audience, ...(target.caBundle ? { caBundle: target.caBundle } : {}) });
  }

  private async isApproved(target: OidcTarget): Promise<boolean> {
    const wanted: Approval = { issuerURL: target.issuerURL, audience: target.audience, caBundle: target.caBundle };
    return (await this.store.approvals()).some((a) => sameApproval(a, wanted));
  }

  private signInAt(target: OidcTarget, clientId: string, signal?: AbortSignal): Promise<StoredSession> {
    const key = `${target.issuerURL}\n${clientId}\n${target.audience}`;
    const running = this.signingIn.get(key);
    if (running) return running;
    const any = AbortSignal.any([this.cancel.signal, ...(signal ? [signal] : [])]);
    const work = this.flow.signIn(target, clientId, any).then(async (tokens) => {
      const session = stored(tokens, target.issuerURL, clientId, target.audience);
      const replaced = await this.store.put(session);
      this.changes.fire({ added: [asSession(session)], removed: replaced ? [asSession(replaced)] : [], changed: [] });
      return session;
    });
    const settled = work.finally(() => this.signingIn.delete(key));
    this.signingIn.set(key, settled);
    return settled;
  }

  /** The session with a usable ID token: itself, or renewed; undefined when it cannot be renewed now. */
  private async fresh(session: StoredSession): Promise<StoredSession | undefined> {
    if (session.expiresAt - this.now() > RENEW_BEFORE_MS) return session;
    const running = this.renewing.get(session.id);
    if (running) return running;
    const work = this.renew(session).finally(() => this.renewing.delete(session.id));
    this.renewing.set(session.id, work);
    return work;
  }

  private async renew(session: StoredSession): Promise<StoredSession | undefined> {
    if (!session.refreshToken) return this.endSession(session);
    const approval = (await this.store.approvals()).find((a) => a.issuerURL === session.issuerURL && a.audience === session.audience);
    const target = { issuerURL: session.issuerURL, audience: session.audience, caBundle: approval?.caBundle };
    let tokens: SignInTokens;
    try {
      tokens = await this.flow.refresh(target, session.clientId, session.refreshToken);
    } catch (err) {
      // Only the provider saying the refresh token is finished ends the sign-in; an unreachable provider keeps it for the next try.
      return err instanceof OidcError && err.code && ENDED.has(err.code) ? this.endSession(session) : undefined;
    }
    const next = { ...stored(tokens, session.issuerURL, session.clientId, session.audience), id: session.id };
    if (!(await this.store.replaceIfPresent(next))) return undefined;
    this.changes.fire({ added: [], removed: [], changed: [asSession(next)] });
    return next;
  }

  private async endSession(session: StoredSession): Promise<undefined> {
    await this.removeSession(session.id);
    return undefined;
  }
}

function stored(tokens: SignInTokens, issuerURL: string, clientId: string, audience: string): StoredSession {
  return { id: crypto.randomUUID(), issuerURL, clientId, audience, idToken: tokens.idToken, refreshToken: tokens.refreshToken, expiresAt: tokens.expiresAt, label: tokens.label };
}

function asSession(s: StoredSession): vscode.AuthenticationSession {
  return {
    id: s.id,
    accessToken: s.idToken,
    account: { id: `${s.issuerURL}#${s.label}`, label: `${s.label} (${hostOf(s.issuerURL)})` },
    scopes: scopesOf(s.issuerURL, s.clientId, s.audience),
  };
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}
