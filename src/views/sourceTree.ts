import { markRepeats, pathId, withRepeat } from './treeIds';
import * as vscode from 'vscode';
import { shortName } from '../crew/displayName';
import { connect, namespaceScope, type Connection } from '../connection';
import { listCrewsEach } from '../k8s/crews';
import type { Deployment } from '../source/deployments';
import { summarize, type ResourceDrift } from '../source/drift';
import { DRIFT_STATES } from '../source/driftStates';
import { isRunning, runSummary, type FitnessRun } from '../fitness/fitness';
import type { FluxState } from '../gitops/flux';
import { emptyLine, GROUPS, type GroupInfo } from '../crew/groups';
import type { DeclaredItem, DeclaredSection } from '../source/declared';
import { locationOf } from '../source/render';
import { sourceOf, sourceTitle, type SourceEntry, type SourceService } from '../source/service';
import { errorText, type MessageNode } from './errors';
import { errorRows } from './errorReport';
import { ReadingNotice } from './readingNotice';
import { finishRow, rowTip } from './treeModel';

export type SourceNode =
  | { kind: 'source'; entry: SourceEntry }
  | { kind: 'deployment'; entry: SourceEntry; deployment: Deployment; drift?: ResourceDrift[]; error?: string; flux?: FluxState; fluxError?: string }
  | { kind: 'resource'; entry: SourceEntry; deployment: Deployment; drift: ResourceDrift }
  | { kind: 'fitness'; entry: SourceEntry; deployment: Deployment }
  | { kind: 'run'; entry: SourceEntry; deployment: Deployment; run: FitnessRun }
  | { kind: 'declSection'; entry: SourceEntry; section: DeclaredSection; items: DeclaredItem[] }
  | { kind: 'declared'; entry: SourceEntry; item: DeclaredItem; /** Which of several objects of one kind and name in one file this is; 0 for the first. */ occurrence?: number }
  | MessageNode;

export type DeploymentNode = Extract<SourceNode, { kind: 'deployment' }>;

/** A source's state as its line shows it: a few words, and whether it changed since its deploy. */
export interface SourceState {
  text: string;
  changed: boolean;
  /** What differs, for the tooltip, when the source differs from its deployment. */
  detail?: string;
  /** A deployment of the source is on the cluster, so Ask, Redeploy and Undeploy can act. */
  deployed?: boolean;
}

/** The Crew Sources view: crew charts and bundles in the workspace, where each is deployed, and how each deployment differs from its source. */
export class SourceTreeProvider implements vscode.TreeDataProvider<SourceNode> {
  private readonly changed = new vscode.EventEmitter<SourceNode | undefined>();
  readonly onDidChangeTreeData = this.changed.event;
  private loadedEntries: SourceEntry[] = [];
  private readonly loaded = new Map<string, DeploymentNode[]>();
  private readonly loadedChanged = new vscode.EventEmitter<void>();
  /** Fires when a source's deployments and drift have been (re)loaded. */
  readonly onDidLoadDeployments = this.loadedChanged.event;
  private readonly sourcesLoaded = new vscode.EventEmitter<void>();
  /** Fires when the workspace's sources have been (re)loaded. */
  readonly onDidLoadSources = this.sourcesLoaded.event;
  connection?: Connection;
  /** The source nodes of the last load, so one source's line can be redrawn alone. */
  private roots: SourceNode[] = [];
  /** Each listed node's parent, so a node deep in a source can be revealed. */
  private readonly parents = new WeakMap<SourceNode, SourceNode>();
  /** The root nodes a reload just made, which the view's next read of the root takes instead of loading again. */
  private fresh?: SourceNode[];
  /** Where each source stands, by folder, shown on its line; set by the inner loop. */
  stateOf: (root: string) => SourceState | undefined = () => undefined;
  /** Whether a crew has a fitness run in progress, by namespace and crew; its items then hide Run Fitness. */
  fitnessBusy: (namespace: string, crew: string) => boolean = () => false;
  /** Shows a line above the view's items, such as "Still reading from lab...", or clears it; set to the view's message. */
  onMessage: (text: string | undefined) => void = () => undefined;
  /** Tells the view which namespaces its deployments were read from. */
  onScope: (scope: string | undefined) => void = () => undefined;
  /** Says on the view when a read from the cluster takes a while. */
  readonly reading = new ReadingNotice(
    (text) => this.onMessage(text),
    () => (this.connection ?? this.connectTo()).context,
  );
  private everLoaded = false;
  /** Told the runs read for a deployment, so the busy state follows them. */
  onRuns: (namespace: string, crew: string, runs: FitnessRun[]) => void = () => undefined;

