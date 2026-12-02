import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import type { Connection } from '../connection';
import { nameProblem } from '../k8s/paths';
import { readMoot } from '../k8s/moot';
import { KubeTools, toDocuments } from '../deploy/deployer';
import type { Exec } from '../source/render';
import type { Manifest, YamlFormat } from '../source/manifests';
import { audienceProblem, editableMootYaml, issuerProblem, mootProblem, mootYaml, type MootDraft } from './manifest';

/** The file name a Moot manifest is first offered under. */
export const MOOT_FILE = 'moot.yaml';

const SIGN_IN = 'Sign people in at an identity provider';
const NO_SIGN_IN = 'Use Kubernetes tokens (no identity provider)';

export interface MootCommandDeps {
  connection: () => Connection;
  exec: Exec;
  yamlFormat: () => YamlFormat;
  /** Redraws the views that show Moots, after one is applied. */
  refresh: () => void;
}

/** What kubectl said when it failed: its error, else its output, else its exit code. */
function failureText(result: { code: number; stdout: string; stderr: string }): string {
  return result.stderr.trim() || result.stdout.trim() || `exit ${result.code}`;
}

/** What a node of the Deployed Crews view says of a namespace: the namespace itself, or its Moot. */
export type MootTarget = { kind: string; moot?: { namespace: string }; group?: { namespace: string } } | undefined;

/** The namespace a tree node stands for, when it stands for one. */
export function namespaceOf(node: MootTarget): string | undefined {
  if (node?.kind === 'moot') return node.moot?.namespace;
  return node?.kind === 'namespace' ? node.group?.namespace : undefined;
}

/**
 * Create, edit and apply a Moot manifest. CrewForge only writes the Moot object, as it does the
 * other Kubemoot kinds; the operator owns what the Moot does, and a crew chart never renders one.
 */
export class MootCommands {
  constructor(private readonly deps: MootCommandDeps) {}

  /** Asks for a namespace and, optionally, a sign-in, then writes a new Moot manifest where the person chooses and opens it. */
  async create(target?: MootTarget): Promise<string | undefined> {
    const connection = this.deps.connection();
    const namespace = await this.askNamespace(namespaceOf(target) ?? connection.namespace);
    if (!namespace) return undefined;
    const draft = await this.askSignIn({ namespace });
    return draft && this.save(mootYaml(draft, this.deps.yamlFormat()));
  }

  /** Reads the namespace's live Moot into an editable manifest the person saves where they choose, and opens it. */
  async edit(target?: MootTarget): Promise<string | undefined> {
    const namespace = namespaceOf(target) ?? (await this.askNamespace(this.deps.connection().namespace));
    if (!namespace) return undefined;
    const state = await readMoot(this.deps.connection().client, namespace);
    if (state.kind === 'unreadable') throw new Error(`Your account may not read the Moot of ${namespace}. It needs get on moots there.`);
    if (state.kind === 'creating') {
      void vscode.window.showInformationMessage(`The Moot of namespace ${namespace} is being created. Try again in a moment, or declare your own with Create Moot.`);
      return undefined;
    }
    return this.save(editableMootYaml(state.moot, namespace, this.deps.yamlFormat()));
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
    const namespace = moot.metadata.namespace as string;
    const choice = await vscode.window.showWarningMessage(
      `Apply the Moot of ${namespace} to ${connection.context}?`,
      { modal: true, detail: 'The Moot decides who may ask every crew of the namespace. A change takes effect as the operator reconciles it. A field that another tool manages (Flux, for one) is not taken from it: kubectl reports the conflict, and the change belongs in git.' },
      'Apply',
    );
    if (choice !== 'Apply') return;
    const tools = new KubeTools(this.deps.exec, connection.source, connection.context);
    const result = await tools.kubectl(['apply', '--server-side', '--field-manager=crewforge', '-f', '-'], toDocuments([moot]));
    if (result.code !== 0) throw new Error(`kubectl apply failed: ${failureText(result)}`);
    this.deps.refresh();
    void vscode.window.showInformationMessage(`Applied the Moot of ${namespace}.`);
  }

  private askNamespace(preset?: string): Thenable<string | undefined> {
    return vscode.window
      .showInputBox({ title: 'Namespace of the Moot', prompt: 'The namespace the Moot belongs to. It holds one Moot, named moot.', value: preset, validateInput: (v) => nameProblem('namespace', v.trim()) })
      .then((v) => v?.trim() || undefined);
  }

  /** Asks whether the door signs people in, and where; undefined when the person cancels. */
  private async askSignIn(draft: MootDraft): Promise<MootDraft | undefined> {
    const how = await vscode.window.showQuickPick([NO_SIGN_IN, SIGN_IN], { placeHolder: 'How do people prove who they are at this namespace\'s door?' });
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
