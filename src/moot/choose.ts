import * as vscode from 'vscode';
import type { Connection } from '../connection';
import { nameProblem } from '../k8s/paths';
import { listMoots, mootState, type MootSummary } from '../k8s/moot';
import { createMoot } from './newMoot';

/** The pick that makes a new Moot instead of choosing one. */
export const NEW_MOOT = 'New Moot...';

/** The Moots of the cluster, by namespace name; none when the account may not list them. */
async function clusterMoots(connection: Connection): Promise<MootSummary[]> {
  const moots = await listMoots(connection.client, []).catch((): MootSummary[] => []);
  return [...moots].sort((a, b) => a.namespace.localeCompare(b.namespace));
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

/** Asks for a name, makes the Moot there with the secure defaults, and returns the name; undefined when cancelled. */
export async function promptNewMoot(connection: Connection, preset?: string): Promise<string | undefined> {
  const name = await askMootName(preset);
  if (!name) return undefined;
  const made = await createMoot(connection.client, name);
  const said = made.mootCreated ? `Created the Moot ${name}.` : `The Moot ${name} already exists; CrewForge left it as it is.`;
  void vscode.window.showInformationMessage(said);
  return name;
}

/**
 * Asks which Moot a crew goes to: the cluster's Moots by name, then New Moot.... The Moot `current`
 * names (the one Redeploy uses) comes first; New Moot... offers `newName` as its starting name. Returns the Moot's name, which is its namespace's.
 */
export async function chooseMoot(connection: Connection, title: string, current?: string, newName?: string): Promise<string | undefined> {
  const moots = await clusterMoots(connection);
  const items = moots.map((m) => ({ label: m.namespace, description: mootState(m), moot: m as MootSummary | undefined }));
  const first = items.findIndex((i) => i.label === current);
  if (first > 0) items.unshift(...items.splice(first, 1));
  const pick = await vscode.window.showQuickPick([...items, { label: NEW_MOOT, description: 'make a Moot for this crew', moot: undefined }], { title, placeHolder: 'Deploy to which Moot?' });
  if (!pick) return undefined;
  if (pick.moot) return pick.label;
  return promptNewMoot(connection, newName ?? current);
}