  constructor(
    private readonly service: SourceService,
    private readonly connectTo: () => Connection = () => connect(),
  ) {}

  /** Redraws the view, loading the workspace's sources again. */
  refresh(): void {
    this.fresh = undefined;
    this.changed.fire(undefined);
  }

  /** Redraws the view from the sources already loaded, as when a crew's fitness state changes. */
  redraw(): void {
    this.fresh = this.roots.length ? this.roots : undefined;
    this.changed.fire(undefined);
  }

  /** Redraws one source's line, as when its state changes, without loading the workspace again. */
  refreshSource(root: string): void {
    const node = this.roots.find((n) => n.kind === 'source' && n.entry.source.root === root);
    if (node) this.changed.fire(node);
  }

  /** The workspace's sources: those last loaded, or a fresh load when there are none. */
  async entries(): Promise<SourceEntry[]> {
    if (this.loadedEntries.length === 0) await this.loadRoot();
    return this.loadedEntries;
  }

  /** Loads the sources again and redraws the view; resolves to the new source nodes, for revealing one. */
  async reload(): Promise<SourceNode[]> {
    const nodes = await this.loadRoot();
    this.fresh = nodes;
    this.changed.fire(undefined);
    return nodes;
  }

  /** The deployments of a source, with their drift, from the last time it was expanded. */
  deploymentsOf(root: string): DeploymentNode[] {
    return this.loaded.get(root) ?? [];
  }

  /** Whether the workspace's sources have loaded at least once, so `known` is not just empty for want of a load. */
  get hasLoaded(): boolean {
    return this.everLoaded;
  }

  /** The sources from the last load, for pickers. */
  get known(): SourceEntry[] {
    return this.loadedEntries;
  }

  async getChildren(node?: SourceNode): Promise<SourceNode[]> {
    if (!node) return markRepeats(this.takeFresh() ?? (await this.loadRoot()), (c) => this.rowOf(c).id);
    const children = await this.childrenOf(node);
    const parentId = this.rowOf(node).id;
    for (const child of children) {
      this.parents.set(child, node);
      // A message has no identity of its own, so two sources with the same line (Not deployed in lab) would collide: its id is its parent's too.
      if (child.kind === 'message' && !child.id) child.id = pathId(parentId, child.text);
    }
    return markRepeats(children, (c) => this.rowOf(c).id);
  }

  private childrenOf(node: SourceNode): Promise<SourceNode[]> | SourceNode[] {
    if (node.kind === 'source') return this.loadSource(node.entry);
    if (node.kind === 'deployment') return deploymentChildren(node);
    if (node.kind === 'fitness') return this.loadRuns(node);
    if (node.kind === 'declSection') return node.items.map((item, i) => ({ kind: 'declared', entry: node.entry, item, occurrence: occurrenceOf(node.items, i) }));
    return [];
  }

  /** A node's parent as the view listed it, so any node can be revealed; else its source. Sources are the roots. */
  getParent(node: SourceNode): SourceNode | undefined {
    return this.parents.get(node) ?? (node.kind === 'source' || node.kind === 'message' ? undefined : { kind: 'source', entry: node.entry });
  }

  /**
   * The node that stands for a file or folder of a crew source: the object a manifest file
   * declares first (the Crew when the file holds it), else the source itself. Undefined
   * when the path is in no crew source.
   */
  async nodeForPath(fsPath: string): Promise<SourceNode | undefined> {
    const entry = sourceOf(await this.entries(), fsPath);
    const source = entry && this.roots.find((n) => n.kind === 'source' && n.entry.source.root === entry.source.root);
    if (!source) return undefined;
    if (fsPath === entry.source.root) return source;
    const top = await this.getChildren(source);
    const sections = top.filter((n) => n.kind === 'declSection');
    const declared = [...top, ...(await Promise.all(sections.map((n) => this.getChildren(n)))).flat()];
    return declared.find((n) => n.kind === 'declared' && n.item.file === fsPath) ?? source;
  }

