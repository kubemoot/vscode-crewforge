import * as vscode from 'vscode';

/** How long a report stays in the status bar. */
export const SAID_MS = 8000;

/**
 * Reports progress or a result in the status bar instead of a notification: what the person just did worked, or is under way,
 * and nothing needs a decision. Notifications stay for what needs attention or offers an action.
 */
export function said(text: string): void {
  vscode.window.setStatusBarMessage(text, SAID_MS);
}
