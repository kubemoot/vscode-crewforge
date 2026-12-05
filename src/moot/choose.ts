import * as vscode from 'vscode';
import { namespaceScope, type Connection } from '../connection';
import { listCrewsEach, type CrewSummary } from '../k8s/crews';
import { groupByNamespace, type NamespaceGroup } from '../views/treeModel';
import { NAMES_URL, nameProblem } from '../k8s/paths';
import { listMoots, mootsServed, mootState, NO_MOOTS } from '../k8s/moot';
import { said } from '../views/said';

/** The pick that makes a new Moot instead of choosing one. */
export const NEW_MOOT = 'New Moot...';

/**
 * Where a crew can go: each Moot the account may view, and each space that holds crews and has no Moot object yet (the Moots view
 * lists those too), by name and sorted; none when neither can be read.
 */
async function targets(connection: Connection): Promise<NamespaceGroup[]> {
  const moots = await listMoots(connection.client, []);
  const crews = await listCrewsEach(connection.client, namespaceScope(connection)).then((l) => l.crews).catch((): CrewSummary[] => []);
  const label = (g: NamespaceGroup): string => g.moot?.name ?? g.namespace;
  return groupByNamespace(crews, moots).sort((a, b) => label(a).localeCompare(label(b)));
}

/** What a pick says after the name: how the Moot stands and its space when that is another name, or that the Moot object is not made yet. */
function pickDescription(g: NamespaceGroup): string {
  if (!g.moot) return 'no Moot made yet';
  return [mootState(g.moot), g.namespace === g.moot.name ? '' : g.namespace].filter(Boolean).join(' · ');
}

/** Asks for the name of a Moot (a valid Kubernetes name); undefined when cancelled. */
export async function askMootName(preset?: string, context?: string): Promise<string | undefined> {
  const value = await vscode.window.showInputBox({
    title: context ? `New Moot in ${context}` : 'Name of the Moot',
    prompt: `The name of the Moot: a valid Kubernetes name, which cannot be changed later. Rules: ${NAMES_URL} (also linked on a Moot's page).`,
    value: preset,
    // Nothing typed yet is not an error: the problem shows as the person types a name that cannot be one.
    validateInput: (v) => (v.trim() === '' ? undefined : nameProblem('Moot name', v.trim())),
  });
  return value?.trim() || undefined;
}

/**
 * Asks which Moot a crew goes to: the Moots the account may view, by name, then New Moot.... The Moot `current` names (the
 * one Redeploy uses, by its name or its namespace) comes first; New Moot... runs the one New Moot flow and asks to deploy again. Returns the
 * Moot's namespace (its status.namespace).
 */
export async function chooseMoot(connection: Connection, title: string, current?: string): Promise<string | undefined> {
  const groups = await targets(connection);
  const items = groups.map((g) => ({ label: g.moot?.name ?? g.namespace, description: pickDescription(g), namespace: g.namespace as string | undefined }));
  const first = items.findIndex((i) => i.label === current || i.namespace === current);
  if (first > 0) items.unshift(...items.splice(first, 1));
  // A Kubemoot without the Moot resource cannot make one: New Moot is left out and the pick says why.
  const served = await mootsServed(connection.client);
  const offered = served ? [...items, { label: NEW_MOOT, description: 'make a Moot for this crew', namespace: undefined }] : items;
  const pick = await vscode.window.showQuickPick(offered, { title, placeHolder: served ? 'Deploy to which Moot?' : NO_MOOTS });
  if (!pick) return undefined;
  if (pick.namespace) return pick.namespace;
  await vscode.commands.executeCommand('crewforge.newMoot');
  said('Deploy again once the new Moot is Ready.');
  return undefined;
}