  /** The node of a source's group, for revealing it; the source itself for a group the source tree does not have, such as deployment. */
  async sectionNode(root: string, section: string): Promise<SourceNode | undefined> {
    await this.entries();
    const source = this.roots.find((n) => n.kind === 'source' && n.entry.source.root === root);
    if (!source) return undefined;
    const children = await this.getChildren(source);
    return children.find((n) => n.kind === 'declSection' && n.section === section) ?? source;
  }

  getTreeItem(node: SourceNode): vscode.TreeItem {
    return withRepeat(finishRow(this.rowOf(node), sourceKind(node)), node);
  }

  private rowOf(node: SourceNode): vscode.TreeItem {
    switch (node.kind) {
      case 'source':
        return sourceItem(node, this.stateOf(node.entry.source.root), this.sourceBusy(node.entry));
      case 'deployment':
        return deploymentItem(node, this.busy(node.deployment));
      case 'resource':
        return resourceItem(node);
      case 'fitness':
        return fitnessItem(node, this.busy(node.deployment));
      case 'run':
        return runItem(node);
      case 'declSection':
        return declSectionItem(node);
      case 'declared':
        return declaredItem(node);
      default:
        return messageItem(node);
    }
  }

  private takeFresh(): SourceNode[] | undefined {
    const nodes = this.fresh;
    this.fresh = undefined;
    return nodes;
  }

  private busy(d: Deployment): boolean {
    return this.fitnessBusy(d.namespace, d.crew.name);
  }

  /** A source is busy when one of its loaded deployments has a fitness run in progress. */
  private sourceBusy(entry: SourceEntry): boolean {
    return this.deploymentsOf(entry.source.root).some((n) => this.busy(n.deployment));
  }

  private async loadRoot(): Promise<SourceNode[]> {
    try {
      this.loadedEntries = await this.service.load();
    } catch (err) {
      this.loadedEntries = [];
      return errorNodes(err);
    }
    this.roots = this.loadedEntries.map((entry) => ({ kind: 'source', entry }));
    this.everLoaded = true;
    this.sourcesLoaded.fire();
    return this.roots;
  }

  /** What a source declares, then where it is deployed. */
  private async loadSource(entry: SourceEntry): Promise<SourceNode[]> {
    if (entry.error) return errorNodes(entry.error, entry.errorAt);
    const [declared, deployments] = await Promise.all([this.loadDeclarations(entry), this.loadDeployments(entry)]);
    return [...declared, ...deployments];
  }

  private async loadDeclarations(entry: SourceEntry): Promise<SourceNode[]> {
    try {
      const { crew, sections } = await this.service.declarations(entry);
      const crewNode: SourceNode[] = crew ? [{ kind: 'declared', entry, item: crew }] : [];
      return [...crewNode, ...sections.map((s): SourceNode => ({ kind: 'declSection', entry, ...s }))];
    } catch (err) {
      return errorNodes(err);
    }
  }

  /** Loads a source's deployments and their drift, for the tree and for the status bar. */
  loadDeployments(entry: SourceEntry): Promise<SourceNode[]> {
    return this.reading.track(() => this.readDeployments(entry));
  }

  private async readDeployments(entry: SourceEntry): Promise<SourceNode[]> {
    try {
      this.connection = this.connectTo();
      const connection = this.connection;
      const listing = await listCrewsEach(connection.client, namespaceScope(connection));
      this.onScope(listing.scope);
      const deployments = this.service.deployments(entry, listing.crews);
      const nodes = await Promise.all(deployments.map((deployment) => this.withDrift(entry, deployment, connection)));
      this.loaded.set(entry.source.root, nodes as DeploymentNode[]);
      this.loadedChanged.fire();
      return nodes.length ? nodes : [{ kind: 'message', text: `Not deployed in ${connection.context}`, icon: 'circle-slash' }];
    } catch (err) {
      this.loaded.delete(entry.source.root);
      this.loadedChanged.fire();
      return errorNodes(err);
    }
  }

