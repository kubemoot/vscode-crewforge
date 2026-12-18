import * as path from 'node:path';
import * as vscode from 'vscode';
import { operatorNamespaceSetting } from '../memory/connect';
import type { Connection } from '../connection';
import { VIEW_DESCRIPTIONS } from '../definitions';
import type { CrewSummary } from '../k8s/crews';
import type { SourceEntry } from '../source/service';
import type { LiveDocuments } from '../views/liveDocuments';
import { errorText } from '../views/errors';
import { checkFiles } from './checks';
import { markRejections } from './resolve';
import { SCHEMA_SUFFIX, type PromptFile } from './model';
import { previewOf } from './preview';
import { readBase, readCluster, readLocal } from './read';
import { chooseFilter, chooseView } from './controls';
import { DEFAULT_PROMPT_VIEW, filterText, isFiltered, NO_FILTER, VIEW_LABEL, type PromptFilter, type PromptViewMode } from './sent';
import { crewItems, effectiveOf, type CrewPrompts, type PromptItem, type PromptOpen } from './tree';

export const PROMPTS_VIEW = 'crewforge.prompts';
export const CMD_OPEN = 'crewforge.prompts.open';
export const CMD_EFFECTIVE = 'crewforge.prompts.showEffective';
export const CMD_REFRESH = 'crewforge.prompts.refresh';
export const CMD_VIEW = 'crewforge.prompts.chooseView';
export const CMD_FILTER = 'crewforge.prompts.filter';
const AGENT_CONTEXT = 'crewforge.promptAgent';
const SOURCE_NAME = 'CrewForge (prompts)';
/** How long after the last change to the crews the view reads them again, so a burst of changes redraws once. */
export const CREWS_DEBOUNCE_MS = 300;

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
  /** Fires when the list of cluster crews changes; reading it again is the view's job and never reloads the crews. */
  onCrewsChanged: vscode.Event<unknown>;
}

/** The archetype notes of a crew, then the role note of one agent when it has one. */
const archetypeNotesFor = (prompts: CrewPrompts, agent: string): string[] => {
  const roleNote = prompts.archetypes?.roleNotes[agent];
  return [...(prompts.archetypes?.notes ?? []), ...(roleNote ? [roleNote] : [])];
};

const agentsOf = (entry: SourceEntry): string[] => (entry.rendered ?? []).filter((r) => r.manifest.kind === 'Agent').map((r) => r.manifest.metadata.name);

const pathOf = (f: PromptFile): string => (f.source.kind === 'file' ? f.source.path : '');

/**
 * The Prompt Layers view: for each crew of the workspace and of the cluster, its prompt files by layer, an effective prompt per
 * agent, and warnings in the editor on the workspace's own files. It reads PromptModule, Agent and Crew objects only.
 */
export class PromptLayers implements vscode.TreeDataProvider<PromptNode>, vscode.Disposable {
  private readonly changed = new vscode.EventEmitter<PromptNode | undefined>();
  readonly onDidChangeTreeData = this.changed.event;
  private readonly stateChanged = new vscode.EventEmitter<void>();
  /** Fires when the view or a filter changes, so the line under the view's title says it. */
  readonly onDidChangeState = this.stateChanged.event;
  /** How the files of each agent are listed: as a call sends them, unless the person chose another. */
  view: PromptViewMode = DEFAULT_PROMPT_VIEW;
  filter: PromptFilter = NO_FILTER;
  private readonly cache = new Map<string, Promise<CrewPrompts & { problem?: string }>>();
  private readonly diagnostics = vscode.languages.createDiagnosticCollection('crewforge-prompts');
  private reported: vscode.Uri[] = [];
  private base?: Promise<PromptFile[]>;
  /** The cluster connection a chart's base and archetype layers are read through, asked for once until the next refresh. */
  private chartConnection?: { value: Connection | undefined };
  private generation = 0;
  private crewsTimer?: ReturnType<typeof setTimeout>;

  constructor(private readonly deps: PromptDeps) {}

  /** Lists the files another way; the rows are drawn again from what was read, without reading anything. */
  setView(view: PromptViewMode): void {
    this.view = view;
    this.restyle();
  }

  /** Narrows the files shown; the rows are drawn again from what was read. */
  setFilter(filter: PromptFilter): void {
    this.filter = filter;
    this.restyle();
  }

  private restyle(): void {
    this.changed.fire(undefined);
    this.stateChanged.fire();
  }

  /** The line under the view's title: the view chosen, and the filters that are on. */
  stateText(): string {
    return isFiltered(this.filter) ? `View: ${VIEW_LABEL[this.view]}. Filter: ${filterText(this.filter)}.` : `View: ${VIEW_LABEL[this.view]}.`;
  }

  /** Reads everything again: the chart files, the cluster, and the warnings of the prompt files that are open. */
  refresh(): void {
    this.redraw();
    this.checkSafely();
  }

  /** Redraws the rows from fresh reads, without checking any file. */
  private redraw(): void {
    this.generation += 1;
    this.cache.clear();
    this.base = undefined;
    this.chartConnection = undefined;
    this.changed.fire(undefined);
  }

  /** The list of cluster crews changed: redraws once the changes settle. Only reads what the crews view already holds. */
  crewsChanged(): void {
    this.generation += 1;
    clearTimeout(this.crewsTimer);
    this.crewsTimer = setTimeout(() => this.redraw(), CREWS_DEBOUNCE_MS);
  }

  /** Checks the open prompt files; a failed check leaves the warnings as they were. */
  checkSafely(): void {
    this.check().catch(() => undefined);
  }

