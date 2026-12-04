import * as vscode from 'vscode';
import type { Connection } from '../connection';
import { nameProblem } from '../k8s/paths';
import { listMoots, mootState, type MootSummary } from '../k8s/moot';
import { said } from '../views/said';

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

/**
 * Asks which Moot a crew goes to: the Moots the account may view, by name, then New Moot.... The Moot `current` names (the
 * one Redeploy uses, by its name or its namespace) comes first; New Moot... runs the one New Moot flow and asks to deploy again. Returns the
 * Moot's namespace (its status.namespace).
 */
export async function chooseMoot(connection: Connection, title: string, current?: string): Promise<string | undefined> {
  const moots = await clusterMoots(connection);
  const items = moots.map((m) => ({ label: m.name, description: [mootState(m), m.namespace === m.name ? '' : m.namespace].filter(Boolean).join(' · '), moot: m as MootSummary | undefined }));
  const first = items.findIndex((i) => i.label === current || i.moot?.namespace === current);
  if (first > 0) items.unshift(...items.splice(first, 1));
  const pick = await vscode.window.showQuickPick([...items, { label: NEW_MOOT, description: 'make a Moot for this crew', moot: undefined }], { title, placeHolder: 'Deploy to which Moot?' });
  if (!pick) return undefined;
  if (pick.moot) return pick.moot.namespace;
  await vscode.commands.executeCommand('crewforge.newMoot');
  said('Deploy again once the new Moot is Ready.');
  return undefined;
}