  private async loadRuns(node: Extract<SourceNode, { kind: 'fitness' }>): Promise<SourceNode[]> {
    try {
      const connection = this.connection ?? this.connectTo();
      const runs = await this.service.runs(node.deployment, connection.client);
      this.onRuns(node.deployment.namespace, node.deployment.crew.name, runs);
      if (runs.length === 0) return [{ kind: 'message', text: 'No fitness runs yet', icon: 'info' }];
      return runs.map((run) => ({ kind: 'run', entry: node.entry, deployment: node.deployment, run }));
    } catch (err) {
      return errorNodes(err);
    }
  }

  private async withDrift(entry: SourceEntry, deployment: Deployment, connection: Connection): Promise<SourceNode> {
    const { flux, fluxError } = await this.fluxOf(deployment, connection);
    try {
      return { kind: 'deployment', entry, deployment, flux, fluxError, drift: await this.service.drift(entry, deployment, connection.client, flux) };
    } catch (err) {
      return { kind: 'deployment', entry, deployment, flux, fluxError, error: errorText(err) };
    }
  }

  /** The HelmRelease state; a workshop account may not read HelmReleases, which is not an error for the tree. */
  private async fluxOf(deployment: Deployment, connection: Connection): Promise<{ flux?: FluxState; fluxError?: string }> {
    if (deployment.channel !== 'flux') return {};
    try {
      return { flux: await this.service.flux(deployment, connection.client) };
    } catch (err) {
      return { fluxError: errorText(err) };
    }
  }
}

function deploymentChildren(node: Extract<SourceNode, { kind: 'deployment' }>): SourceNode[] {
  const fitness: SourceNode = { kind: 'fitness', entry: node.entry, deployment: node.deployment };
  if (node.error) return [{ kind: 'message', text: node.error }, fitness];
  return [...(node.drift ?? []).map((drift): SourceNode => ({ kind: 'resource', entry: node.entry, deployment: node.deployment, drift })), fitness];
}

/** The suffix a node's context value carries while its crew has a fitness run in progress, which hides Run Fitness. */
const running = (busy: boolean) => (busy ? '-running' : '');

function fitnessItem(node: Extract<SourceNode, { kind: 'fitness' }>, busy: boolean): vscode.TreeItem {
  const item = new vscode.TreeItem('Fitness', vscode.TreeItemCollapsibleState.Collapsed);
  item.id = `fitness:${node.entry.source.root}:${node.deployment.namespace}`;
  item.iconPath = new vscode.ThemeIcon('beaker');
  item.description = busy ? 'run in progress' : undefined;
  item.tooltip = busy ? 'Fitness: a run is in progress' : 'Fitness: scenarios and runs';
  item.contextValue = `fitness${running(busy)}`;
  item.command = { command: 'crewforge.openFitnessDashboard', title: 'Open Fitness Dashboard', arguments: [node] };
  return item;
}

const RUN_ICONS: Record<string, [string, string?]> = {
  Passed: ['pass', 'testing.iconPassed'],
  Completed: ['pass', 'testing.iconPassed'],
  Failed: ['error', 'testing.iconFailed'],
  Error: ['error', 'testing.iconErrored'],
  Cancelled: ['circle-slash', 'testing.iconSkipped'],
  Paused: ['debug-pause'],
};

function runItem(node: Extract<SourceNode, { kind: 'run' }>): vscode.TreeItem {
  const { run } = node;
  const item = new vscode.TreeItem(run.name, vscode.TreeItemCollapsibleState.None);
  item.id = `run:${node.entry.source.root}:${node.deployment.namespace}:${run.name}`;
  item.description = runSummary(run);
  const error = run.error ? `\n${run.error}` : '';
  item.tooltip = rowTip(`${run.name}: ${runSummary(run)}${error}`);
  const [icon, color] = RUN_ICONS[run.phase] ?? (isRunning(run) ? ['sync~spin'] : ['circle-outline']);
  item.iconPath = new vscode.ThemeIcon(icon, color ? new vscode.ThemeColor(color) : undefined);
  item.contextValue = 'run';
  item.command = { command: 'crewforge.openFitnessDashboard', title: 'Open Fitness Dashboard', arguments: [node] };
  return item;
}

/** A group's label and icon in Crew Sources; its fitness group holds scenarios, apart from the runs under each deployment. */
function sectionInfo(section: DeclaredSection): GroupInfo {
  return section === 'fitness' ? { ...GROUPS.fitness, label: 'Fitness', rule: 'The fitness scenarios the source declares: its suites, and the scripts in its fitness folder.' } : GROUPS[section];
}

