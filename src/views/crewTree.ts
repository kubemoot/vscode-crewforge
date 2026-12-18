import { markRepeats, pathId, withRepeat } from './treeIds';
import * as vscode from 'vscode';
import { connect, namespaceScope, type Connection } from '../connection';
import { loadCrewDetails, type CrewDetails } from '../crew/details';
import type { Group } from '../crew/groups';
import { readToolCatalog, type ToolCatalog } from '../crew/toolCatalog';
import { scenarioChanges } from '../fitness/deployed';
import { titleOf } from '../crew/displayName';
import { isConnectionProblem } from '../k8s/request';
import { ALL_MOOTS, listCrewsEach, type CrewListing, type CrewSummary } from '../k8s/crews';
import { listMoots, mootsServed, NO_MOOTS, type MootSummary } from '../k8s/moot';
import { canAnswer, CAPACITY_CONDITION, conditionOf } from '../k8s/crewState';
import { channelOf } from '../source/deployments';
import { discoverKinds, type KubemootKind } from '../source/live';
import { MEMORY_CONTEXT, mootContext } from '../actionModel';
import { bucketTools, leafKind, memberItem, membersOf, readyIcon, sectionItem, sectionsOf, toolBucketItem, toolServerItem, toolsOfServer, type DetailNode } from './crewDetailsTree';
import { ERROR_ROW, errorDetail, errorLabel, errorText, type MessageNode } from './errors';
import { errorRows, failureOf } from './errorReport';
import { ReadingNotice } from './readingNotice';
import { finishRow, crewDescription, crewTooltip, groupByNamespace, mootDescription, mootTooltip, sortCrews, type NamespaceGroup } from './treeModel';
import { withDeadline } from './deadline';

export type CrewNode =
  | { kind: 'namespace'; group: NamespaceGroup }
  | { kind: 'crew'; crew: CrewSummary }
  | DetailNode
  | MessageNode;

/** What a read of the Moots found: a cluster that cannot be reached (with why), nothing in it, or something to list. */
export type CrewsState = 'unreachable' | 'empty' | 'ready';

export type LiveCrewNode = Extract<CrewNode, { kind: 'crew' }>;

const crewKey = (crew: CrewSummary) => `${crew.namespace}/${crew.name}`;

/** How long the gateway's tool catalog is awaited before the tree says it is unavailable: a safety net, never the normal path. */
export const CATALOG_DEADLINE_MS = 8_000;

/**
 * The Moots view: each Moot (shown by its own name) with how it stands and the crews in it, or
 * the crews as one flat list, and what each crew is made of. A row is a name and a short status;
 * the page a click opens has the rest.
 */
export class CrewTreeProvider implements vscode.TreeDataProvider<CrewNode> {
  private readonly changed = new vscode.EventEmitter<CrewNode | undefined>();
  readonly onDidChangeTreeData = this.changed.event;
  private crews: CrewSummary[] = [];
  private moots: MootSummary[] = [];
  private kinds?: Promise<Map<string, KubemootKind>>;
  private readonly details = new Map<string, CrewDetails>();
  /** The tool catalog read for a crew's details, once per read of them. */
  private readonly catalogs = new WeakMap<CrewDetails, Promise<ToolCatalog>>();
  connection?: Connection;
  /** Whether a crew has a fitness run in progress; its item then hides Run Fitness. */
  fitnessBusy: (namespace: string, crew: string) => boolean = () => false;
  /** Shows a line above the view's items, such as "Still reading from lab...", or clears it; set to the view's message. */
  onMessage: (text: string | undefined) => void = () => undefined;
  /** Tells the view which namespaces its crews were read from. */
  onScope: (scope: string | undefined) => void = () => undefined;
  /** Told when a read of the cluster has ended, and what it found, so the view's welcome text says the right thing: it is loading, cannot reach the cluster, or has nothing. */
  onLoaded: (state: CrewsState, reason?: string) => void = () => undefined;
  /** How long a tool catalog read may take before it is reported unavailable. */
  catalogDeadlineMs = CATALOG_DEADLINE_MS;
  /** Says on the view when a read from the cluster takes a while. */
  readonly reading = new ReadingNotice(
    (text) => this.onMessage(text),
    () => (this.connection ?? this.connectTo()).context,
  );
  /** The fitness scenario scripts the workspace source of a crew defines; undefined without a source. */
  sourceScenarios?: (crew: CrewSummary) => Promise<{ name: string; content: string }[] | undefined>;
  /** Whether the cluster's Kubemoot serves Moots; undefined until the first read. */
  mootsServed?: boolean;
  /** The clusters already told that their Kubemoot has no Moots, so it is said once. */
  private readonly toldNoMoots = new Set<string>();
  /** Told when a read finds the Moots changed since the last read (one made or gone), so the Crew Sources view says where its crews are deployed now. */
  onMootsChanged: () => void = () => undefined;
  private lastMoots?: string;
  /** Tells a change in the Moots since the last read, the first read being no change. */
  private noteMoots(): void {
    const now = this.moots.map((m) => `${m.name}:${m.deleting ? 'deleting' : ''}`).join(',');
    const before = this.lastMoots;
    this.lastMoots = now;
    if (before !== undefined && before !== now) this.onMootsChanged();
  }
  /** Crews grouped under their Moots; false lists them flat, one row each. */
  grouped = true;

