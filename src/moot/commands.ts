import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import type { Connection } from '../connection';
import { KubeError } from '../k8s/request';
import { askMootName, askNamespacePattern, promptNewMoot } from './choose';
import { listMoots, readMootByName, type MootObject } from '../k8s/moot';
import type { CrewSummary } from '../k8s/crews';
import { deleteMoot } from './newMoot';
import { KubeTools, toDocuments } from '../deploy/deployer';
import type { Exec } from '../source/render';
import type { Manifest, YamlFormat } from '../source/manifests';
import { audienceProblem, editableMootYaml, issuerProblem, mootProblem, mootYaml, type MootDraft } from './manifest';

/** The file name a Moot manifest is first offered under. */
export const MOOT_FILE = 'moot.yaml';

const DELETE = 'Delete Moot and Its Data';
const EXPORT_FIRST = 'Export Memory First...';
const SIGN_IN = 'Sign people in at an identity provider';
const NO_SIGN_IN = 'Use Kubernetes tokens (no identity provider)';

export interface MootCommandDeps {
  connection: () => Connection;
  exec: Exec;
  yamlFormat: () => YamlFormat;
  /** Redraws the views that show Moots, after one is applied or deleted. */
  refresh: () => void;
  /** The crews the Moots view knows in a namespace, so Delete Moot can offer their memory first. */
  crewsIn?: (namespace: string) => CrewSummary[];
  /** Opens a crew's memory page, where it can be exported. */
  openMemory?: (crew: CrewSummary) => void;
}

/** A namespace with crews and no Moot: its name, as the starting name of a Moot for it. */
function namespaceNameOf(node: MootTarget): string | undefined {
  return node?.kind === 'namespace' ? node.group?.namespace : undefined;
}

/** "crew" for one, "crews" for more. */
const plural = (n: number, word: string): string => (n === 1 ? word : `${word}s`);

/** What the confirmation says: the crews that go, and that the data and the namespace go with the Moot. */
export function deleteDetail(name: string, namespace: string | undefined, crews: string[]): string {
  const crewLine = crews.length ? `Its ${plural(crews.length, 'crew')} will be deleted: ${crews.join(', ')}.` : 'It has no crews.';
  const where = namespace ? `its namespace ${namespace}` : 'its namespace';
  return `${crewLine} Everything the Moot stored (conversations, memory) is deleted with it, and so is ${where} with everything in it. There is no way back: export the memory you want to keep first.\n\nThe operator carries the deletion out; CrewForge deletes only the Moot ${name}.`;
}

