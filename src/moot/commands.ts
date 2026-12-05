import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import type { Connection } from '../connection';
import { KubeError } from '../k8s/request';
import { askMootName } from './choose';
import { listMoots, readMootByName, type MootObject } from '../k8s/moot';
import type { CrewSummary } from '../k8s/crews';
import { deleteMoot, patternProblem } from './newMoot';
import { KubeTools, toDocuments } from '../deploy/deployer';
import type { Exec } from '../source/render';
import type { Manifest, YamlFormat } from '../source/manifests';
import { audienceProblem, editableMootYaml, issuerProblem, mootObject, mootProblem } from './manifest';
import { said } from '../views/said';

/** The file name a Moot manifest is first offered under. */
export const MOOT_FILE = 'moot.yaml';

const APPLY = 'Apply';
const APPLY_AND_SAVE = 'Apply and Save a Copy...';
const DELETE = 'Delete Moot and Its Data';
const EXPORT_FIRST = 'Export Memory First...';

export interface MootCommandDeps {
  connection: () => Connection;
  exec: Exec;
  yamlFormat: () => YamlFormat;
  /** Redraws the views that show Moots, after one is applied or deleted. */
  refresh: () => void;
  /** The crews the Moots view knows in a namespace, so Delete Moot can offer their memory first. */
  crewsIn?: (namespace: string) => CrewSummary[];
  /** Opens a Moot's page, as New Moot does once the Moot is applied. */
  openPage?: (name: string) => void;
  /** Opens a crew's memory page, where it can be exported. */
  openMemory?: (crew: CrewSummary) => void;
}

/** "crew" for one, "crews" for more. */
const plural = (n: number, word: string): string => (n === 1 ? word : `${word}s`);

/** What the confirmation says: the crews that go, and that the data and the namespace go with the Moot. */
export function deleteDetail(name: string, crews: string[]): string {
  const crewLine = crews.length ? `Its ${plural(crews.length, 'crew')} will be deleted: ${crews.join(', ')}.` : 'It has no crews.';
  return `${crewLine} Everything the Moot stored (conversations, memory) is deleted with it, and so is everything in it. There is no way back: export the memory you want to keep first.\n\nThe operator carries the deletion out; CrewForge deletes only the Moot ${name}.`;
}

/** What is wrong with the namespace pattern or the sign-in an edited Moot sets, or undefined; the questions New Moot no longer asks are checked here. */
function specProblem(moot: Manifest): string | undefined {
  const spec = (moot.spec ?? {}) as { namespacePattern?: unknown; door?: { access?: { oidc?: { issuerURL?: unknown; audience?: unknown } } } };
  if (typeof spec.namespacePattern === 'string') {
    const bad = patternProblem(spec.namespacePattern, moot.metadata.name);
    if (bad) return bad;
  }
  const oidc = spec.door?.access?.oidc;
  if (!oidc) return undefined;
  const text = (value: unknown): string => (typeof value === 'string' ? value : '');
  return issuerProblem(text(oidc.issuerURL)) ?? audienceProblem(text(oidc.audience));
}

/** What kubectl said when it failed: its error, else its output, else its exit code. */
function failureText(result: { code: number; stdout: string; stderr: string }): string {
  return result.stderr.trim() || result.stdout.trim() || `exit ${result.code}`;
}

/** True when kubectl refused because another manager (Flux, for one) owns a field the apply sets. */
const OWNED_FIELD = /Apply failed with \d+ conflicts?|conflict with "[^"]+" using/i;

/** What an apply failure says: kubectl's own words, and the hint about Flux only when the error is about a field another manager owns. */
export function applyFailure(result: { code: number; stdout: string; stderr: string }): string {
  const text = failureText(result);
  const hint = OWNED_FIELD.test(text) ? '\nA field that another tool manages (Flux, for one) is not taken from it; the change belongs in git.' : '';
  return `kubectl apply failed: ${text}${hint}`;
}

/** What a node of the Moots view says of a Moot: the Moot, or a namespace with crews and no Moot object yet. */
export type MootTarget = { kind: string; moot?: { name: string }; group?: { namespace?: string; moot?: { name: string } } } | undefined;

