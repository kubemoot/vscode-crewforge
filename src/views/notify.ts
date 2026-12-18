import * as vscode from 'vscode';
import { isConnectionProblem } from '../k8s/request';
import { redact } from '../redact';
import { errorDetail, errorText, SELECT_CONTEXT } from './errors';
import { COPY_REPORT, copyReport, failureOf, OPEN_ISSUE, openIssue } from './errorReport';

const SHOW_OUTPUT = 'Show Output';

let output: Pick<vscode.OutputChannel, 'appendLine' | 'show'> | undefined;

/** The CrewForge output channel, where an error's whole text goes while its notification stays one line. */
export function useErrorOutput(channel: Pick<vscode.OutputChannel, 'appendLine' | 'show'> | undefined): void {
  output = channel;
}

export { redact } from '../redact';

/** Writes a line to the CrewForge output channel, redacted: where kmoot's warnings and an error's whole text go instead of a notification. */
export function logOutput(line: string): void {
  output?.appendLine(redact(line));
}

/** Writes a line to an output channel, redacted: the one way a channel other than the CrewForge one gets a line. */
export function writeLine(channel: Pick<vscode.OutputChannel, 'appendLine'>, line: string): void {
  channel.appendLine(redact(line));
}

type Options = vscode.MessageOptions;

/** Redacts a message and the detail of a modal's options, the two texts a notification shows. */
function redactedArgs(message: string, rest: (string | Options)[]): [string, ...string[]] {
  const items = rest.map((item) => (typeof item === 'string' ? item : { ...item, ...(item.detail ? { detail: redact(item.detail) } : {}) }));
  return [redact(message), ...(items as unknown as string[])];
}

/** An error notification with its text redacted: where every error message of CrewForge is shown. */
export function showErrorText(message: string, ...rest: (string | Options)[]): Thenable<string | undefined> {
  return vscode.window.showErrorMessage(...redactedArgs(message, rest));
}

/** A warning notification with its text redacted: where every warning of CrewForge is shown. */
export function showWarningText(message: string, ...rest: (string | Options)[]): Thenable<string | undefined> {
  return vscode.window.showWarningMessage(...redactedArgs(message, rest));
}

/** Opens the CrewForge output channel. */
export function showOutput(): void {
  output?.show();
}

/** The first line of an error's text, which is all its notification says. */
export function oneLine(text: string): string {
  return text.split('\n')[0].trim();
}

/**
 * Shows an error as a one-line notification with Show Output, which opens the whole text in the output channel; one that means
 * the cluster could not be reached also offers Select Kubernetes Context. Every error offers Copy report (the message, a likely
 * reason and the versions CrewForge knows, with no token, kubeconfig content or Secret) and Open an issue on the CrewForge repository. The returned promise settles once the notification is
 * shown, not when it is answered: the answer is handled when it comes.
 */
export function showError(err: unknown): Promise<void> {
  const text = errorText(err);
  output?.appendLine(`Error: ${redact(errorDetail(err))}`);
  const actions = [...(output ? [SHOW_OUTPUT] : []), ...(isConnectionProblem(err) ? [SELECT_CONTEXT.title] : []), COPY_REPORT, OPEN_ISSUE];
  const failure = failureOf(err);
  void Promise.resolve(showErrorText(`CrewForge: ${oneLine(text)}`, ...actions)).then((choice) => {
    if (choice === SHOW_OUTPUT) output?.show();
    if (choice === SELECT_CONTEXT.title) void vscode.commands.executeCommand(SELECT_CONTEXT.command);
    if (choice === COPY_REPORT) void copyReport(failure);
    if (choice === OPEN_ISSUE) void openIssue(failure);
  });
  return Promise.resolve();
}