  constructor(private readonly connectTo: () => Connection = () => connect()) {}

  refresh(): void {
    this.changed.fire(undefined);
  }

  /** The crews from the last load, for pickers. */
  get known(): CrewSummary[] {
    return this.crews;
  }

  /** The Moots from the last load, for pickers. */
  get knownMoots(): MootSummary[] {
    return this.moots;
  }

  private sayNoMoots(context: string): void {
    if (this.toldNoMoots.has(context)) return;
    this.toldNoMoots.add(context);
    void vscode.window.showInformationMessage(NO_MOOTS);
  }

  /** True while a Moot or a crew of the last read is not Ready yet, so the view reads again soon instead of waiting for Refresh. */
  get settling(): boolean {
    return this.moots.some((m) => !m.ready) || this.crews.some((c) => !c.ready && !crewSettled(c));
  }

  async getChildren(node?: CrewNode): Promise<CrewNode[]> {
    return this.reading.track(async () => markRepeats(this.withMessageIds(node, await this.childrenOf(node)), (c) => this.rowOf(c).id));
  }

  /** A message row has no id of its own: it takes its parent's, so the same line under two parents is two rows. */
  private withMessageIds(parent: CrewNode | undefined, children: CrewNode[]): CrewNode[] {
    const parentId = parent ? this.rowOf(parent).id : undefined;
    for (const child of children) if (child.kind === 'message' && !child.id) child.id = pathId(parentId, child.text);
    return children;
  }

  private async childrenOf(node?: CrewNode): Promise<CrewNode[]> {
    if (!node) return this.loadRoot();
    if (node.kind === 'namespace') return node.group.crews.length ? [...node.group.crews.map((crew) => ({ kind: 'crew' as const, crew })), mootMemoryRow(node)] : [noCrews(node.group)];
    if (node.kind === 'crew') return this.reading.track(() => this.loadCrew(node.crew));
    if (node.kind === 'section') return membersOf(node);
    if (node.kind === 'toolServer') return toolsOfServer(node);
    if (node.kind === 'toolBucket') return this.reading.track(async () => bucketTools(node, await this.catalogOf(node.details)));
    return [];
  }

  /**
   * The gateway's tool catalog, read once per read of the crew's details and only when a group needs it. The read is
   * bounded: past the deadline the answer is "unavailable" with the reason, so no group ever spins without an end.
   */
  private catalogOf(details: CrewDetails): Promise<ToolCatalog> {
    let catalog = this.catalogs.get(details);
    if (!catalog) {
      const read = readToolCatalog((this.connection ?? this.connectTo()).client, details.gateway);
      catalog = withDeadline(read, this.catalogDeadlineMs, (): ToolCatalog => ({ gateway: details.gateway?.metadata.name, unreadable: 'the gateway did not answer in time' }));
      this.catalogs.set(details, catalog);
    }
    return catalog;
  }