/** The name of the Moot a tree node stands for, when it stands for one. */
export function mootNameOf(node: MootTarget): string | undefined {
  if (node?.kind === 'moot') return node.moot?.name;
  return node?.kind === 'namespace' ? node.group?.moot?.name : undefined;
}

/**
 * Create, edit and apply a Moot manifest. CrewForge only writes the Moot object, as it does the
 * other Kubemoot kinds; the operator owns what the Moot does, and a crew chart never renders one.
 */
export class MootCommands {
  constructor(private readonly deps: MootCommandDeps) {}

  /**
   * New Moot: asks for a name and nothing else, applies the Moot with the install's defaults, and opens its page. The sign-in
   * and the pattern for its space are set later with Edit Moot. Returns the Moot's name; undefined when the person cancels.
   */
  async newMoot(): Promise<string | undefined> {
    // The cluster is the one the prompt names, whatever the context becomes while the person types.
    const connection = this.deps.connection();
    const name = await askMootName(undefined, connection.context);
    if (!name) return undefined;
    if (await this.readOrExplain(name, connection)) {
      const open = this.deps.openPage;
      void vscode.window.showInformationMessage(`${name} already exists on ${connection.context}. Nothing was changed.`, ...(open ? ['Open'] : [])).then((choice) => {
        if (choice === 'Open') open?.(name);
      });
      return undefined;
    }
    await this.applyMoot(mootObject({ name }), connection);
    this.deps.openPage?.(name);
    return name;
  }

  /** One Moot by name, or undefined when there is none; a refusal is said in words, not as the raw 403. */
  private readOrExplain(name: string, connection: Connection = this.deps.connection()): Promise<MootObject | undefined> {
    return readMootByName(connection.client, name).catch((err: unknown) => {
      if (err instanceof KubeError && err.status === 403) throw new Error(`Your account may not read the Moot ${name}. It needs get on that Moot.`, { cause: err });
      throw err;
    });
  }

  /** Opens a live Moot's manifest to change, then applies the change to the cluster, with no file picker. */
  async edit(target?: MootTarget): Promise<string | undefined> {
    const name = mootNameOf(target) ?? (await askMootName());
    if (!name) return undefined;
    const moot = await this.readOrExplain(name);
    if (!moot) {
      void vscode.window.showInformationMessage(`There is no Moot named ${name} on this cluster. New Moot makes one.`);
      return undefined;
    }
    return this.review(editableMootYaml(moot, this.deps.yamlFormat()), `Edit Moot ${name}`, name);
  }

  /**
   * Shows a Moot manifest in an editor and waits for the person's decision: Apply puts what the editor holds on the cluster,
   * Apply and Save a Copy also writes it to a file the person picks. Closing the message applies nothing.
   */
  private async review(text: string, title: string, keepName?: string): Promise<string | undefined> {
    const document = await vscode.workspace.openTextDocument({ content: text, language: 'yaml' });
    await vscode.window.showTextDocument(document, { preview: false });
    const choice = await vscode.window.showInformationMessage(
      `${title}: change the manifest if you like, then apply it to ${this.deps.connection().context}. The Moot decides who may ask its crews.`,
      APPLY,
      APPLY_AND_SAVE,
    );
    if (choice !== APPLY && choice !== APPLY_AND_SAVE) return undefined;
    const current = document.getText();
    const read = mootProblem(current);
    if ('problem' in read) {
      void vscode.window.showErrorMessage(`CrewForge: ${read.problem}`);
      return undefined;
    }
    if (keepName !== undefined && read.moot.metadata.name !== keepName) {
      void vscode.window.showErrorMessage(`CrewForge: Edit changes the Moot ${keepName}, so metadata.name stays ${keepName}. Applying ${read.moot.metadata.name} would make a different Moot; use New Moot for that. Nothing was applied.`);
      return undefined;
    }
    const wrong = specProblem(read.moot);
    if (wrong) {
      void vscode.window.showErrorMessage(`CrewForge: ${wrong}`);
      return undefined;
    }
    await this.applyMoot(read.moot);
    if (choice === APPLY_AND_SAVE) await this.saveCopy(current);
    return read.moot.metadata.name;
  }

