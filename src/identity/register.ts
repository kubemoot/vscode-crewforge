import * as vscode from 'vscode';
import { OidcAuthenticationProvider, PROVIDER_ID, PROVIDER_LABEL, scopesOf, type ApprovalRequest } from './authProvider';
import { accessOf } from './crewIdentity';
import { oidcClientId, type Connection } from '../connection';
import { listMoots, readMootByName } from '../k8s/moot';
import { OidcFlow, realFlowDeps } from './oidcFlow';
import { setProvider } from './runtime';
import { SessionStore } from './sessionStore';
import { showWarningText } from '../views/notify';

/**
 * Registers CrewForge's sign-in provider, keeping tokens in SecretStorage, and the command that
 * signs out. The browser is opened with `vscode.env.openExternal`.
 */
export function registerIdentity(context: vscode.ExtensionContext, connection: () => Connection): void {
  const flow = new OidcFlow(
    realFlowDeps(
      openInBrowser,
      // In a remote window (WSL, SSH, a container) VS Code forwards the port and says where the local browser reaches it.
      externalAddress,
    ),
  );
  const provider = new OidcAuthenticationProvider(new SessionStore(context.secrets), flow, confirmProvider);
  setProvider(provider);
  context.subscriptions.push(
    vscode.authentication.registerAuthenticationProvider(PROVIDER_ID, PROVIDER_LABEL, provider, { supportsMultipleAccounts: true }),
    vscode.commands.registerCommand('crewforge.signOut', () => signOut(provider)),
    vscode.commands.registerCommand('crewforge.signIn', (node?: { kind?: string; moot?: { name: string }; group?: { moot?: { name: string } } }) => signIn(provider, connection(), mootName(node))),
    provider,
    { dispose: () => setProvider(undefined) },
  );
}

/** Opens the provider's sign-in page in the person's browser; false when VS Code could not. */
export function openInBrowser(url: string): PromiseLike<boolean> {
  return vscode.env.openExternal(vscode.Uri.parse(url, true));
}

/** The address the person's browser reaches a local loopback URL at: the URL itself in a local window, the forwarded one in a remote window. */
export async function externalAddress(local: string): Promise<string> {
  return (await vscode.env.asExternalUri(vscode.Uri.parse(local))).toString();
}

/** Asks the person to approve a provider and audience a Crew names, before CrewForge asks that provider for a token for it. */
export async function confirmProvider(request: ApprovalRequest): Promise<boolean> {
  const choice = await showWarningText(
    `Sign in for crew ${request.crew}?`,
    {
      modal: true,
      detail: `The crew asks you to sign in at ${request.issuerURL} for the audience "${request.audience}"${request.privateCA ? ', trusting the certificate authority the crew supplies' : ''}. CrewForge will send the resulting token to this crew only. Approve only a provider you recognise.`,
    },
    APPROVE,
  );
  return choice === APPROVE;
}

const APPROVE = 'Approve and Sign In';

/** Asks which sign-in to end, when there are several, and removes it: the tokens leave SecretStorage. */
export async function signOut(provider: Pick<OidcAuthenticationProvider, 'getSessions' | 'removeSession'>): Promise<void> {
  const sessions = await provider.getSessions();
  if (sessions.length === 0) {
    void vscode.window.showInformationMessage('You are not signed in to any crew identity provider.');
    return;
  }
  const picked =
    sessions.length === 1
      ? sessions[0]
      : (await vscode.window.showQuickPick(sessions.map((s) => ({ label: s.account.label, session: s })), { placeHolder: 'Sign out of which identity provider?' }))?.session;
  if (!picked) return;
  await provider.removeSession(picked.id);
  void vscode.window.showInformationMessage(`Signed out ${picked.account.label}.`);
}

/** The name of the Moot a Moots view node or a Moot page stands for, when it stands for one. */
function mootName(node?: { kind?: string; moot?: { name: string }; group?: { moot?: { name: string } } }): string | undefined {
  return node?.kind === 'moot' ? node.moot?.name : node?.group?.moot?.name;
}

/** The Moot to sign in for: the one given, else the one the person picks from the cluster's Moots; undefined when there is none to pick. */
async function mootToSignInFor(connection: Connection, given?: string): Promise<string | undefined> {
  if (given) return given;
  const moots = await listMoots(connection.client, []);
  if (moots.length === 0) {
    void vscode.window.showInformationMessage(`There are no Moots in ${connection.context} to sign in for.`);
    return undefined;
  }
  return (await vscode.window.showQuickPick(moots.map((m) => ({ label: m.name, description: m.issuer ? `people sign in at ${m.issuer}` : 'Kubernetes tokens' })), { placeHolder: 'Sign in for which Moot?' }))?.label;
}

/**
 * Signs the person in at the identity provider a Moot's door trusts: after they approve the provider, through VS Code's own
 * authentication session for CrewForge's provider (the one flow, which also serves the chat page's Sign in).
 */
export async function signIn(provider: Pick<OidcAuthenticationProvider, 'ensureApproved'>, connection: Connection, given?: string): Promise<void> {
  const name = await mootToSignInFor(connection, given);
  if (!name) return;
  const access = accessOf(await readMootByName(connection.client, name));
  if (access.kind === 'blocked') throw new Error(access.reason);
  if (access.kind === 'kubernetes') {
    void vscode.window.showInformationMessage(`The Moot ${name} takes Kubernetes tokens: CrewForge acts as your kubeconfig user there, and there is nothing to sign in to.`);
    return;
  }
  await provider.ensureApproved(access.target, `Moot ${name}`);
  const session = await vscode.authentication.getSession(PROVIDER_ID, scopesOf(access.target.issuerURL, oidcClientId(), access.target.audience), { createIfNone: true });
  void vscode.window.showInformationMessage(`Signed in as ${session.account.label}.`);
}
