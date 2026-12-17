import * as vscode from 'vscode';
import type { Connection } from '../connection';
import { VIEW_DESCRIPTIONS } from '../definitions';
import type { CrewSummary } from '../k8s/crews';
import type { SourceEntry } from '../source/service';
import type { LiveDocuments } from '../views/liveDocuments';
import { errorText } from '../views/errors';
import { checkFiles } from './checks';
import type { PromptFile } from './model';
import { previewOf } from './preview';
import { readBase, readCluster, readLocal } from './read';
import { crewItems, effectiveOf, type CrewPrompts, type PromptItem, type PromptOpen } from './tree';

export const PROMPTS_VIEW = 'crewforge.prompts';
export const CMD_OPEN = 'crewforge.prompts.open';
export const CMD_EFFECTIVE = 'crewforge.prompts.showEffective';
export const CMD_REFRESH = 'crewforge.prompts.refresh';
const AGENT_CONTEXT = 'crewforge.promptAgent';
const SOURCE_NAME = 'CrewForge (prompts)';
const SCHEMA_FILE = '.schema.json';

/** A crew the view lists: a chart of the workspace, or a Crew on the cluster. */
export type CrewNode = { kind: 'crew'; key: string; label: string; where: string; entry?: SourceEntry; crew?: CrewSummary };
export type PromptNode = CrewNode | { kind: 'item'; scope: string; crew: CrewNode; item: PromptItem };

export interface PromptDeps {
  entries: () => Promise<SourceEntry[]>;
  crews: () => CrewSummary[];
  /** The cluster connection, or undefined when none can be made. */
  connection: () => Connection | undefined;
  documents: Pick<LiveDocuments, 'show'>;
  onSourcesLoaded: vscode.Event<unknown>;
}

const agentsOf = (entry: SourceEntry): string[] => (entry.rendered ?? []).filter((r) => r.manifest.kind === 'Agent').map((r) => r.manifest.metadata.name);

const pathOf = (f: PromptFile): string => (f.source.kind === 'file' ? f.source.path : '');

/**
 * The Prompt Layers view: for each crew of the workspace and of the cluster, its prompt files by layer, an effective prompt per
 * agent, and warnings in the editor on the workspace's own files. It reads PromptModule, Agent and Crew objects only.
 */
export class PromptLayers implements vscode.TreeDataProvider<PromptNode>, vscode.Disposable {
  private readonly changed = new vscode.EventEmitter<PromptNode | undefined>();
  readonly onDidChangeTreeData = this.changed.event;
  private readonly cache = new Map<string, Promise<CrewPrompts & { problem?: string }>>();
  private readonly diagnostics = vscode.languages.createDiagnosticCollection('crewforge-prompts');
  private reported: vscode.Uri[] = [];

  constructor(private readonly deps: PromptDeps) {}

  refresh(): void {
    this.cache.clear();
    this.changed.fire(undefined);
    void this.check();
  }

  async getChildren(node?: PromptNode): Promise<PromptNode[]> {
    if (!node) return this.roots();
    if (node.kind === 'item') return (node.item.children ?? []).map((item) => ({ kind: 'item', scope: node.scope, crew: node.crew, item }));
    const loaded = await this.load(node);
    return crewItems(loaded, node.key).map((item) => ({ kind: 'item', scope: node.key, crew: node, item }));
  }

  getTreeItem(node: PromptNode): vscode.TreeItem {
    if (node.kind === 'crew') return this.crewItem(node);
    const { item } = node;
    const state = item.children ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None;
    const out = new vscode.TreeItem(item.label, state);
    out.id = `${node.scope}|${item.id}`;
    out.description = item.description;
    out.tooltip = item.tooltip;
    out.iconPath = new vscode.ThemeIcon(item.icon);
    if (item.agent) out.contextValue = AGENT_CONTEXT;
    if (item.open) out.command = { command: CMD_OPEN, title: 'Open', arguments: [node] };
    return out;
  }

  private crewItem(node: CrewNode): vscode.TreeItem {
    const out = new vscode.TreeItem(node.label, vscode.TreeItemCollapsibleState.Collapsed);
    out.id = node.key;
    out.description = node.where;
    out.iconPath = new vscode.ThemeIcon(node.entry ? 'folder' : 'cloud');
    out.tooltip = node.entry ? `The chart in ${node.entry.source.root}` : `Crew ${node.label} on the cluster`;
    return out;
  }

  private async roots(): Promise<CrewNode[]> {
    const local = (await this.deps.entries()).map((entry): CrewNode => ({ kind: 'crew', key: `source:${entry.source.root}`, label: entry.crewName ?? entry.source.title ?? entry.source.label, where: 'workspace chart', entry }));
    const live = this.deps.crews().map((crew): CrewNode => ({ kind: 'crew', key: `crew:${crew.namespace}/${crew.name}`, label: crew.name, where: `Moot ${crew.namespace}`, crew }));
    return [...local, ...live];
  }

  /** What a crew's prompts hold, read once until the view is refreshed. */
  load(node: CrewNode): Promise<CrewPrompts & { problem?: string }> {
    let loaded = this.cache.get(node.key);
    if (!loaded) {
      loaded = this.read(node);
      this.cache.set(node.key, loaded);
    }
    return loaded;
  }

