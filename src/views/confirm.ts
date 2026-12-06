import * as vscode from 'vscode';

/**
 * Answers for modal warnings, which no automated test can press: an integration test's own `vscode` is not the one this
 * extension holds, so it cannot replace the window's methods. Unset, the modal is shown.
 */
export const modalAnswers: { answer?: (message: string, detail: string | undefined, buttons: string[]) => string | undefined } = {};

/** A modal warning with its buttons, `detail` under it when there is some; the button picked, or undefined when it is dismissed. */
export async function askModal(message: string, detail: string | undefined, buttons: string[]): Promise<string | undefined> {
  if (modalAnswers.answer) return modalAnswers.answer(message, detail, buttons);
  return vscode.window.showWarningMessage(message, { modal: true, ...(detail ? { detail } : {}) }, ...buttons);
}

/** A modal warning, with `detail` under it when there is some; true only when the developer picks the action. */
export async function confirmModal(message: string, action: string, detail?: string): Promise<boolean> {
  return (await askModal(message, detail, [action])) === action;
}
