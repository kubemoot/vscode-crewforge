import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import type { FormAnswers, FormSpec } from '../create/formPage';
import type { DeployCommands } from '../deploy/commands';
import { crewNameProblem, DISPLAY_NAME_ANNOTATION, displayNameProblem } from '../crew/displayName';
import type { DeploymentNode, SourceNode, SourceTreeProvider } from '../views/sourceTree';
import { errorText } from '../views/errors';
import { refuseIfDirty, renameWithEdit } from './fsEdit';
import { setChartDisplayName, setCrewDisplayName } from './displayNameEdit';
import { renameCrewFiles } from './rename';
import { fitnessFolders, sourceTitle, type SourceEntry } from './service';
import { said } from '../views/said';
import { showErrorText, showWarningText } from '../views/notify';

export interface SourceActionDeps {
  sources: Pick<SourceTreeProvider, 'loadDeployments' | 'reload' | 'known'>;
  deploy: Pick<DeployCommands, 'removeDeployment'>;
  /** Merges annotations into a live Crew. */
  annotateCrew: (namespace: string, crew: string, annotations: Record<string, string>) => Promise<void>;
  /** Takes a source's folder off the Crew Sources list, once its files are gone. */
  forget?: (root: string) => Promise<void>;
  /** Shows a form page and resolves with its answers, or undefined when it is cancelled or closed. */
  askForm?: (spec: FormSpec) => Promise<FormAnswers | undefined>;
}

const UNDEPLOY_FIRST = 'Undeploy First';
const KEEP_DEPLOYED = 'Keep It Deployed';
const MOVE_TO_TRASH = 'Move to Trash';
const DELETE_PERMANENTLY = 'Delete Permanently';
const UNDEPLOY_THEN_RENAME = 'Undeploy, Then Rename';
const RENAME_ONLY = 'Rename Only';

/**
 * What a crew source's menu does to the source itself: Undeploy (remove a deployment,
 * through the channel it came by), Delete Files (the folder goes to the trash),
 * and Rename Crew (the chart, the Crew, and the names built on it). CrewForge removes
 * only Kubemoot objects and Helm releases of them; the operator cleans up the rest.
 */
const andMoving = (folders: string[]): string => (folders.length > 0 ? ` and moving ${folders.join(', ')}` : '');

export class SourceActions {
  constructor(private readonly deps: SourceActionDeps) {}

  /** Removes a deployment of the source: the one given, the only one, or the one the developer picks. */
  async undeploy(node?: SourceNode): Promise<void> {
    if (node?.kind === 'deployment') return this.deps.deploy.removeDeployment(node);
    const entry = await this.sourceFor(node, 'undeploy');
    if (!entry) return;
    const deployments = await this.deploymentsOf(entry);
    if (deployments.length === 0) {
      void vscode.window.showInformationMessage(`${label(entry)} is not deployed in this context.`);
      return;
    }
    const chosen = deployments.length > 1 ? await pickDeployment(entry, deployments) : deployments[0];
    if (chosen) await this.deps.deploy.removeDeployment(chosen);
  }

  /** Moves the source's folder to the trash after a confirmation that names it; a deployed crew is offered undeploy first. */
  async deleteSource(node?: SourceNode): Promise<void> {
    const entry = await this.sourceFor(node, 'delete');
    if (!entry) return;
    const refusal = this.deleteRefusal(entry);
    if (refusal) {
      void showErrorText(`CrewForge: ${refusal}`);
      return;
    }
    if (!(await this.offerUndeploy(entry, deletePrompt, UNDEPLOY_FIRST, KEEP_DEPLOYED))) return;
    const kept = await existing(outsideFitness(entry));
    const beside = kept.length ? ` The fitness folder beside it, ${kept.join(', ')}, stays.` : '';
    const detail = `The folder ${entry.source.root} and everything in it move to the trash.${beside} Nothing in the cluster changes.`;
    const answer = await showWarningText(`Delete the files of ${entry.source.label} in ${entry.source.root}?`, { modal: true, detail }, MOVE_TO_TRASH);
    if (answer !== MOVE_TO_TRASH) return;
    const done = await removeFolder(entry.source.root);
    if (done) await this.deps.forget?.(entry.source.root);
    await this.deps.sources.reload();
    if (done) said(done);
  }