  /** The gateway's tool catalog for a crew, read when a tool's page is opened; the tree rows of a server's tools read nothing. */
  async catalogFor(crew: CrewSummary): Promise<ToolCatalog> {
    return this.catalogOf(this.details.get(crewKey(crew)) ?? (await this.detailsOf(crew)));
  }

  /** A group of a crew as its node, reading the crew's details, so the group can be revealed. */
  async sectionNode(crew: CrewSummary, section: Group): Promise<CrewNode> {
    return { kind: 'section', crew, section, details: await this.detailsOf(crew) };
  }

  /** A crew's Moot, so a crew can be revealed, and a group's crew; Moots and messages are roots. */
  getParent(node: CrewNode): CrewNode | undefined {
    if (node.kind === 'section' || node.kind === 'toolServer' || node.kind === 'toolBucket') return { kind: 'crew', crew: node.crew };
    if (node.kind !== 'crew' || !this.grouped) return undefined;
    const group = groupByNamespace(this.crews, this.moots).find((g) => g.namespace === node.crew.namespace);
    return group && { kind: 'namespace', group };
  }

  /** A Moot's node after reading the Moots again; undefined when the view does not list it. */
  async mootNodeFor(name: string): Promise<CrewNode | undefined> {
    await this.loadRoot();
    const group = groupByNamespace(this.crews, this.moots).find((g) => g.moot?.name === name);
    return group && { kind: 'namespace', group };
  }

  /** The crew's node after reading the crews again; undefined when the view does not list it, as with a namespace filter. */
  async nodeFor(namespace: string, name: string): Promise<LiveCrewNode | undefined> {
    await this.loadRoot();
    const crew = this.crews.find((c) => c.namespace === namespace && c.name === name);
    return crew && { kind: 'crew', crew };
  }

  getTreeItem(node: CrewNode): vscode.TreeItem {
    return withRepeat(finishRow(this.rowOf(node), crewKind(node)), node);
  }

  private rowOf(node: CrewNode): vscode.TreeItem {
    switch (node.kind) {
      case 'namespace':
        return namespaceItem(node.group, this.mootsServed !== false);
      case 'crew':
        return crewItem(node.crew, { busy: this.fitnessBusy(node.crew.namespace, node.crew.name), moot: this.grouped ? undefined : this.mootNameOf(node.crew) });
      case 'section':
        return sectionItem(node);
      case 'toolServer':
        return toolServerItem(node);
      case 'toolBucket':
        return toolBucketItem(node);
      case 'member':
        return memberItem(node);
      default:
        return messageItem(node);
    }
  }

  /** The name of the Moot that owns a namespace, for a crew listed flat; the namespace's own name when none is listed. */
  private mootNameOf(crew: CrewSummary): string {
    return this.moots.find((m) => m.namespace === crew.namespace)?.name ?? crew.namespace;
  }

  /** The crew's Agents, PromptModules, Skills, and so on, read fresh from the cluster. */
  async detailsOf(crew: CrewSummary): Promise<CrewDetails> {
    const connection = this.connection ?? this.connectTo();
    this.kinds ??= discoverKinds(connection.client);
    const kinds = this.kinds;
    kinds.catch(() => {
      if (this.kinds === kinds) this.kinds = undefined;
    });
    const details = await loadCrewDetails(connection.client, await kinds, crew.namespace, crew.name);
    // A run's own objects are not scenario ConfigMaps, so a run in progress changes neither side of the comparison.
    const changes = await this.scenarioChanges(crew, details);
    details.scenarioChanges = changes;
    details.scenariosChanged = changes && changes.added.length + changes.removed.length + changes.edited.length > 0;
    this.details.set(crewKey(crew), details);
    return details;
  }