  /**
   * Deletes a Moot after the person confirms. The confirmation names its crews and says its crews and data go with it, and
   * offers the crews' memory first. CrewForge deletes only the Moot resource: the operator removes the rest.
   */
  async delete(target?: MootTarget): Promise<boolean> {
    const connection = this.deps.connection();
    const name = mootNameOf(target) ?? (await this.pickMoot());
    if (!name) return false;
    const moot = await this.readOrExplain(name);
    if (!moot) {
      void vscode.window.showInformationMessage(`There is no Moot named ${name} on this cluster.`);
      return false;
    }
    const choice = await this.confirmDelete(moot, name);
    if (choice === EXPORT_FIRST) return this.exportFirst(name, moot.status?.namespace);
    if (choice !== DELETE) return false;
    await deleteMoot(connection.client, name);
    this.deps.refresh();
    said(`Deleting the Moot ${name}. The operator is removing its crews and its data.`);
    return true;
  }

  /** Asks the person to confirm: the crews, the data and the namespace named, and the memory export offered first. */
  private confirmDelete(moot: MootObject, name: string): Thenable<string | undefined> {
    const crews = (moot.status?.crews ?? []).map((c) => c.name ?? '').filter(Boolean);
    return vscode.window.showWarningMessage(
      `Delete the Moot ${name} from ${this.deps.connection().context}?`,
      { modal: true, detail: deleteDetail(name, crews) },
      DELETE,
      ...(this.deps.openMemory && crews.length ? [EXPORT_FIRST] : []),
    );
  }

  /** A Moot picked from the ones the person may view; undefined when cancelled or there are none. */
  private async pickMoot(): Promise<string | undefined> {
    const moots = await listMoots(this.deps.connection().client, []);
    if (moots.length === 0) {
      void vscode.window.showInformationMessage('No Moots found that you may view on this cluster.');
      return undefined;
    }
    const pick = await vscode.window.showQuickPick(moots.map((m) => ({ label: m.name, description: m.namespace })), { placeHolder: 'Delete which Moot?' });
    return pick?.label;
  }

  /** Opens the memory page of each crew of the Moot, so it can be exported, and leaves the Moot as it is. */
  private exportFirst(name: string, namespace?: string): false {
    const crews = namespace ? (this.deps.crewsIn?.(namespace) ?? []) : [];
    for (const crew of crews) this.deps.openMemory?.(crew);
    const each = crews.length === 1 ? 'the crew' : 'each crew';
    const said = crews.length ? `Opened the memory of ${each} of ${name}. Export what you want to keep, then run Delete Moot again.` : `The Moots view lists no crews of ${name} to open.`;
    void vscode.window.showInformationMessage(`${said} Nothing was deleted.`);
    return false;
  }

  private async applyMoot(moot: Manifest, connection: Connection = this.deps.connection()): Promise<void> {
    const name = moot.metadata.name;
    const tools = new KubeTools(this.deps.exec, connection.source, connection.context);
    const result = await tools.kubectl(['apply', '--server-side', '--field-manager=crewforge', '-f', '-'], toDocuments([moot]));
    if (result.code !== 0) throw new Error(applyFailure(result));
    this.deps.refresh();
    said(`Applied the Moot ${name}. The operator reconciles it now.`);
  }

  /** Writes a copy of the manifest where the person chooses (the workspace folder is offered) and opens it. */
  private async saveCopy(text: string): Promise<string | undefined> {
    const folder = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    const target = await vscode.window.showSaveDialog({ defaultUri: vscode.Uri.file(path.join(folder ?? '', MOOT_FILE)), filters: { YAML: ['yaml', 'yml'] }, saveLabel: 'Save a Copy' });
    if (!target) return undefined;
    await fs.mkdir(path.dirname(target.fsPath), { recursive: true });
    await fs.writeFile(target.fsPath, text, 'utf8');
    return target.fsPath;
  }
}