/** What kubectl said when it failed: its error, else its output, else its exit code. */
function failureText(result: { code: number; stdout: string; stderr: string }): string {
  return result.stderr.trim() || result.stdout.trim() || `exit ${result.code}`;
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

  /** Asks for a name, optionally a namespace pattern, and a sign-in, then writes a new cluster-scoped Moot manifest where the person chooses and opens it. */
  async create(target?: MootTarget): Promise<string | undefined> {
    const name = await askMootName(namespaceNameOf(target));
    if (!name) return undefined;
    const pattern = await askNamespacePattern(name);
    if (pattern === null) return undefined;
    const draft = await this.askSignIn({ name, ...(pattern ? { namespacePattern: pattern } : {}) });
    return draft && this.save(mootYaml(draft, this.deps.yamlFormat()));
  }

  /** Asks for a name and an optional pattern, and makes the cluster-scoped Moot with the secure defaults at once; the operator makes its namespace. */
  async newMoot(): Promise<string | undefined> {
    const namespace = await promptNewMoot(this.deps.connection());
    if (namespace) this.deps.refresh();
    return namespace;
  }

  /** One Moot by name, or undefined when there is none; a refusal is said in words, not as the raw 403. */
  private readOrExplain(name: string): Promise<MootObject | undefined> {
    return readMootByName(this.deps.connection().client, name).catch((err: unknown) => {
      if (err instanceof KubeError && err.status === 403) throw new Error(`Your account may not read the Moot ${name}. It needs get on that Moot.`, { cause: err });
      throw err;
    });
  }

  /** Reads a live Moot into an editable manifest the person saves where they choose, and opens it. */
  async edit(target?: MootTarget): Promise<string | undefined> {
    const name = mootNameOf(target) ?? (await askMootName());
    if (!name) return undefined;
    const moot = await this.readOrExplain(name);
    if (!moot) {
      void vscode.window.showInformationMessage(`There is no Moot named ${name} on this cluster. Declare it with Create Moot.`);
      return undefined;
    }
    return this.save(editableMootYaml(moot, this.deps.yamlFormat()));
  }

  /**
   * Deletes a Moot after the person confirms. The confirmation names its crews and says its data and namespace go with it, and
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
    void vscode.window.showInformationMessage(`Deleting the Moot ${name}. The operator is removing its crews, its data and its namespace.`);
    return true;
  }

  /** Asks the person to confirm: the crews, the data and the namespace named, and the memory export offered first. */
  private confirmDelete(moot: MootObject, name: string): Thenable<string | undefined> {
    const crews = (moot.status?.crews ?? []).map((c) => c.name ?? '').filter(Boolean);
    return vscode.window.showWarningMessage(
      `Delete the Moot ${name} from ${this.deps.connection().context}?`,
      { modal: true, detail: deleteDetail(name, moot.status?.namespace, crews) },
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

  /** Applies the Moot in a file (the active editor's when none is given) to the cluster, after the person confirms. */
  async apply(file?: vscode.Uri): Promise<void> {
    const uri = file ?? vscode.window.activeTextEditor?.document.uri;
    if (!uri) {
      void vscode.window.showInformationMessage('Open the Moot manifest to apply it.');
      return;
    }
    const text = vscode.window.activeTextEditor?.document.uri.toString() === uri.toString() ? vscode.window.activeTextEditor.document.getText() : await fs.readFile(uri.fsPath, 'utf8');
    const read = mootProblem(text);
    if ('problem' in read) {
      void vscode.window.showErrorMessage(`CrewForge: ${read.problem}`);
      return;
    }
    await this.applyMoot(read.moot);
  }

  private async applyMoot(moot: Manifest): Promise<void> {
    const connection = this.deps.connection();
    const name = moot.metadata.name;
    const choice = await vscode.window.showWarningMessage(
      `Apply the Moot ${name} to ${connection.context}?`,
      { modal: true, detail: 'The Moot decides who may ask its crews. A change takes effect as the operator reconciles it. A field that another tool manages (Flux, for one) is not taken from it: kubectl reports the conflict, and the change belongs in git.' },
      'Apply',
    );
    if (choice !== 'Apply') return;
    const tools = new KubeTools(this.deps.exec, connection.source, connection.context);
    const result = await tools.kubectl(['apply', '--server-side', '--field-manager=crewforge', '-f', '-'], toDocuments([moot]));
    if (result.code !== 0) throw new Error(`kubectl apply failed: ${failureText(result)}`);
    this.deps.refresh();
    void vscode.window.showInformationMessage(`Applied the Moot ${name}.`);
  }

  /** Asks whether the door signs people in, and where; undefined when the person cancels. */
  private async askSignIn(draft: MootDraft): Promise<MootDraft | undefined> {
    const how = await vscode.window.showQuickPick([NO_SIGN_IN, SIGN_IN], { placeHolder: 'How do people prove who they are at this Moot\'s door?' });
    if (!how) return undefined;
    if (how === NO_SIGN_IN) return draft;
    const issuerURL = await vscode.window.showInputBox({ title: 'Identity provider (issuer URL)', prompt: 'The OpenID Connect issuer people sign in at, such as https://dex.example.org.', validateInput: issuerProblem });
    if (!issuerURL) return undefined;
    const audience = await vscode.window.showInputBox({ title: 'Audience', prompt: "The client id the door checks tokens for: the door's own client at the provider.", validateInput: audienceProblem });
    return audience ? { ...draft, issuerURL: issuerURL.trim(), audience: audience.trim() } : undefined;
  }

  /** Writes the manifest where the person chooses (the workspace folder is offered) and opens it. */
  private async save(text: string): Promise<string | undefined> {
    const folder = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    const target = await vscode.window.showSaveDialog({ defaultUri: vscode.Uri.file(path.join(folder ?? '', MOOT_FILE)), filters: { YAML: ['yaml', 'yml'] }, saveLabel: 'Save Moot' });
    if (!target) return undefined;
    await fs.mkdir(path.dirname(target.fsPath), { recursive: true });
    await fs.writeFile(target.fsPath, text, 'utf8');
    await vscode.window.showTextDocument(target, { preview: false });
    return target.fsPath;
  }
}