  /** Whether the open source's scenarios differ from those the crew carries; unknown without a source, or when it cannot be read. */
  private async scenarioChanges(crew: CrewSummary, details: CrewDetails): Promise<ReturnType<typeof scenarioChanges> | undefined> {
    const source = await this.sourceScenarios?.(crew).catch(() => undefined);
    return source && scenarioChanges(details.scenarios ?? [], source);
  }

  private async loadCrew(crew: CrewSummary): Promise<CrewNode[]> {
    try {
      const details = await this.detailsOf(crew);
      const problems = details.problems.map((p): CrewNode => ({ kind: 'message', text: errorLabel(`Cannot read ${p}`), detail: p, context: ERROR_ROW, report: failureOf(new Error(`Cannot read ${p}`)) }));
      return [...sectionsOf(crew, details), crewMemoryRow(crew), ...problems];
    } catch (err) {
      return errorRows(err);
    }
  }

  private async loadRoot(): Promise<CrewNode[]> {
    let failed: CrewListing['failed'];
    let scope: string;
    try {
      this.connection = this.connectTo();
      this.kinds = undefined;
      ({ crews: this.crews, failed, scope } = await listCrewsEach(this.connection.client, namespaceScope(this.connection)));
      this.onScope(scope);
    } catch (err) {
      this.crews = [];
      this.moots = [];
      this.onScope(undefined);
      // A cluster that cannot be reached is said by the view's welcome text and once in a notification, not as rows.
      if (isConnectionProblem(err)) {
        this.onLoaded('unreachable', errorText(err));
        return [];
      }
      this.onLoaded('ready');
      return errorRows(err);
    }
    const unread = failed.map(({ namespace, error }): CrewNode => ({ kind: 'message', text: `Cannot read ${namespace}: ${errorLabel(errorText(error))}`, detail: errorDetail(error), context: ERROR_ROW, report: failureOf(error) }));
    this.mootsServed = await mootsServed(this.connection.client);
    if (!this.mootsServed) this.sayNoMoots(this.connection.context);
    this.moots = this.mootsServed ? await listMoots(this.connection.client, mootNamespaces(this.connection, scope)).catch((): MootSummary[] => []) : [];
    this.noteMoots();
    const crews = this.grouped
      ? groupByNamespace(this.crews, this.moots).map((group): CrewNode => ({ kind: 'namespace', group }))
      : sortCrews(this.crews).map((crew): CrewNode => ({ kind: 'crew', crew }));
    this.onLoaded(crews.length === 0 && unread.length === 0 ? 'empty' : 'ready');
    return [...unread, ...crews];
  }
}

/** The namespaces to read Moots from: those the crews were read from, or every namespace when the crews were read from all of them. */
function mootNamespaces(connection: Connection, scope: string): string[] {
  return scope.startsWith(ALL_MOOTS) ? [] : namespaceScope(connection).namespaces;
}

/**
 * A Moot in the tree: its name and how it stands. A namespace with crews and no Moot object yet is
 * shown by its name as starting. A click opens the Moot's page.
 */
function namespaceItem(group: NamespaceGroup, mootsServed = true): vscode.TreeItem {
  const crews = group.crews.length;
  const name = group.moot?.name ?? group.namespace;
  const item = new vscode.TreeItem(name, vscode.TreeItemCollapsibleState.Expanded);
  item.id = `namespace:${group.namespace}`;
  item.description = group.moot ? mootDescription(group.moot) : groupWithoutMoot(crews, mootsServed);
  item.tooltip = group.moot ? mootTooltip(group.moot) : `${name}: Starting`;
  item.iconPath = new vscode.ThemeIcon(mootsServed || group.moot ? 'broadcast' : 'folder');
  item.contextValue = mootContext(group.moot !== undefined, crews, group.moot?.deleting);
  item.command = { command: 'crewforge.openMootPage', title: 'Open', arguments: [{ kind: 'namespace', group }] };
  return item;
}

