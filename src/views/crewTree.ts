import * as vscode from 'vscode';
import { TERMS } from '../definitions';
import { connect, namespaceScope, type Connection } from '../connection';
import { loadCrewDetails, type CrewDetails } from '../crew/details';
import type { Group } from '../crew/groups';
import { readToolCatalog, type ToolCatalog } from '../crew/toolCatalog';
import { scenariosDiffer } from '../fitness/deployed';
import { titleOf } from '../crew/displayName';
import { listCrewsEach, type CrewListing, type CrewSummary } from '../k8s/crews';
import { listMoots, type MootSummary } from '../k8s/moot';
import { canAnswer } from '../k8s/crewState';
import { channelOf } from '../source/deployments';
import { discoverKinds, type KubemootKind } from '../source/live';
import { memberItem, membersOf, readyIcon, sectionItem, sectionsOf, type DetailNode } from './crewDetailsTree';
import { errorDetail, errorItems, errorLabel, errorText, type MessageNode } from './errors';
import { ReadingNotice } from './readingNotice';
import { crewDescription, crewTooltip, groupByNamespace, mootDescription, mootTooltip, sortCrews, type NamespaceGroup } from './treeModel';

export type CrewNode =
  | { kind: 'connection'; label: string; tooltip: string }
  | { kind: 'namespace'; group: NamespaceGroup }
  | { kind: 'crew'; crew: CrewSummary }
  | { kind: 'moot'; moot: MootSummary }
  | DetailNode
  | MessageNode;

export type LiveCrewNode = Extract<CrewNode, { kind: 'crew' }>;

const crewKey = (crew: CrewSummary) => `${crew.namespace}/${crew.name}`;

