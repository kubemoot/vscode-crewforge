import * as vscode from 'vscode';
import { OidcAuthenticationProvider, PROVIDER_ID, PROVIDER_LABEL, type ApprovalRequest } from './authProvider';
import { OidcFlow, realFlowDeps } from './oidcFlow';
import { setProvider } from './runtime';
import { SessionStore } from './sessionStore';

/**
 * Registers CrewForge's sign-in provider, keeping tokens in SecretStorage, and the command that
 * signs out. The browser is opened with `vscode.env.openExternal`.
 */
export function registerIdentity(context: vscode.ExtensionContext): void {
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
  const choice = await vscode.window.showWarningMessage(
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