  /**
   * The crew source a command acts on: the one the node belongs to (any node in Crew
   * Sources carries its source), or, with no node, the one the developer picks. Says so
   * when there is nothing to act on rather than doing nothing silently.
   */
  private async sourceFor(node: SourceNode | undefined, verb: string): Promise<SourceEntry | undefined> {
    if (node && 'entry' in node) return node.entry;
    const known = this.deps.sources.known;
    if (known.length === 0) {
      void vscode.window.showInformationMessage(`There is no crew source in this workspace to ${verb}.`);
      return undefined;
    }
    const items = known.map((entry) => ({ label: label(entry), description: entry.source.root, entry }));
    const choice = await vscode.window.showQuickPick(items, { placeHolder: `${verb[0].toUpperCase()}${verb.slice(1)} which crew source?` });
    return (choice as { entry?: SourceEntry } | undefined)?.entry;
  }

  /**
   * Renames a crew: its display name (the default, an annotation edit that needs no
   * redeploy), or its technical name (every object built on it, the heavier path).
   */
  async rename(node?: SourceNode): Promise<void> {
    const entry = await this.sourceFor(node, 'rename');
    if (!entry) return;
    if (!entry.crewName) {
      void vscode.window.showInformationMessage(`${label(entry)} declares no Crew to rename.`);
      return;
    }
    const crew = entry.crewName;
    const answers = await this.deps.askForm?.(renameForm(sourceTitle(entry), crew));
    if (!answers) return;
    await this.applyNames(entry, crew, String(answers.name).trim(), String(answers.display).trim());
  }

  /** Renames the Kubernetes name when it changed, then the display name when it differs from what the crew shows now. */
  private async applyNames(entry: SourceEntry, crew: string, to: string, display: string): Promise<void> {
    // A display name left as it was is not an edit: one that was the old Kubernetes name follows the rename by itself.
    const wantsDisplay = display !== sourceTitle(entry);
    if (to !== crew && !(await this.renameTechnical(entry, crew, to))) return;
    if (!wantsDisplay) return;
    const renamed = to === crew ? entry : (await this.deps.sources.reload()).find((n): n is Extract<SourceNode, { kind: 'source' }> => n.kind === 'source' && n.entry.crewName === to)?.entry;
    if (renamed?.crewName) await this.renameDisplay(renamed, renamed.crewName, display);
  }

  /**
   * Changes the display name: the Crew's annotation in its source file (and a chart's
   * Chart.yaml), and on each deployed copy, so it shows without a redeploy. A copy Flux
   * deploys takes it from git.
   */
  private async renameDisplay(entry: SourceEntry, crewName: string, value: string): Promise<void> {
    const crewFile = entry.rendered?.find((r) => r.manifest.kind === 'Crew' && r.manifest.metadata.name === crewName)?.file;
    if (!crewFile) {
      void showErrorText(`CrewForge cannot tell which file holds the Crew ${crewName}; add the annotation ${DISPLAY_NAME_ANNOTATION} to it by hand.`);
      return;
    }
    const files = [crewFile, ...chartFileOf(entry)];
    if (refuseIfDirty(files, 'changing the display name; it rewrites the file')) return;
    try {
      const changed = await writeDisplayName(entry, crewFile, value);
      const live = await this.annotateDeployed(entry, crewName, value);
      said(`Changed the display name of ${crewName} to "${value}" in ${changed.map((f) => path.basename(f)).join(' and ')}.${live}`);
    } catch (err) {
      void showErrorText(`CrewForge: changing the display name of ${crewName} failed: ${errorText(err)}`);
    } finally {
      await this.deps.sources.reload();
    }
  }

  /** Sets the display name on each deployed copy of the crew outside Flux; says where it shows now and where git deploys it. */
  private async annotateDeployed(entry: SourceEntry, crewName: string, value: string): Promise<string> {
    const deployments = await this.deploymentsOf(entry);
    const flux = deployments.filter((d) => d.deployment.channel === 'flux');
    const direct = deployments.filter((d) => d.deployment.channel !== 'flux');
    for (const d of direct) await this.deps.annotateCrew(d.deployment.namespace, crewName, { [DISPLAY_NAME_ANNOTATION]: value });
    const shown = direct.length ? ` The deployed crew in ${namespacesOf(direct)} shows it now, without a redeploy.` : '';
    const git = flux.length ? ` Flux deploys ${namespacesOf(flux)} from git: commit and push the change.` : '';
    return shown + git;
  }

  /**
   * Renames the crew in its source: the chart's name, the Crew, and every name built on
   * the crew's (its Agents, PromptModules, policy, fitness suites) and the references to
   * them; the folder too when it carries the crew's name. A display name that was the old
   * name becomes the new one. A deployed crew keeps its old name until it is undeployed,
   * so the developer is offered that first.
   */
  private async renameTechnical(entry: SourceEntry, from: string, to: string): Promise<boolean> {
    if (refuseIfDirty([entry.source.root, ...outsideFitness(entry)], 'renaming the crew; the rename rewrites its files')) return false;
    const prompt = (where: string) => renamePrompt(from, to, where);
    if (!(await this.offerUndeploy(entry, prompt, UNDEPLOY_THEN_RENAME, RENAME_ONLY))) return false;
    await this.applyRename(entry, from, to);
    return true;
  }