/**
 * The Moots view: each Moot (shown by its namespace's name) with its state and the crews in it, or
 * the crews as one flat list, and what each crew is made of.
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
  /** The first item: what the view is connected to, which opens the Crews Overview; none until set. */
  connectionItem: () => { label: string; tooltip: string } | undefined = () => undefined;
  /** Whether a crew has a fitness run in progress; its item then hides Run Fitness. */
  fitnessBusy: (namespace: string, crew: string) => boolean = () => false;
  /** Shows a line above the view's items, such as "Still reading from lab...", or clears it; set to the view's message. */
  onMessage: (text: string | undefined) => void = () => undefined;
  /** Tells the view which namespaces its crews were read from. */
  onScope: (scope: string | undefined) => void = () => undefined;
  /** Says on the view when a read from the cluster takes a while. */
  readonly reading = new ReadingNotice(
    (text) => this.onMessage(text),
    () => (this.connection ?? this.connectTo()).context,
  );
  /** The fitness scenario scripts the workspace source of a crew defines; undefined without a source. */
  sourceScenarios?: (crew: CrewSummary) => Promise<{ name: string; content: string }[] | undefined>;
  /** Crews grouped under their Moots; false lists them flat, one row each. */
  grouped = true;
  /** Whether a workspace source renders a crew, shown on its line; unknown (nothing shown) until set. */
  sourceOpen?: (crew: CrewSummary) => boolean | undefined;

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

  async getChildren(node?: CrewNode): Promise<CrewNode[]> {
    if (!node) return this.reading.track(() => this.loadRoot());
    if (node.kind === 'namespace') return node.group.crews.map((crew) => ({ kind: 'crew' as const, crew }));
    if (node.kind === 'crew') return this.reading.track(() => this.loadCrew(node.crew));
    if (node.kind === 'section') return node.section === 'tools' && node.details.tools.length ? this.reading.track(() => this.toolMembers(node)) : membersOf(node);
    return [];
  }

  /** The tools of a crew, with where each comes from, after reading the gateway's tool catalog. */
  private async toolMembers(node: Extract<DetailNode, { kind: 'section' }>): Promise<CrewNode[]> {
    let catalog = this.catalogs.get(node.details);
    if (!catalog) {
      catalog = readToolCatalog((this.connection ?? this.connectTo()).client, node.details.gateway);
      this.catalogs.set(node.details, catalog);
    }
    return membersOf({ ...node, catalog: await catalog });
  }

  /** A group of a crew as its node, reading the crew's details, so the group can be revealed. */
  async sectionNode(crew: CrewSummary, section: Group): Promise<CrewNode> {
    return { kind: 'section', crew, section, details: await this.detailsOf(crew) };
  }

  /** A crew's namespace, so a crew can be revealed, and a group's crew; namespaces and messages are roots. */
  getParent(node: CrewNode): CrewNode | undefined {
    if (node.kind === 'section') return { kind: 'crew', crew: node.crew };
    if ((node.kind !== 'crew' && node.kind !== 'moot') || !this.grouped) return undefined;
    const namespace = node.kind === 'crew' ? node.crew.namespace : node.moot.namespace;
    const group = groupByNamespace(this.crews, this.moots).find((g) => g.namespace === namespace);
    return group && { kind: 'namespace', group };
  }

  /** The crew's node after reading the crews again; undefined when the view does not list it, as with a namespace filter. */
  async nodeFor(namespace: string, name: string): Promise<LiveCrewNode | undefined> {
    await this.loadRoot();
    const crew = this.crews.find((c) => c.namespace === namespace && c.name === name);
    return crew && { kind: 'crew', crew };
  }

  getTreeItem(node: CrewNode): vscode.TreeItem {
    switch (node.kind) {
      case 'connection':
        return connectionItem(node);
      case 'namespace':
        return namespaceItem(node.group);
      case 'moot':
        return mootItem(node.moot, !this.grouped);
      case 'crew':
        return crewItem(node.crew, { archetype: this.details.get(crewKey(node.crew))?.archetype, busy: this.fitnessBusy(node.crew.namespace, node.crew.name), sourceOpen: this.sourceOpen?.(node.crew), flat: !this.grouped });
      case 'section':
        return sectionItem(node);
      case 'member':
        return memberItem(node);
      default:
        return messageItem(node);
    }
  }

  /** Fills a crew's tooltip on hover with what only its details tell, such as its archetype. */
  async resolveTreeItem(item: vscode.TreeItem, node: CrewNode): Promise<vscode.TreeItem> {
    if (node.kind !== 'crew') return item;
    try {
      item.tooltip = crewTooltip(node.crew, (await this.detailsOf(node.crew)).archetype);
    } catch {
      // The tooltip keeps what the Crew alone says; expanding the crew shows the error.
    }
    return item;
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
    details.scenariosChanged = await this.scenariosChanged(crew, details);
    this.details.set(crewKey(crew), details);
    return details;
  }

  /** Whether the open source's scenarios differ from those the crew carries; unknown without a source, or when it cannot be read. */
  private async scenariosChanged(crew: CrewSummary, details: CrewDetails): Promise<boolean | undefined> {
    const source = await this.sourceScenarios?.(crew).catch(() => undefined);
    return source && scenariosDiffer(details.scenarios ?? [], source);
  }

  private async loadCrew(crew: CrewSummary): Promise<CrewNode[]> {
    try {
      const details = await this.detailsOf(crew);
      const problems = details.problems.map((p): CrewNode => ({ kind: 'message', text: errorLabel(`Cannot read ${p}`), detail: p }));
      return [...sectionsOf(crew, details), ...problems];
    } catch (err) {
      return errorItems(err);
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
      return errorItems(err);
    }
    const connection = this.connectionItem();
    const head: CrewNode[] = connection ? [{ kind: 'connection', ...connection }] : [];
    const unread = failed.map(({ namespace, error }): CrewNode => ({ kind: 'message', text: `Cannot read namespace ${namespace}: ${errorLabel(errorText(error))}`, detail: errorDetail(error) }));
    this.moots = await listMoots(this.connection.client, mootNamespaces(this.connection, scope)).catch((): MootSummary[] => []);
    const crews = this.grouped
      ? groupByNamespace(this.crews, this.moots).map((group): CrewNode => ({ kind: 'namespace', group }))
      : [...this.moots.map((moot): CrewNode => ({ kind: 'moot', moot })), ...sortCrews(this.crews).map((crew): CrewNode => ({ kind: 'crew', crew }))];
    return [...head, ...unread, ...crews];
  }
}

/** The namespaces to read Moots from: those the crews were read from, or every namespace when the crews were read from all of them. */
function mootNamespaces(connection: Connection, scope: string): string[] {
  return scope.startsWith('all namespaces') ? [] : namespaceScope(connection).namespaces;
}