function declSectionItem(node: Extract<SourceNode, { kind: 'declSection' }>): vscode.TreeItem {
  const info = sectionInfo(node.section);
  const { label, icon, rule } = info;
  const empty = node.items.length === 0;
  const item = new vscode.TreeItem(label, empty ? vscode.TreeItemCollapsibleState.None : vscode.TreeItemCollapsibleState.Collapsed);
  item.description = empty ? emptyLine(info) : String(node.items.length);
  item.tooltip = rowTip(rule);
  item.iconPath = new vscode.ThemeIcon(icon);
  item.id = `declSection:${node.entry.source.root}:${node.section}`;
  item.contextValue = `declSection-${node.section}`;
  return item;
}

/** One declared object; clicking it opens the object's page, whose Source tab opens its file. */
function declaredItem(node: Extract<SourceNode, { kind: 'declared' }>): vscode.TreeItem {
  const declared = node.item;
  const root = node.entry.source.root;
  const crew = node.entry.crewName;
  const named = declared.object && declared.object.kind !== 'Crew' ? declared.object.name : undefined;
  // The same short name as under a live crew; the Kubernetes name is in the tooltip, and is what Copy Name copies.
  const shown = crew && named && declared.label === named ? shortName(crew, named) : declared.label;
  const item = new vscode.TreeItem(shown, vscode.TreeItemCollapsibleState.None);
  item.id = declaredId(root, declared, node.occurrence);
  item.description = declared.status;
  item.tooltip = rowTip(shown === declared.label ? declared.tooltip : `${declared.tooltip}\nKubernetes name: ${named}`);
  item.iconPath = new vscode.ThemeIcon(declared.icon, declared.warn ? new vscode.ThemeColor('list.warningForeground') : undefined);
  item.contextValue = declaredContext(declared);
  if (declared.object) item.command = { command: 'crewforge.openObjectPage', title: 'Open', arguments: [node] };
  else if (declared.file) item.command = openAt(declared.file, declared.line);
  return item;
}

/** How many objects before `index` share its file, kind and name: the number that tells two of them apart. */
export function occurrenceOf(items: DeclaredItem[], index: number): number {
  const same = (a: DeclaredItem, b: DeclaredItem): boolean => a.file === b.file && a.object?.kind === b.object?.kind && a.object?.name === b.object?.name;
  return items.slice(0, index).filter((other) => same(other, items[index])).length;
}

/** A declared row's id: its source, what it is (kind and name), its label and file, and which of several alike it is; never a line, which an edit moves. */
export function declaredId(root: string, declared: DeclaredItem, occurrence = 0): string {
  const what = declared.object ? `${declared.object.kind}/${declared.object.name}` : declared.icon;
  const nth = occurrence > 0 ? `#${occurrence}` : '';
  return `declared:${root}:${what}:${declared.label}:${declared.file ?? ''}${nth}`;
}

/** A scenario has its own menu; an object the source declares in a file can be removed from it. */
function declaredContext(declared: DeclaredItem): string {
  if (declared.scenario) return 'declared-scenario';
  return declared.object && declared.file ? `declared-object:${declared.object.kind}` : 'declared';
}

/** The command that opens a file with the cursor at the start of a line. */
export function openAt(file: string, line: number): vscode.Command {
  const at = new vscode.Range(line, 0, line, 0);
  return { command: 'vscode.open', title: 'Open', arguments: [vscode.Uri.file(file), { selection: at }] };
}

/** The context value of a source row: its kind, whether it is deployed, whether it changed since, and whether a run is going. */
export function sourceContext(kind: string, state: SourceState | undefined, busy: boolean): string {
  return `source-${kind}${state?.deployed ? '-deployed' : ''}${state?.changed ? '-changed' : ''}${running(busy)}`;
}

/** A source's row: its name and where it stands in a word or two; the page a click opens has the rest. */
/** What a source row's tooltip says after its title: where it stands and, when it differs, what differs. */
function stateTip(state?: SourceState): string {
  if (!state) return 'checking where it stands';
  return state.detail ? `${state.text} (${state.detail})` : state.text;
}

/** The icon of a source row: a delta when the source differs from what is deployed, else its kind. */
function sourceIcon(kind: string, state: SourceState | undefined): string {
  if (state?.changed) return 'diff';
  return kind === 'helm' ? 'package' : 'files';
}