/** The row under a crew that opens its memory: the facts it learned, to search, change, export and import. */
function crewMemoryRow(crew: CrewSummary): CrewNode {
  return { kind: 'message', id: `memory:${crew.namespace}/${crew.name}`, text: 'Memory', icon: 'database', detail: 'Memory: what this crew learned and keeps.', command: { command: 'crewforge.openCrewMemory', title: 'Open', arguments: [{ kind: 'crew', crew }] }, context: MEMORY_CONTEXT.crew, target: { kind: 'crew', crew } as CrewNode };
}

/** The row under a Moot that opens the memory its crews share. */
function mootMemoryRow(node: Extract<CrewNode, { kind: 'namespace' }>): CrewNode {
  return { kind: 'message', id: `memory:moot:${node.group.namespace}`, text: 'Moot memory', icon: 'database', detail: "Moot memory: what this Moot's crews share.", command: { command: 'crewforge.openCrewMemory', title: 'Open', arguments: [node] }, context: MEMORY_CONTEXT.moot, target: node };
}

/** A crew that waits on something polling will not change: an accelerator it is waiting for, or a failure it reported. */
function crewSettled(crew: CrewSummary): boolean {
  return crew.phase === 'Error' || crew.phase === 'WaitingForCapacity' || conditionOf(crew, CAPACITY_CONDITION)?.status === 'False';
}

/** What a group with no Moot object says: starting where Moots exist, else how many crews it holds. */
function groupWithoutMoot(crews: number, mootsServed: boolean): string {
  if (mootsServed) return 'Starting';
  return crews === 1 ? '1 crew' : `${crews} crews`;
}

/** The one child of a Moot with no crews: a plain line, so the Moot is a row like any other. */
function noCrews(group: NamespaceGroup): CrewNode {
  return { kind: 'message', text: 'No crews yet', icon: 'info', id: `no-crews:${group.namespace}`, detail: 'Add a crew with Deploy to Moot, or Create Crew Here.' };
}

function messageItem(node: Extract<CrewNode, { kind: 'message' }>): vscode.TreeItem {
  const item = new vscode.TreeItem(node.text, vscode.TreeItemCollapsibleState.None);
  item.id = node.id ?? `message:${node.text}`;
  item.tooltip = node.detail ?? node.text;
  item.iconPath = new vscode.ThemeIcon(node.icon ?? 'warning');
  item.command = node.command;
  if (node.context) item.contextValue = node.context;
  return item;
}

/** The context value that picks a crew's menu: Flux-managed crews change through git. */
export function crewContext(crew: CrewSummary): string {
  return channelOf(crew) === 'flux' ? 'crew-flux' : 'crew';
}

/** How a crew's row reads beyond the crew itself. */
interface CrewRow {
  busy: boolean;
  /** In the flat list: the Moot the crew is in, shown before its status. */
  moot?: string;
}

function crewItem(crew: CrewSummary, row: CrewRow): vscode.TreeItem {
  const item = new vscode.TreeItem(titleOf(crew), vscode.TreeItemCollapsibleState.Collapsed);
  item.id = `crew:${crew.namespace}/${crew.name}`;
  item.description = crewDescription(crew, row.moot);
  item.tooltip = crewTooltip(crew);
  item.contextValue = `${crewContext(crew)}${row.busy ? '-running' : ''}`;
  const { icon, color } = readyIcon(canAnswer(crew).ok);
  item.iconPath = new vscode.ThemeIcon(icon, color ? new vscode.ThemeColor(color) : undefined);
  item.command = { command: 'crewforge.openCrewDashboard', title: 'Open', arguments: [{ kind: 'crew', crew }] };
  return item;
}

const CREW_KINDS: Partial<Record<CrewNode['kind'], string>> = { namespace: 'Moot', crew: 'Crew', section: 'Group', toolServer: 'MCP server', toolBucket: 'Tools' };

/** What a row of the Moots view is, in the word its hover carries; none for a message, which keeps its own text. */
export function crewKind(node: CrewNode): string | undefined {
  if (node.kind === 'member') return node.view.ref?.kind ?? node.view.missing?.kind ?? leafKind(node.view);
  return CREW_KINDS[node.kind];
}