function connectionItem(node: Extract<CrewNode, { kind: 'connection' }>): vscode.TreeItem {
  const item = new vscode.TreeItem(node.label, vscode.TreeItemCollapsibleState.None);
  item.id = 'connection';
  item.description = 'Crews Overview';
  item.tooltip = `${TERMS.connection}\n\n${node.tooltip}`;
  item.iconPath = new vscode.ThemeIcon('plug');
  item.contextValue = 'connection';
  item.command = { command: 'crewforge.openCrewsOverview', title: 'Open Crews Overview' };
  return item;
}

/** A Moot in the tree, named by its namespace; a namespace with crews and no Moot yet says so. */
function namespaceItem(group: NamespaceGroup): vscode.TreeItem {
  const crews = group.crews.length;
  const item = new vscode.TreeItem(group.namespace, crews ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.None);
  item.id = `namespace:${group.namespace}`;
  item.description = group.moot ? mootDescription(group.moot, false) : `Starting · ${crewCount(crews)}`;
  item.tooltip = group.moot ? mootTooltip(group.moot) : `Moot ${group.namespace}\n${TERMS.mootResource}\nThe Moot is not there yet; the operator makes it when a crew appears, or Create Moot... declares it.`;
  item.iconPath = new vscode.ThemeIcon(group.moot && !group.moot.ready ? 'warning' : 'broadcast');
  item.contextValue = group.moot ? 'moot' : 'moot-none';
  if (group.moot) item.command = { command: 'crewforge.showLiveYaml', title: 'Show Live YAML', arguments: [{ kind: 'moot', moot: group.moot }] };
  return item;
}

/** "1 crew", "3 crews". */
function crewCount(n: number): string {
  return n === 1 ? '1 crew' : `${n} crews`;
}

function mootItem(moot: MootSummary, flat: boolean): vscode.TreeItem {
  const item = new vscode.TreeItem('Moot', vscode.TreeItemCollapsibleState.None);
  item.id = `moot:${moot.namespace}`;
  item.description = mootDescription(moot, flat);
  item.tooltip = mootTooltip(moot);
  item.iconPath = new vscode.ThemeIcon(moot.ready ? 'broadcast' : 'warning');
  item.contextValue = 'moot';
  item.command = { command: 'crewforge.showLiveYaml', title: 'Show Live YAML', arguments: [{ kind: 'moot', moot }] };
  return item;
}

function messageItem(node: Extract<CrewNode, { kind: 'message' }>): vscode.TreeItem {
  const item = new vscode.TreeItem(node.text, vscode.TreeItemCollapsibleState.None);
  item.tooltip = node.detail ?? node.text;
  item.iconPath = new vscode.ThemeIcon(node.icon ?? 'warning');
  item.command = node.command;
  return item;
}

/** The context value that picks a crew's menu: Flux-managed crews change through git. */
export function crewContext(crew: CrewSummary): string {
  return channelOf(crew) === 'flux' ? 'crew-flux' : 'crew';
}

/** A live crew's counterpart in the workspace, in a few words. */
export function sourceText(open: boolean | undefined): string {
  if (open === undefined) return '';
  return open ? ' · source open' : ' · no local source';
}

/** How a crew's row reads beyond the crew itself. */
interface CrewRow {
  archetype?: string;
  busy: boolean;
  sourceOpen?: boolean;
  /** In the flat list, so its description names its namespace. */
  flat: boolean;
}

function crewItem(crew: CrewSummary, row: CrewRow): vscode.TreeItem {
  const item = new vscode.TreeItem(titleOf(crew), vscode.TreeItemCollapsibleState.Collapsed);
  item.id = `crew:${crew.namespace}/${crew.name}`;
  item.description = `${crewDescription(crew, row.flat)}${sourceText(row.sourceOpen)}`;
  item.tooltip = crewTooltip(crew, row.archetype);
  item.contextValue = `${crewContext(crew)}${row.busy ? '-running' : ''}`;
  const { icon, color } = readyIcon(canAnswer(crew).ok);
  item.iconPath = new vscode.ThemeIcon(icon, color ? new vscode.ThemeColor(color) : undefined);
  item.command = { command: 'crewforge.openCrewDashboard', title: 'Open Dashboard', arguments: [{ kind: 'crew', crew }] };
  return item;
}
