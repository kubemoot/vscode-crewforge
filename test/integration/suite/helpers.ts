import * as path from 'node:path';
import * as vscode from 'vscode';
import type { CrewForgeApi } from '../../../src/extension';
import type { CrewNode } from '../../../src/views/crewTree';
import type { SourceNode } from '../../../src/views/sourceTree';

/** CrewForge, activated, as the integration tests see it. */
export async function crewforge(): Promise<CrewForgeApi> {
  const ext = vscode.extensions.getExtension<CrewForgeApi>('kubemoot.crewforge');
  if (!ext) throw new Error('CrewForge is not installed in this VS Code');
  return ext.activate();
}

/**
 * Waits until `check` returns a value, polling; fails after `ms` with what the last look
 * saw. The bound is a safety net: each check waits on a state, never on a time.
 */
export async function until<T>(what: string, check: () => T | undefined | Promise<T | undefined>, describe: () => unknown = () => undefined, ms = 30_000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const found = await check();
    if (found) return found;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}. Last seen: ${JSON.stringify(describe(), null, 2)}`);
    await new Promise((r) => setTimeout(r, 200));
  }
}

/** Waits until the page with `key` shows text containing every one of `words`. */
export async function pageShows(api: CrewForgeApi, key: string, words: string[]): Promise<string> {
  return until(
    `page ${key} to show ${words.join(', ')}`,
    () => {
      const shown = api.pages().find((p) => p.key === key)?.shown;
      return shown && words.every((w) => shown.includes(w)) ? shown : undefined;
    },
    () => api.pages(),
  );
}

/** The live crew node for `namespace/name` in Moots. */
export async function liveCrew(api: CrewForgeApi, namespace: string, name: string): Promise<Extract<CrewNode, { kind: 'crew' }>> {
  return until(`${namespace}/${name} in Moots`, () => api.crews.nodeFor(namespace, name), () => api.crews.known);
}

/** The Crew Sources node of the source whose folder ends with `folder`. */
export async function sourceNode(api: CrewForgeApi, folder: string): Promise<Extract<SourceNode, { kind: 'source' }>> {
  return until(
    `the source ${folder} in Crew Sources`,
    async () => (await api.sources.getChildren()).find((n): n is Extract<SourceNode, { kind: 'source' }> => n.kind === 'source' && n.entry.source.root.endsWith(folder)),
    () => api.sources.known.map((e) => e.source.root),
  );
}

/** Closes every editor, so each test starts from an empty window. */
export async function closeAll(): Promise<void> {
  await vscode.commands.executeCommand('workbench.action.closeAllEditors');
}

/**
 * Puts the fixture crew into Crew Sources the way a person does: the Add Crew page, with the
 * folder typed in, a search, and Add. Crew
 * Sources starts empty, so each suite that reads it calls this once; a second call adds nothing.
 */
export async function addFixtureSource(api: CrewForgeApi, workspace: string): Promise<void> {
  if ((await api.sources.getChildren()).some((n) => n.kind === 'source')) return;
  const folder = path.join(workspace, 'demo');
  await vscode.commands.executeCommand('crewforge.addExistingCrew');
  await pageShows(api, 'add-crew', ['Add an existing crew']);
  const field = (name: string, value: string) => api.press('add-crew', 'field', JSON.stringify({ field: name, value }));
  await field('folder', folder);
  await api.press('add-crew', 'search');
  await pageShows(api, 'add-crew', ['Add 1 crew']);
  await api.press('add-crew', 'add');
  await until('the fixture crew in Crew Sources', async () => (await api.sources.getChildren()).some((n) => n.kind === 'source') || undefined, () => api.sources.known.map((e) => e.source.root));
}

/** What a warning shown while a stub answered it said: its message, its options and its buttons. */
export interface ShownWarning {
  message: string;
  detail?: string;
  buttons: string[];
}

/**
 * Answers every warning or confirmation VS Code would show, as a person pressing the button `answer` would (undefined is Escape),
 * and records what each said. Call `restore` when the test is over.
 */
export function answerWarnings(answer: string | undefined): { shown: ShownWarning[]; restore: () => void } {
  const original = vscode.window.showWarningMessage;
  const shown: ShownWarning[] = [];
  const stub = (message: string, ...rest: unknown[]): Thenable<string | undefined> => {
    const options = typeof rest[0] === 'object' && rest[0] !== null ? (rest[0] as { detail?: string }) : {};
    const buttons = rest.filter((r): r is string => typeof r === 'string');
    shown.push({ message, detail: options.detail, buttons });
    return Promise.resolve(answer !== undefined && buttons.includes(answer) ? answer : undefined);
  };
  (vscode.window as { showWarningMessage: unknown }).showWarningMessage = stub;
  return { shown, restore: () => ((vscode.window as { showWarningMessage: unknown }).showWarningMessage = original) };
}