  /** Rewrites the files and moves the folder, saying what changed, or how far it got when something failed. */
  private async applyRename(entry: SourceEntry, from: string, to: string): Promise<void> {
    const changed: string[] = [];
    const agentFolders: string[] = [];
    try {
      await renameCrewFiles(entry.source.root, from, to, outsideFitness(entry), changed, agentFolders);
      await this.followDisplayName(entry, from, to, changed);
      const moved = isWorkspaceFolder(entry.source.root) ? undefined : await renameFolder(entry.source.root, from, to);
      const folder = moved ? ` and its folder to ${moved}` : '';
      const agents = agentFolders.length > 0 ? `, moved the agent folders ${agentFolders.join(', ')}` : '';
      void vscode.window.showInformationMessage(`Renamed crew ${from} to ${to} in ${files(new Set(changed).size)}${agents}${folder}. Redeploy to deploy it as ${to}.`);
    } catch (err) {
      void showErrorText(`CrewForge: renaming ${from} stopped after changing ${files(new Set(changed).size)}${andMoving(agentFolders)}: ${errorText(err)}. git checkout restores them.`);
    } finally {
      await this.deps.sources.reload();
    }
  }

  /** A display name that is the old technical name becomes the new one, so it never names a crew that is gone. */
  private async followDisplayName(entry: SourceEntry, from: string, to: string, changed: string[]): Promise<void> {
    const crewFile = entry.rendered?.find((r) => r.manifest.kind === 'Crew')?.file;
    if (entry.displayName !== from || !crewFile) return;
    changed.push(...(await writeDisplayName(entry, crewFile, to)));
  }

  /** Why a source's folder must not go to the trash: it is a workspace folder, or holds another crew source. */
  private deleteRefusal(entry: SourceEntry): string | undefined {
    const root = entry.source.root;
    if (isWorkspaceFolder(root)) return `${root} is a workspace folder; remove it from the workspace instead of deleting it here.`;
    const inside = this.deps.sources.known.find((e) => e.source.root.startsWith(root + path.sep));
    return inside && `${root} holds another crew source, ${inside.source.label}; delete that one first.`;
  }

  /**
   * When the source is deployed, asks whether to undeploy it first. Resolves false when
   * the developer cancels, true to go on (after undeploying, when that was the choice).
   */
  private async offerUndeploy(entry: SourceEntry, prompt: (where: string) => { message: string; detail: string }, undeploy: string, keep: string): Promise<boolean> {
    const deployments = await this.deploymentsOf(entry);
    if (deployments.length === 0) return true;
    const { message, detail } = prompt(namespacesOf(deployments));
    const choice = await showWarningText(message, { modal: true, detail }, undeploy, keep);
    if (!choice) return false;
    if (choice !== undeploy) return true;
    for (const d of deployments) await this.deps.deploy.removeDeployment(d);
    const left = await this.deploymentsOf(entry);
    if (left.length === 0) return true;
    void vscode.window.showInformationMessage(`${label(entry)} is still deployed in ${namespacesOf(left)}, so nothing else was changed.`);
    return false;
  }

  private async deploymentsOf(entry: SourceEntry): Promise<DeploymentNode[]> {
    if (!entry.crewName) return [];
    const nodes = await this.deps.sources.loadDeployments(entry);
    return nodes.filter((n): n is DeploymentNode => n.kind === 'deployment');
  }
}

const label = (entry: SourceEntry) => entry.crewName ?? entry.source.label;

function deletePrompt(where: string): { message: string; detail: string } {
  return {
    message: `This crew is deployed in ${where}. Undeploy it before deleting its source?`,
    detail: 'Deleting the folder does not change the cluster. Without its source, remove the deployment later from the Moots view.',
  };
}

function renamePrompt(from: string, to: string, where: string): { message: string; detail: string } {
  return {
    message: `${from} is deployed in ${where}. Undeploy it before renaming?`,
    detail: `A deployed crew keeps its name. After the rename, Redeploy deploys ${to} as a new crew, and ${from} runs until you undeploy it; the operator cleans up after it.`,
  };
}

