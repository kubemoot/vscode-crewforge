import * as vscode from 'vscode';
import { TOKEN_SETTING } from './memory/serviceAccounts';

/**
 * Opens the Settings editor on the ServiceAccount setting where it can be edited. The setting is machine scoped, so on a remote
 * host (WSL, SSH, a container) it is only on the Remote tab: that tab is opened first, and the id search then stays on it.
 */
export async function openTokenSetting(): Promise<void> {
  if (vscode.env.remoteName) await Promise.resolve(vscode.commands.executeCommand('workbench.action.openRemoteSettings')).catch(() => undefined);
  await vscode.commands.executeCommand('workbench.action.openSettings', `@id:${TOKEN_SETTING}`);
}
