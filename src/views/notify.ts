import * as vscode from 'vscode';
import { isConnectionProblem } from '../k8s/request';
import { errorDetail, errorText, SELECT_CONTEXT } from './errors';

const SHOW_OUTPUT = 'Show Output';

let output: Pick<vscode.OutputChannel, 'appendLine' | 'show'> | undefined;

/** The CrewForge output channel, where an error's whole text goes while its notification stays one line. */
export function useErrorOutput(channel: Pick<vscode.OutputChannel, 'appendLine' | 'show'> | undefined): void {
  output = channel;
}

const REDACTED = '[redacted]';

/** The shapes of a secret that can ride along in an error's text, each replaced by the same words. */
const SECRETS: [RegExp, string][] = [
  [/(authorization\s*[:=]\s*)[^\s,;"']+(\s+[^\s,;"']+)?/gi, `$1${REDACTED}`],
  [/\bbearer\s+[\w.~+/=-]+/gi, `Bearer ${REDACTED}`],
  [/\beyJ[\w-]+\.[\w-]+\.[\w-]*/g, REDACTED],
  [/(:\/\/)[^/\s@]*@/g, `$1${REDACTED}@`],
  [/\b((?:access_|id_|refresh_)?token|client_secret|password)=[^&\s"']+/gi, `$1=${REDACTED}`],
];

/** An error's text with its tokens, passwords and credentials taken out, for the output channel and the notification. */
export function redact(text: string): string {
  return SECRETS.reduce((out, [pattern, to]) => out.replace(pattern, to), text);
}

/** The first line of an error's text, which is all its notification says. */
export function oneLine(text: string): string {
  return text.split('\n')[0].trim();
}

/**
 * Shows an error as a one-line notification with Show Output, which opens the whole text in the output channel; one that means
 * the cluster could not be reached also offers Select Kubernetes Context. The returned promise settles once the notification is
 * shown, not when it is answered: the answer is handled when it comes.
 */
export function showError(err: unknown): Promise<void> {
  const text = errorText(err);
  output?.appendLine(`Error: ${redact(errorDetail(err))}`);
  const actions = [...(output ? [SHOW_OUTPUT] : []), ...(isConnectionProblem(err) ? [SELECT_CONTEXT.title] : [])];
  void Promise.resolve(vscode.window.showErrorMessage(`CrewForge: ${redact(oneLine(text))}`, ...actions)).then((choice) => {
    if (choice === SHOW_OUTPUT) output?.show();
    if (choice === SELECT_CONTEXT.title) void vscode.commands.executeCommand(SELECT_CONTEXT.command);
  });
  return Promise.resolve();
}