function sourceItem(node: Extract<SourceNode, { kind: 'source' }>, state: SourceState | undefined, busy: boolean): vscode.TreeItem {
  const { entry } = node;
  const item = new vscode.TreeItem(sourceTitle(entry), vscode.TreeItemCollapsibleState.Collapsed);
  item.id = `source:${entry.source.root}`;
  item.description = state?.text;
  item.tooltip = rowTip(`${sourceTitle(entry)}: ${stateTip(state)}`);
  item.iconPath = new vscode.ThemeIcon(sourceIcon(entry.source.kind, state));
  item.contextValue = sourceContext(entry.source.kind, state, busy);
  item.command = { command: 'crewforge.openCrewDashboard', title: 'Open', arguments: [node] };
  return item;
}

function deploymentItem(node: Extract<SourceNode, { kind: 'deployment' }>, busy: boolean): vscode.TreeItem {
  const { deployment } = node;
  const item = new vscode.TreeItem(deployment.namespace, vscode.TreeItemCollapsibleState.Collapsed);
  item.id = `deployment:${node.entry.source.root}:${deployment.namespace}`;
  const drift = node.error ? 'cannot compare' : summarize(node.drift ?? []);
  item.description = drift === 'in sync' ? 'In sync' : drift;
  item.tooltip = rowTip(`${deployment.namespace}: ${drift}`);
  const inSync = drift === 'in sync';
  item.iconPath = new vscode.ThemeIcon(inSync ? 'pass' : 'diff', new vscode.ThemeColor(inSync ? 'testing.iconPassed' : 'list.warningForeground'));
  item.contextValue = `deployment-${deployment.channel}${running(busy)}`;
  return item;
}

function resourceItem(node: Extract<SourceNode, { kind: 'resource' }>): vscode.TreeItem {
  const { drift } = node;
  const item = new vscode.TreeItem(`${drift.kind}/${drift.name}`, vscode.TreeItemCollapsibleState.None);
  item.id = `resource:${node.entry.source.root}:${node.deployment.namespace}:${drift.kind}/${drift.name}`;
  const { text, icon, color } = DRIFT_STATES[drift.state];
  item.description = text;
  item.tooltip = rowTip(`${drift.kind} ${drift.name}: ${text}`);
  item.iconPath = new vscode.ThemeIcon(icon, new vscode.ThemeColor(color));
  item.contextValue = `resource-${drift.state}`;
  item.command = { command: 'crewforge.showDrift', title: 'Compare with Live', arguments: [node] };
  return item;
}

function messageItem(node: Extract<SourceNode, { kind: 'message' }>): vscode.TreeItem {
  const item = new vscode.TreeItem(node.text, vscode.TreeItemCollapsibleState.None);
  item.id = node.id ?? `message:${node.text}`;
  item.tooltip = node.at ? `${node.detail ?? node.text}\n${node.at.file}:${node.at.line + 1}` : (node.detail ?? node.text);
  item.iconPath = new vscode.ThemeIcon(node.icon ?? 'warning');
  item.command = node.at ? openAt(node.at.file, node.at.line) : node.command;
  if (node.context) item.contextValue = node.context;
  return item;
}

/** A failure as tree items: see errorItems; the file and line it points at, if any, open on a click. */
function errorNodes(err: unknown, at = locationOf(err)): SourceNode[] {
  return errorRows(err, at);
}

/** What a declared row is: its object's kind, a scenario, or the crew itself. */
function declaredKind(item: Extract<SourceNode, { kind: 'declared' }>['item']): string {
  if (item.object) return item.object.kind;
  return item.scenario ? 'Scenario' : (item.description ?? 'Scenario');
}

/** What a row of Crew Sources is, in the word its hover carries; none for a message, which keeps its own text. */
export function sourceKind(node: SourceNode): string | undefined {
  switch (node.kind) {
    case 'source':
      return 'Crew source';
    case 'deployment':
      return 'Deployment';
    case 'resource':
      return node.drift.kind;
    case 'fitness':
      return 'Fitness';
    case 'run':
      return 'Fitness run';
    case 'declSection':
      return 'Group';
    case 'declared':
      return declaredKind(node.item);
    default:
      return undefined;
  }
}