/** The one form that renames a crew: the name people read and the Kubernetes name, each as it is now. */
export function renameForm(display: string, crew: string): FormSpec {
  return {
    title: `Rename ${display}`,
    intro: 'Change either name or both. The display name needs no redeploy; a new Kubernetes name renames every object built on it, and a deployed crew keeps its old name until it is redeployed as a new crew.',
    submit: 'Rename',
    fields: [
      { key: 'display', type: 'text', label: 'Display name', hint: 'The name people read: any text.', value: display, check: displayNameProblem },
      { key: 'name', type: 'text', label: 'Kubernetes name', hint: 'The chart, the Crew, and the names built on it (agents, prompt modules, policy, fitness suites) change with it.', value: crew, check: crewNameProblem },
    ],
    validate: (a) => (String(a.display).trim() === display && String(a.name).trim() === crew ? 'Change a name first.' : undefined),
  };
}

/** A chart's Chart.yaml, which carries the display name too; none for a bundle. */
function chartFileOf(entry: SourceEntry): string[] {
  return entry.source.kind === 'helm' ? [path.join(entry.source.root, 'Chart.yaml')] : [];
}

/** Writes the display name into the Crew's file and a chart's Chart.yaml; returns the files changed. */
async function writeDisplayName(entry: SourceEntry, crewFile: string, value: string): Promise<string[]> {
  const helm = entry.source.kind === 'helm';
  const edits: [string, (text: string) => string | undefined][] = [
    [crewFile, (text) => setCrewDisplayName(text, value, helm)],
    ...chartFileOf(entry).map((file): [string, (text: string) => string | undefined] => [file, (text) => setChartDisplayName(text, value)]),
  ];
  const changed: string[] = [];
  for (const [file, edit] of edits) {
    const before = await fs.readFile(file, 'utf8');
    const after = edit(before);
    if (after === undefined) throw new Error(`${path.basename(file)} holds its annotations in a form CrewForge leaves to you; add ${DISPLAY_NAME_ANNOTATION} to them by hand`);
    if (after === before) continue;
    await fs.writeFile(file, after, 'utf8');
    changed.push(file);
  }
  return changed;
}

async function pickDeployment(entry: SourceEntry, deployments: DeploymentNode[]): Promise<DeploymentNode | undefined> {
  const choice = await vscode.window.showQuickPick(
    deployments.map((node) => ({ label: node.deployment.namespace, description: `${node.deployment.channel} · ${node.deployment.crew.phase}`, node })),
    { placeHolder: `Undeploy ${label(entry)} from which Moot?` },
  );
  return choice?.node;
}

/** The fitness folders of a source that are not inside it (the one beside it), which the rename covers too. */
function outsideFitness(entry: SourceEntry): string[] {
  return fitnessFolders(entry.source).filter((f) => !f.startsWith(entry.source.root + path.sep));
}

const files = (n: number) => (n === 1 ? '1 file' : `${n} files`);

function isWorkspaceFolder(root: string): boolean {
  return (vscode.workspace.workspaceFolders ?? []).some((f) => f.uri.fsPath === root);
}

const namespacesOf = (deployments: DeploymentNode[]) => deployments.map((d) => d.deployment.namespace).join(', ');

/** The folders among these that exist. */
async function existing(folders: string[]): Promise<string[]> {
  const found = await Promise.all(folders.map(exists));
  return folders.filter((_, i) => found[i]);
}

/** Renames the source folder when it carries the crew's name and the new name is free; returns the new folder, if moved. */
async function renameFolder(root: string, from: string, to: string): Promise<string | undefined> {
  if (path.basename(root) !== from) return undefined;
  const target = path.join(path.dirname(root), to);
  if (await exists(target)) return undefined;
  await renameWithEdit(root, target);
  return target;
}

async function exists(file: string): Promise<boolean> {
  try {
    await fs.access(file);
    return true;
  } catch {
    return false;
  }
}

/**
 * Moves the folder to the trash. When the window's file system has no trash (a remote or
 * WSL window may not), offers a permanent delete after saying why. Resolves the message
 * to show when the folder is gone, or undefined when it stays.
 */
async function removeFolder(root: string): Promise<string | undefined> {
  const uri = vscode.Uri.file(root);
  try {
    await vscode.workspace.fs.delete(uri, { recursive: true, useTrash: true });
    return `Moved ${root} to the trash.`;
  } catch (err) {
    const detail = `Moving it to the trash failed: ${errorText(err)}. A permanent delete cannot be undone from the trash.`;
    const answer = await showWarningText(`Delete ${root} permanently?`, { modal: true, detail }, DELETE_PERMANENTLY);
    if (answer !== DELETE_PERMANENTLY) {
      void vscode.window.showInformationMessage(`${root} was not deleted.`);
      return undefined;
    }
    await vscode.workspace.fs.delete(uri, { recursive: true, useTrash: false });
    return `Deleted ${root} permanently.`;
  }
}
