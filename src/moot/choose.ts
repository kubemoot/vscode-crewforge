import * as vscode from 'vscode';
import type { Connection } from '../connection';
import { nameProblem } from '../k8s/paths';
import { listMoots, mootState, type MootSummary } from '../k8s/moot';
import { createMoot, patternProblem, waitForNamespace } from './newMoot';

/** The pick that makes a new Moot instead of choosing one. */
export const NEW_MOOT = 'New Moot...';

/** The Moots the account may view, by their own names; none when it may not list them. */
async function clusterMoots(connection: Connection): Promise<MootSummary[]> {
  const moots = await listMoots(connection.client, []).catch((): MootSummary[] => []);
  return [...moots].sort((a, b) => a.name.localeCompare(b.name));
}

/** Asks for the name of a Moot (a valid Kubernetes name); undefined when cancelled. */
export async function askMootName(preset?: string): Promise<string | undefined> {
  const value = await vscode.window.showInputBox({
    title: 'Name of the Moot',
    prompt: 'The name of the Moot: a valid Kubernetes name that exists on the cluster.',
    value: preset,
    validateInput: (v) => nameProblem('Moot name', v.trim()),
  });
  return value?.trim() || undefined;
}

/** Asks for the optional namespace pattern of a Moot: undefined for none (the install's default), null when cancelled. */
export async function askNamespacePattern(name: string): Promise<string | undefined | null> {
  const value = await vscode.window.showInputBox({
    title: 'Namespace pattern (optional)',
    prompt: `Names the Moot's own space in the cluster (spec.namespacePattern); the * stands for ${name}. Leave empty for the install's default, which is usually the Moot's name.`,
    placeHolder: '*',
    validateInput: (v) => patternProblem(v, name),
  });
  if (value === undefined) return null;
  return value.trim() || undefined;
}

/**
 * Asks for a name and an optional pattern, makes the Moot with the secure defaults, and waits for the operator to make its
 * namespace. Returns the Moot's namespace; undefined when cancelled.
 */
export async function promptNewMoot(connection: Connection, preset?: string): Promise<string | undefined> {
  const name = await askMootName(preset);
  if (!name) return undefined;
  const pattern = await askNamespacePattern(name);
  if (pattern === null) return undefined;
  const made = await createMoot(connection.client, name, pattern);
  const said = made.mootCreated ? `Created the Moot ${name}.` : `The Moot ${name} already exists; CrewForge left it as it is.`;
  void vscode.window.showInformationMessage(said);
  return vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `Waiting for the operator to set up the Moot ${name}...` }, () => waitForNamespace(connection.client, name));
}

/**
 * Asks which Moot a crew goes to: the Moots the account may view, by name, then New Moot.... The Moot `current` names (the
 * one Redeploy uses, by its name or its namespace) comes first; New Moot... offers `newName` as its starting name. Returns the
 * Moot's namespace (its status.namespace).
 */
export async function chooseMoot(connection: Connection, title: string, current?: string, newName?: string): Promise<string | undefined> {
  const moots = await clusterMoots(connection);
  const items = moots.map((m) => ({ label: m.name, description: [mootState(m), m.namespace === m.name ? '' : m.namespace].filter(Boolean).join(' · '), moot: m as MootSummary | undefined }));
  const first = items.findIndex((i) => i.label === current || i.moot?.namespace === current);
  if (first > 0) items.unshift(...items.splice(first, 1));
  const pick = await vscode.window.showQuickPick([...items, { label: NEW_MOOT, description: 'make a Moot for this crew', moot: undefined }], { title, placeHolder: 'Deploy to which Moot?' });
  if (!pick) return undefined;
  if (pick.moot) return pick.moot.namespace;
  return promptNewMoot(connection, newName ?? current);
}