  private async read(node: CrewNode): Promise<CrewPrompts & { problem?: string }> {
    try {
      if (node.entry) return await this.readSource(node.entry);
      const connection = this.deps.connection();
      if (!node.crew || !connection) return { files: [], agents: [], skills: [], problem: 'No cluster connection.' };
      return { skills: [], ...(await readCluster(connection.client, node.crew)) };
    } catch (err) {
      return { files: [], agents: [], skills: [], problem: errorText(err) };
    }
  }

  /** A workspace chart's files, with the cluster's base layer added when it can be read, so an override has something to be compared with. */
  private async readSource(entry: SourceEntry): Promise<CrewPrompts & { problem?: string }> {
    const local = await readLocal(entry.source.root, agentsOf(entry));
    const base = await this.baseLayer();
    return { ...local, files: [...base, ...local.files] };
  }

  private async baseLayer(): Promise<PromptFile[]> {
    try {
      const connection = this.deps.connection();
      return connection ? await readBase(connection.client) : [];
    } catch {
      return [];
    }
  }

  /** Opens the file a row stands for: the real file for a chart, a read-only document for a module. */
  async open(node: PromptNode): Promise<void> {
    const open: PromptOpen | undefined = node.kind === 'item' ? node.item.open : undefined;
    if (!open || node.kind !== 'item') return;
    if (open.kind === 'effective') return this.showEffective(node);
    if (open.kind === 'skill') return this.openFile(open.skill.path);
    const { file } = open;
    if (file.source.kind === 'file') return this.openFile(file.source.path);
    const language = file.file.endsWith(SCHEMA_FILE) ? 'json' : 'markdown';
    await this.deps.documents.show({ kind: 'text', path: `/${file.source.namespace}/PromptModule/${file.source.name}/${file.file}`, text: file.text, language });
  }

  private async openFile(file: string): Promise<void> {
    await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(file));
  }

  /** Opens the merged prompt of the agent a row stands for, as a read-only markdown document. */
  async showEffective(node: PromptNode): Promise<void> {
    if (node.kind !== 'item' || !node.item.agent) return;
    const prompts = await this.load(node.crew);
    const text = previewOf(effectiveOf(prompts, node.item.agent), node.crew.label);
    await this.deps.documents.show({ kind: 'text', path: `/${node.scope.replaceAll(':', '/')}/effective/${node.item.agent}.md`, text, language: 'markdown' });
  }

  /** Shows the warnings for each workspace chart's own files, replacing the last ones. */
  async check(): Promise<void> {
    for (const uri of this.reported) this.diagnostics.delete(uri);
    this.reported = [];
    for (const entry of await this.deps.entries()) {
      const loaded = await this.load({ kind: 'crew', key: `source:${entry.source.root}`, label: entry.source.label, where: '', entry });
      this.show(loaded.files);
    }
  }

  private show(files: PromptFile[]): void {
    const own = files.filter((f) => f.source.kind === 'file');
    const byPath = new Map<string, vscode.Diagnostic[]>();
    for (const found of checkFiles(files, own)) {
      const diagnostic = new vscode.Diagnostic(new vscode.Range(found.line, 0, found.line, Number.MAX_SAFE_INTEGER), found.message, vscode.DiagnosticSeverity.Warning);
      diagnostic.source = SOURCE_NAME;
      byPath.set(pathOf(found.file), [...(byPath.get(pathOf(found.file)) ?? []), diagnostic]);
    }
    for (const [file, list] of byPath) {
      const uri = vscode.Uri.file(file);
      this.diagnostics.set(uri, list);
      this.reported.push(uri);
    }
  }

  dispose(): void {
    this.diagnostics.dispose();
    this.changed.dispose();
  }
}

/** True for a saved file that can change a crew's prompts: a markdown or JSON file in a prompts folder. */
export const isPromptPath = (file: string): boolean => /[\\/](prompts|\.kubemoot)[\\/]/.test(file) && (file.endsWith('.md') || file.endsWith('.json'));

export function registerPrompts(context: vscode.ExtensionContext, deps: PromptDeps): PromptLayers {
  const layers = new PromptLayers(deps);
  const view = vscode.window.createTreeView(PROMPTS_VIEW, { treeDataProvider: layers, showCollapseAll: true });
  view.description = VIEW_DESCRIPTIONS.prompts;
  context.subscriptions.push(
    layers,
    view,
    vscode.commands.registerCommand(CMD_OPEN, (node?: PromptNode) => (node ? layers.open(node) : undefined)),
    vscode.commands.registerCommand(CMD_EFFECTIVE, (node?: PromptNode) => (node ? layers.showEffective(node) : undefined)),
    vscode.commands.registerCommand(CMD_REFRESH, () => layers.refresh()),
    deps.onSourcesLoaded(() => layers.refresh()),
    vscode.workspace.onDidSaveTextDocument((doc) => (isPromptPath(doc.uri.fsPath) ? layers.refresh() : undefined)),
  );
  return layers;
}