  async getChildren(node?: PromptNode): Promise<PromptNode[]> {
    if (!node) return this.roots();
    if (node.kind === 'item') return (node.item.children ?? []).map((item) => ({ kind: 'item', scope: node.scope, crew: node.crew, item }));
    const loaded = await this.load(node);
    return crewItems(loaded, node.key, { view: this.view, filter: this.filter }).map((item) => ({ kind: 'item', scope: node.key, crew: node, item }));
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
      return { skills: [], ...(await readCluster(connection.client, node.crew, operatorNamespaceSetting())) };
    } catch (err) {
      return { files: [], agents: [], skills: [], problem: errorText(err) };
    }
  }

  /** A workspace chart's files, with the cluster's base layer added when it can be read, so an override has something to be compared with. */
  private async readSource(entry: SourceEntry): Promise<CrewPrompts & { problem?: string }> {
    const local = await readLocal(entry.source.root, agentsOf(entry));
    const base = await this.baseLayer();
    return { ...local, files: markRejections([...base, ...local.files]) };
  }

  /** The cluster's base layer, read once for all the charts until the next refresh; empty when it cannot be read. */
  private baseLayer(): Promise<PromptFile[]> {
    this.base ??= this.readBaseLayer();
    return this.base;
  }

  private connectionForCharts(): Connection | undefined {
    this.chartConnection ??= { value: this.deps.connection() };
    return this.chartConnection.value;
  }

  private async readBaseLayer(): Promise<PromptFile[]> {
    try {
      const connection = this.connectionForCharts();
      return connection ? await readBase(connection.client, operatorNamespaceSetting()) : [];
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
    const language = file.file.endsWith(SCHEMA_SUFFIX) ? 'json' : 'markdown';
    await this.deps.documents.show({ kind: 'text', path: `/${[file.source.namespace, 'PromptModule', file.source.name, file.file].map(encodeURIComponent).join('/')}`, text: file.text, language });
  }

  private async openFile(file: string): Promise<void> {
    await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(file));
  }

  /** Opens the merged prompt of the agent a row stands for, as a read-only markdown document. */
  async showEffective(node: PromptNode): Promise<void> {
    if (node.kind !== 'item' || !node.item.agent) return;
    const prompts = await this.load(node.crew);
    const agentFile = node.item.agent + '.md';
    const notes = archetypeNotesFor(prompts, node.item.agent);
    const text = previewOf(effectiveOf(prompts, node.item.agent), node.crew.label, notes);
    await this.deps.documents.show({ kind: 'text', path: `/${[...node.scope.split(':').flatMap((p) => p.split('/')).filter(Boolean), 'effective', agentFile].map(encodeURIComponent).join('/')}`, text, language: 'markdown' });
  }

  /**
   * Shows the warnings for the files of each workspace chart that has a prompt file open. Runs are serialized by a counter: a
   * run that a newer one overtook writes nothing, so an old read never replaces newer warnings.
   */
  async check(): Promise<void> {
    const run = ++this.generation;
    const open = vscode.workspace.textDocuments.map((d) => d.uri.fsPath).filter(isPromptPath);
    const found: PromptFile[][] = [];
    for (const entry of await this.deps.entries()) {
      if (!open.some((f) => f.startsWith(entry.source.root + path.sep))) continue;
      found.push((await this.load({ kind: 'crew', key: `source:${entry.source.root}`, label: entry.source.label, where: '', entry })).files);
    }
    if (run !== this.generation) return;
    for (const uri of this.reported) this.diagnostics.delete(uri);
    this.reported = [];
    for (const files of found) this.show(files);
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
    clearTimeout(this.crewsTimer);
    this.diagnostics.dispose();
    this.changed.dispose();
    this.stateChanged.dispose();
  }
}

/** True for a saved file that can change a crew's prompts: a markdown or JSON file in a prompts folder. */
export const isPromptPath = (file: string): boolean => /[\\/](prompts|\.kubemoot)[\\/]/.test(file) && (file.endsWith('.md') || file.endsWith('.json'));

export function registerPrompts(context: vscode.ExtensionContext, deps: PromptDeps): PromptLayers {
  const layers = new PromptLayers(deps);
  const view = vscode.window.createTreeView(PROMPTS_VIEW, { treeDataProvider: layers, showCollapseAll: true });
  view.description = VIEW_DESCRIPTIONS.prompts;
  const say = (): string => (view.message = layers.stateText());
  say();
  context.subscriptions.push(
    layers.onDidChangeState(say),
    vscode.commands.registerCommand(CMD_VIEW, async () => {
      const chosen = await chooseView(layers.view);
      if (chosen) layers.setView(chosen);
    }),
    vscode.commands.registerCommand(CMD_FILTER, async () => {
      const chosen = await chooseFilter(layers.filter);
      if (chosen) layers.setFilter(chosen);
    }),
    layers,
    view,
    vscode.commands.registerCommand(CMD_OPEN, (node?: PromptNode) => (node ? layers.open(node) : undefined)),
    vscode.commands.registerCommand(CMD_EFFECTIVE, (node?: PromptNode) => (node ? layers.showEffective(node) : undefined)),
    vscode.commands.registerCommand(CMD_REFRESH, () => layers.refresh()),
    deps.onSourcesLoaded(() => layers.refresh()),
    deps.onCrewsChanged(() => layers.crewsChanged()),
    vscode.workspace.onDidOpenTextDocument((doc) => (isPromptPath(doc.uri.fsPath) ? layers.checkSafely() : undefined)),
    vscode.workspace.onDidSaveTextDocument((doc) => (isPromptPath(doc.uri.fsPath) ? layers.refresh() : undefined)),
  );
  return layers;
}
