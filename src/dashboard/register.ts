import * as vscode from 'vscode';
import { said } from '../views/said';
import type { ObjectRef } from '../views/crewDetailsTree';
import { dashboardBase, namespaceScope, type Connection } from '../connection';
import { checkName, NAMES_URL } from '../k8s/paths';
import { ConnectionStatus, showConnectionInfo } from '../connectionInfo';
import type { CrewDetails } from '../crew/details';
import { crewTitle } from '../crew/displayName';
import { isGroup, type Group } from '../crew/groups';
import { KubeTools } from '../deploy/deployer';
import { liveDeployment, sourceForCrew } from '../deploy/liveCrew';
import { ControlsReader, RunControls, type FitnessActivity } from '../fitness/controls';
import { isJudging, isRunning, listIterations, listRuns, type FitnessRun } from '../fitness/fitness';
import { readReport } from '../fitness/report';
import { readDeployedScenarios } from '../fitness/deployed';
import { KubeError, type KubeTransport } from '../k8s/request';
import { listCrews, listCrewsEach, type CrewSummary } from '../k8s/crews';
import { redeployTarget, type LoopMemory } from '../loop/state';
import { ChatPanel } from '../panels/chatPanel';
import type { Deployment } from '../source/deployments';
import { crewObjects } from '../source/live';
import { helmReleaseRef, readHelmRelease } from '../gitops/flux';
import type { Located } from '../source/locate';
import type { Manifest, ShownFormat } from '../source/manifests';
import { errorText, SELECT_CONTEXT } from '../views/errors';
import { redact } from '../redact';
import type { Exec } from '../source/render';
import type { SourceEntry, SourceService } from '../source/service';
import { conversationStats } from '../store/stats';
import type { ConversationStore } from '../store/conversations';
import type { CrewNode } from '../views/crewTree';
import { openAt, type DeploymentNode, type SourceNode, type SourceTreeProvider } from '../views/sourceTree';
import { renderCrewPage } from './crewPage';
import { tabBody, type TabReads } from './crewTabs';
import { mootIdentity } from '../identity/mootIdentity';
import { listMoots, readMootByName, type MootSummary } from '../k8s/moot';
import { mergeEvents, readEvents, readWarnings, type EventRow } from './describe';
import { MOOT_TABS, mootLiveBody, mootLiveObjects, mootRuntimeBody, renderMootPage, type MootView } from './mootPage';
import { gatherVitals, parseHelmStatus, type CrewTarget, type CrewVitals, type VitalsDeps } from './crewVitals';
import { renderFitnessPage, type FitnessView } from './fitnessPage';
import { agentCounts, lastDeployOf, OVERVIEW_TABS, renderOverview, type OverviewRow } from './overview';
import { TabbedPageState } from './tabState';
import { objectTabs, renderObjectDiff, renderObjectLive, renderObjectPage, renderObjectRuntime, renderObjectSource, type ObjectTarget, type ObjectView } from './objectPage';
import { readObject } from './objectRead';
import { PagePanel, type PageModel } from './pagePanel';
import { MemoryDashboard } from './memoryDashboard';
import { askForm, type FormSpec } from '../create/formPage';
import type { MemoryScope } from '../memory/relay';
import { showErrorText } from '../views/notify';

export interface DashboardParts {
  extensionUri: vscode.Uri;
  crewforgeVersion: string;
  connect: () => Connection;
  sources: Pick<SourceTreeProvider, 'known' | 'loadDeployments'>;
  service: Pick<SourceService, 'located' | 'kinds' | 'declarations'>;
  details: (crew: CrewSummary) => Promise<CrewDetails>;
  store: ConversationStore;
  memory: Pick<LoopMemory, 'redeployNamespace'>;
  exec: Exec;
  activity: FitnessActivity;
  /** Selects a group of a crew in a tree: the live crew's, else its source's. */
  revealGroup?: (where: { crew?: CrewSummary; entry?: SourceEntry }, group: Group) => Promise<void>;
}

/** How often each page reads again while it is visible. */
/** How often a page reads again: `starting` while the Moot is not Ready yet, so it turns Ready on its own the moment the operator says so. */
export const REFRESH = { crew: 10_000, overview: 15_000, fitnessRunning: 3_000, starting: 3_000 } as const;

/** Opens the crew dashboard, the Crews Overview, and the fitness dashboard, and keeps the connection status bar item. */
export class Dashboards implements vscode.Disposable {
  readonly status: ConnectionStatus;
  private readonly controls = new ControlsReader();
  private readonly runControls: RunControls;

  constructor(private readonly parts: DashboardParts) {
    this.status = new ConnectionStatus(parts.connect, parts.crewforgeVersion);
    this.runControls = new RunControls(() => parts.connect().client, (client) => parts.service.kinds(client));
  }

  /** Opens the dashboard of a crew: a Crew Sources crew, a live crew, or the crew behind another node of either view. */
  openCrew(node?: SourceNode | CrewNode): PagePanel | undefined {
    const target = this.targetOf(node);
    if (!target) return undefined;
    const key = target.entry ? `crew:${target.entry.source.root}` : `crew:${target.crew?.namespace}/${target.crew?.name}`;
    return PagePanel.show(this.parts.extensionUri, key, new CrewDashboard(target, this));
  }

  /** Opens the Moots view's own page: every Moot with its crews. */
  openOverview(): PagePanel {
    return PagePanel.show(this.parts.extensionUri, 'overview', new CrewsOverview(this));
  }

  /** Opens the page of a Moot: the Moot's node of the Moots view, or its name. */
  openMoot(node?: { kind?: string; group?: { namespace?: string; moot?: { name: string } } } | string): PagePanel | undefined {
    const name = typeof node === 'string' ? node : (node?.group?.moot?.name ?? node?.group?.namespace);
    if (!name) return undefined;
    return PagePanel.show(this.parts.extensionUri, `moot:${name}`, new MootDashboard(name, this));
  }

  /** Opens the page of a leaf object (an agent, a prompt, a model, a policy...) a row of either tree stands for. */
  openObject(node?: SourceNode | CrewNode): PagePanel | undefined {
    const at = this.objectAt(node);
    if (!at) return undefined;
    const where = at.entry ? at.entry.source.root : at.target.namespace;
    return PagePanel.show(this.parts.extensionUri, `object:${where}/${at.target.kind}/${at.target.name}`, new ObjectDashboard(at, this));
  }

  /** The object a row stands for, with the crew's source when one is open. */
  private objectAt(node?: SourceNode | CrewNode): { target: ObjectTarget; entry?: SourceEntry; crew?: CrewSummary } | undefined {
    if (node?.kind === 'member' && (node.view.ref ?? node.view.missing)) {
      const { status, description, tooltip } = node.view;
      const ref = (node.view.ref ?? node.view.missing) as ObjectRef;
      return { target: { kind: ref.kind, name: ref.name, namespace: ref.namespace, status, description, detail: tooltip }, crew: node.crew, entry: sourceForCrew(node.crew, this.parts.sources.known) };
    }
    if (node?.kind === 'declared' && node.item.object) {
      const { object, status, description, tooltip } = node.item;
      return { target: { kind: object.kind, name: object.name, status, description, detail: tooltip }, entry: node.entry };
    }
    return undefined;
  }

  /** Reads what a leaf page shows; a failure is carried as text, never thrown. */
  async objectView(target: ObjectTarget, entry?: SourceEntry): Promise<ObjectView> {
    const { parts } = this;
    return readObject(
      {
        client: parts.connect().client,
        kinds: (client) => parts.service.kinds(client),
        located: (e) => parts.service.located(e),
        deployedIn: async (e) => {
          const nodes = (await parts.sources.loadDeployments(e)).filter((n): n is DeploymentNode => n.kind === 'deployment');
          return redeployTarget(nodes, parts.memory.redeployNamespace(e.source.root))?.deployment.namespace;
        },
      },
      target,
      entry,
    );
  }

  /** What a Moot's page reads: the Moot, its crews and its events; a failure is carried as text, never thrown. */
  async mootView(name: string): Promise<MootView> {
    const connection = this.parts.connect();
    const { client, context } = connection;
    const base: MootView = { name, crews: [], context, events: [] };
    try {
      const [object, summaries] = await Promise.all([readMootByName(client, name), listMoots(client, [])]);
      const summary = summaries.find((m) => m.name === name || (!object && m.namespace === name));
      const namespace = summary?.namespace ?? object?.status?.namespace ?? name;
      const crews = (await listCrews(client, [namespace]).catch((): CrewSummary[] => [])).sort((a, b) => a.name.localeCompare(b.name));
      const { events, eventsNote } = await mootEvents(client, name, summary?.namespace);
      const identity = await mootIdentity(connection, object).catch(() => undefined);
      return { ...base, object, summary, crews, events, eventsNote, identity };
    } catch (err) {
      return { ...base, error: errorText(err) };
    }
  }

  /** A crew's Fitness group as the node the fitness commands take, reading the crew's details. */
  async fitnessSection(crew: CrewSummary): Promise<CrewNode> {
    return { kind: 'section', crew, section: 'fitness', details: await this.parts.details(crew) };
  }

  /** The client the Runtime tabs read through. */
  get client(): KubeTransport {
    return this.parts.connect().client;
  }

  /** Opens the fitness dashboard of a deployment, showing one run when a run node is given. */
  openFitness(node?: SourceNode | CrewNode, run?: string): PagePanel | undefined {
    const at = this.fitnessTarget(node);
    if (!at) return undefined;
    const key = `fitness:${at.deployment.namespace}/${at.deployment.crew.name}`;
    const selected = run ?? (node?.kind === 'run' ? node.run.name : undefined);
    const existing = PagePanel.find(key)?.model as FitnessDashboard | undefined;
    existing?.select(selected);
    return PagePanel.show(this.parts.extensionUri, key, existing ?? new FitnessDashboard(at, this, selected));
  }

  /** Opens the memory page of a deployed crew, or of the crew behind a node of either view. A Moot's own memory opens through openMootMemory. */
  openMemory(node?: SourceNode | CrewNode): PagePanel | undefined {
    let crew: CrewSummary | undefined;
    if (node?.kind === 'crew') crew = node.crew;
    else if (node && 'deployment' in node) crew = node.deployment.crew;
    return crew && this.memoryPage(crew, 'crew');
  }

  /** The memory page of a crew, or of its Moot (the Moot's memory is read and changed through one of its crews, whose access decides). */
  private memoryPage(crew: CrewSummary, scope: MemoryScope, mootName?: string): PagePanel {
    const key = scope === 'moot' ? `memory:moot:${crew.namespace}` : `memory:${crew.namespace}/${crew.name}`;
    const ask = (spec: FormSpec) => askForm(this.parts.extensionUri, `form:${key}`, spec);
    return PagePanel.show(this.parts.extensionUri, key, new MemoryDashboard(crew, undefined, scope, { mootName, askForm: ask, entry: () => this.parts.sources.known.find((e) => e.crewName === crew.name) }));
  }

  /** The memory page of a Moot: what its crews share. Nothing opens for a Moot with no crew. */
  async openMootMemory(node: Extract<CrewNode, { kind: 'namespace' }>): Promise<PagePanel | undefined> {
    const crew = node.group.crews[0];
    const name = node.group.moot?.name ?? node.group.namespace;
    if (!crew) {
      void vscode.window.showInformationMessage(`The Moot ${name} has no crews yet. Its memory is read through a crew: create or deploy one first.`);
      return undefined;
    }
    return this.memoryPage(crew, 'moot', name);
  }

  /** Opens the memory page of the row and runs one of its buttons, as the right-click Export Memory and Import Memory do. */
  async memoryAction(row: AnyRow, action: MemoryAction): Promise<void> {
    const node = (row?.kind === 'message' && row.target ? row.target : row) as SourceNode | CrewNode | undefined;
    const panel = node?.kind === 'namespace' ? await this.openMootMemory(node) : this.openMemory(node);
    await panel?.model.actions[action]();
  }

  async showConnection(): Promise<void> {
    await showConnectionInfo(await this.status.update());
  }

  private targetOf(node?: SourceNode | CrewNode): CrewTarget | undefined {
    if (node?.kind === 'crew') return { crew: node.crew, entry: sourceForCrew(node.crew, this.parts.sources.known) };
    if (node && 'entry' in node) return { entry: node.entry, crew: 'deployment' in node ? node.deployment.crew : undefined };
    return undefined;
  }

  private fitnessTarget(node?: SourceNode | CrewNode): { entry?: SourceEntry; deployment: Deployment } | undefined {
    if (node?.kind === 'crew') return { entry: sourceForCrew(node.crew, this.parts.sources.known), deployment: liveDeployment(node.crew) };
    if (node && 'deployment' in node) return { entry: node.entry, deployment: node.deployment };
    return undefined;
  }

  /** The objects a source renders, where each starts in its files. */
  locate(entry: SourceEntry): Promise<Located[]> {
    return this.parts.service.located(entry);
  }

  /** A crew's live objects, for a crew no open source describes. */
  async crewObjects(namespace: string, crew: string): Promise<Manifest[]> {
    const { client } = this.parts.connect();
    return crewObjects(client, await this.parts.service.kinds(client), namespace, crew);
  }

  /** Where a crew dashboard reads from. */
  /** The target with the source as the last load of the Crew Sources view holds it, so a page opened before a rename shows the new names. */
  /** The entry the sources hold now for the same folder: a rename gives it another display name. */
  freshEntry(entry?: SourceEntry): SourceEntry | undefined {
    const root = entry?.source.root;
    return root === undefined ? entry : (this.parts.sources.known.find((e) => e.source.root === root) ?? entry);
  }

  freshTarget(target: CrewTarget): CrewTarget {
    const root = target.entry?.source.root;
    const entry = root === undefined ? undefined : this.parts.sources.known.find((e) => e.source.root === root);
    return entry && entry !== target.entry ? { ...target, entry } : target;
  }

  vitalsDeps(): VitalsDeps {
    const { parts } = this;
    return {
      context: () => parts.connect().context,
      deploymentOf: async (entry) => {
        const loaded = await parts.sources.loadDeployments(entry);
        const nodes = loaded.filter((n): n is DeploymentNode => n.kind === 'deployment');
        const failed = loaded.find((n) => n.kind === 'message' && n.icon !== 'circle-slash');
        if (!nodes.length && failed?.kind === 'message') throw new Error(failed.detail ?? failed.text);
        return redeployTarget(nodes, parts.memory.redeployNamespace(entry.source.root));
      },
      liveCrew: async (namespace, name) => (await listCrews(parts.connect().client, [namespace])).find((c) => c.name === name),
      located: (entry) => parts.service.located(entry),
      liveDetails: parts.details,
      declarations: (entry) => parts.service.declarations(entry),
      flux: async (deployment) => {
        const ref = helmReleaseRef(deployment.crew);
        return ref ? readHelmRelease(parts.connect().client, ref) : undefined;
      },
      helm: async (release, namespace) => {
        const connection = parts.connect();
        const result = await new KubeTools(parts.exec, connection.source, connection.context).helm(['status', release, '--namespace', namespace, '-o', 'json']);
        return result.code === 0 ? parseHelmStatus(result.stdout) : undefined;
      },
      conversations: (context, namespace, crew) => conversationStats(parts.store, context, namespace, crew, ChatPanel.activeTurn(context, { namespace, name: crew })),
      fitnessRunning: (namespace, crew) => parts.activity.isBusy(namespace, crew),
    };
  }

  /** Selects a group of the crew a dashboard shows: in Moots when it is deployed, else in Crew Sources. */
  async revealGroup(target: CrewTarget, vitals: CrewVitals | undefined, group: unknown): Promise<void> {
    if (!isGroup(group) || !this.parts.revealGroup) return;
    await this.parts.revealGroup({ crew: vitals?.deployment?.crew, entry: target.entry }, group);
  }

  /** One row of the overview. */
  async overviewRow(crew: CrewSummary, counts: Map<string, { ready: number; total: number }>, context: string): Promise<OverviewRow> {
    const count = counts.get(`${crew.namespace}/${crew.name}`);
    const stats = await conversationStats(this.parts.store, context, crew.namespace, crew.name, ChatPanel.activeTurn(context, crew)).catch(() => ({ errors: [], active: undefined }));
    return {
      crew,
      agentsReady: count?.ready,
      agentsTotal: count?.total ?? crew.agents,
      lastDeploy: lastDeployOf(crew),
      active: stats.active,
      problems: stats.errors.length,
    };
  }

  /** What the fitness dashboard shows for a deployment. */
  async fitnessView(at: { entry?: SourceEntry; deployment: Deployment }, selectedName?: string): Promise<FitnessView> {
    const { deployment } = at;
    const base: FitnessView = { crew: deployment.crew.name, title: fitnessTitle(at), namespace: deployment.namespace, runs: [], iterations: [], controls: { suspend: false, cancel: false } };
    try {
      const { client } = this.parts.connect();
      base.cannotRun = await this.cannotRun(at, client);
      const kinds = await this.parts.service.kinds(client);
      const runs = await listRuns(client, kinds, deployment.namespace, deployment.crew.name);
      this.parts.activity.record(deployment.namespace, deployment.crew.name, runs);
      const selected = runs.find((r) => r.name === selectedName) ?? runs[0];
      return { ...base, runs, selected, controls: await this.controls.read(client), ...(await this.suiteDetail(selected, kinds)) };
    } catch (err) {
      return { ...base, error: `Cannot read the fitness runs: ${errorText(err)}` };
    }
  }

  /** Why Run does nothing for a deployment: no workspace source and no deployed scenarios; undefined when it can run. */
  private async cannotRun(at: { entry?: SourceEntry; deployment: Deployment }, client: KubeTransport): Promise<string | undefined> {
    if (at.entry) return undefined;
    const deployed = await readDeployedScenarios(client, at.deployment.namespace, at.deployment.crew.name).catch(() => []);
    return deployed.length ? undefined : 'The crew carries no fitness scenarios and no workspace source renders it, so CrewForge has nothing to run.';
  }

  private async suiteDetail(run: FitnessRun | undefined, kinds: Awaited<ReturnType<SourceService['kinds']>>): Promise<Partial<FitnessView>> {
    if (run?.kind !== 'CrewFitnessSuite') return {};
    const { client } = this.parts.connect();
    // The iterations still in the cluster come first; after the run the suite's status carries the per-scenario results and the judge's scores.
    const iterations = await listIterations(client, kinds, run.namespace, run.name).catch(() => []);
    const base = dashboardBase();
    if (!base) return { iterations };
    const namespace = checkName('namespace', run.namespace);
    const xlsxUrl = run.artifact ? `${base}/api/kubemoot/crewfitnesssuites/${namespace}/${encodeURIComponent(run.name)}/artifact` : undefined;
    // The dashboard's Fitness page takes no query: the person picks the run there.
    return { iterations, xlsxUrl, dashboardRunUrl: `${base}/fitness` };
  }

  /** The transport the fitness dashboard reads and downloads through. */
  fitnessClient(): KubeTransport {
    return this.parts.connect().client;
  }

  get fitnessControls(): RunControls {
    return this.runControls;
  }

  get overviewParts(): { connect: () => Connection; kinds: SourceService['kinds'] } {
    return { connect: this.parts.connect, kinds: (client) => this.parts.service.kinds(client) };
  }

  dispose(): void {
    this.status.dispose();
  }
}

/** The crew dashboard: vitals and the lifecycle buttons, read again every few seconds while visible. */
class CrewDashboard implements PageModel {
  private vitals?: CrewVitals;
  private readonly state = new TabbedPageState(undefined, () => `/${this.vitals?.deployment?.namespace ?? 'cluster'}/${this.vitals?.name ?? 'crew'}`);
  /** The objects the Source tab last listed, which its links open by index. */
  private located: Located[] = [];

  constructor(
    private target: CrewTarget,
    private readonly dashboards: Dashboards,
  ) {}

  title(): string {
    return this.vitals?.title ?? (crewTitle(this.target) || 'Crew');
  }

  async render(): Promise<string> {
    this.target = this.dashboards.freshTarget(this.target);
    const vitals = await gatherVitals(this.target, this.dashboards.vitalsDeps());
    this.vitals = vitals;
    const { tab, raw, format } = this.state;
    if (tab === 'overview') return renderCrewPage(vitals);
    return renderCrewPage(vitals, tab, await tabBody(tab, vitals, this.reads, raw, format));
  }

  refreshMs(): number {
    return REFRESH.crew;
  }

  /** Where the Source and Live tabs read; the Source tab's objects are kept for its links. */
  private readonly reads: TabReads = {
    located: async (entry) => {
      this.located = await this.dashboards.locate(entry);
      return this.located;
    },
    crewObjects: (namespace, crew) => this.dashboards.crewObjects(namespace, crew),
    client: () => this.dashboards.client,
    liveShown: (objects) => (this.state.liveObjects = objects),
  };

  /** Shows a tab from the next render on; anything but a tab's name is ignored. */
  select(tab?: string): void {
    this.state.select(tab);
  }

  private get sourceNode(): SourceNode | undefined {
    return this.target.entry && { kind: 'source', entry: this.target.entry };
  }

  /** The deployment as the node the lifecycle commands take: a Crew Sources deployment with a source, else the live crew. */
  private get deploymentNode(): SourceNode | CrewNode | undefined {
    const deployment = this.vitals?.deployment;
    if (!deployment) return undefined;
    return this.target.entry ? { kind: 'deployment', entry: this.target.entry, deployment } : { kind: 'crew', crew: deployment.crew };
  }

  private get crewNode(): CrewNode | undefined {
    const crew = this.vitals?.deployment?.crew;
    return crew && { kind: 'crew', crew };
  }

  readonly actions: PageModel['actions'] = {
    logs: openLogs,
    deploy: () => run('crewforge.deployToNamespace', this.sourceNode),
    redeploy: () => run('crewforge.redeploy', this.sourceNode),
    revision: () => run('crewforge.deployRevision', this.deploymentNode),
    follow: () => run('crewforge.followRollout', this.deploymentNode),
    undeploy: () => run('crewforge.removeDeployment', this.deploymentNode),
    ask: () => run('crewforge.askCrew', this.crewNode),
    fitness: () => run('crewforge.runFitness', this.deploymentNode),
    fitnessDashboard: async () => this.dashboards.openFitness(this.deploymentNode),
    memory: async () => this.dashboards.openMemory(this.crewNode),
    exportMemory: () => run('crewforge.exportMemory', this.crewNode),
    importMemory: () => run('crewforge.importMemory', this.crewNode),
    copyCrewName: () => copyName(this.vitals?.deployment?.crew.name),
    copySourceName: () => copyName(this.target.entry?.crewName),
    lint: () => run('crewforge.lintCrew', this.sourceNode),
    addAgent: () => run('crewforge.addAgent', this.sourceNode),
    rename: () => run('crewforge.renameCrew', this.sourceNode),
    removeFromList: () => run('crewforge.removeFromList', this.sourceNode),
    deleteFiles: () => run('crewforge.deleteSource', this.sourceNode),
    selectContext: () => selectContext(),
    ...this.state.actions,
    openAt: (arg) => this.openAt(arg),
    openDiff: (arg) => this.openDiff(arg),
    openSourceFolder: async () => {
      await vscode.commands.executeCommand('crewforge.addExistingCrew');
    },
    group: (arg) => this.dashboards.revealGroup(this.target, this.vitals, arg),
  };

  private async openAt(index?: string): Promise<void> {
    const at = this.located[Number(index)];
    if (at?.file) await runCommand(openAt(at.file, at.line));
  }

  private async openDiff(kindName?: string): Promise<void> {
    const { entry } = this.target;
    const deployment = this.vitals?.deployment;
    const drift = this.vitals?.drift?.find((d) => `${d.kind}/${d.name}` === kindName);
    if (entry && deployment && drift) await run('crewforge.showDrift', { kind: 'resource', entry, deployment, drift });
  }
}

async function selectContext(): Promise<void> {
  await vscode.commands.executeCommand(SELECT_CONTEXT.command);
}

/** The Logs buttons of a Runtime tab: opens the container's log as a read-only document. */
async function openLogs(arg?: string): Promise<void> {
  if (arg) await vscode.commands.executeCommand('crewforge.openPodLogs', arg);
}

/** A row of either view, or none. */
type AnyRow = SourceNode | CrewNode | undefined;

/** The buttons of the memory page that a row's menu runs. */
type MemoryAction = 'exportZip' | 'importZip' | 'addFact' | 'clearAll' | 'refresh';

/** Copies a name for the Copy Name actions of the pages, and says so as the tree's does not need to. */
async function copyName(name: string | undefined): Promise<void> {
  if (name) {
    await vscode.env.clipboard.writeText(name);
    said(`Copied ${name}.`);
  }
}

async function runCommand(c: vscode.Command): Promise<void> {
  await vscode.commands.executeCommand(c.command, ...(c.arguments ?? []));
}

async function run(command: string, ...args: unknown[]): Promise<void> {
  if (args[0] === undefined) return;
  await vscode.commands.executeCommand(command, ...args);
}

/** The page of a leaf object: Overview, Source, Live, Runtime for an Agent, and Diff. */
class ObjectDashboard implements PageModel {
  private view?: ObjectView;
  private readonly state: TabbedPageState;

  constructor(
    private readonly at: { target: ObjectTarget; entry?: SourceEntry; crew?: CrewSummary },
    private readonly dashboards: Dashboards,
  ) {
    this.state = new TabbedPageState(objectTabs(at.target.kind), () => `/${at.target.namespace || 'cluster'}/${at.target.kind}/${at.target.name}`);
    this.actions = { ...this.state.actions, ...this.actions };
  }

  title(): string {
    return `${this.at.target.kind}: ${this.at.target.name}`;
  }

  async render(): Promise<string> {
    const view = await this.dashboards.objectView(this.at.target, this.at.entry);
    this.view = view;
    const { tab, raw, format } = this.state;
    if (tab === 'overview') return renderObjectPage(view);
    this.state.liveObjects = view.live ? [view.live] : [];
    return renderObjectPage(view, tab, await this.body(view, tab, raw, format));
  }

  private async body(view: ObjectView, tab: string, raw: boolean, format: ShownFormat): Promise<string> {
    if (tab === 'source') return renderObjectSource(view);
    if (tab === 'live') return renderObjectLive(view, raw, format);
    if (tab === 'runtime') return renderObjectRuntime(view, this.dashboards.client);
    return renderObjectDiff(view);
  }

  refreshMs(): number {
    return REFRESH.crew;
  }

  readonly actions: PageModel['actions'] = {
    logs: openLogs,
    editSource: async () => {
      const at = this.view?.located?.find((l) => l.file);
      if (at?.file) await runCommand(openAt(at.file, at.line));
    },
    removeFromSource: () => run('crewforge.removeFromSource', this.sourceNode),
    copyName: () => copyName(this.at.target.name),
    openAt: async (index) => {
      const at = this.view?.located?.[Number(index)];
      if (at?.file) await runCommand(openAt(at.file, at.line));
    },
    openDiff: async () => undefined,
  };

  /** The declared row the source commands take: this object in the source, when a file declares it. */
  private get sourceNode(): SourceNode | undefined {
    const { entry } = this.at;
    const at = this.view?.located?.find((l) => l.file);
    if (!entry || !at?.file) return undefined;
    return { kind: 'declared', entry, item: { label: this.at.target.name, tooltip: '', icon: 'file', file: at.file, line: at.line, object: { kind: this.at.target.kind, name: this.at.target.name } } };
  }
}

/** The Moot's page: its crews, its door and conditions, its manifest in the chosen format, and what it runs. */
class MootDashboard implements PageModel {
  private view?: MootView;
  /** Whether the page has shown the Moot's object: one that then disappears was deleted. */
  private seen = false;
  private readonly state = new TabbedPageState(MOOT_TABS, () => `/moots/${this.name}`);

  constructor(
    private readonly name: string,
    private readonly dashboards: Dashboards,
  ) {}

  title(): string {
    return this.name;
  }

  async render(): Promise<string> {
    const read = await this.dashboards.mootView(this.name);
    if (read.object) this.seen = true;
    const view = this.seen && !read.object && !read.error ? { ...read, gone: true, crews: [] } : read;
    this.view = view;
    const { tab, raw, format } = this.state;
    if (tab === 'overview') return renderMootPage(view);
    this.state.liveObjects = mootLiveObjects(view);
    const body = tab === 'live' ? mootLiveBody(view, raw, format) : await mootRuntimeBody(view, this.dashboards.client);
    return renderMootPage(view, tab, body);
  }

  refreshMs(): number {
    const v = this.view;
    const deleting = v?.object?.metadata?.deletionTimestamp !== undefined;
    return v && !v.error && (deleting || !v.summary?.ready) ? REFRESH.starting : REFRESH.crew;
  }

  private get node(): { kind: 'namespace'; group: { namespace: string; crews: CrewSummary[]; moot?: MootSummary } } | undefined {
    const view = this.view;
    if (!view) return undefined;
    return { kind: 'namespace', group: { namespace: view.summary?.namespace ?? this.name, crews: view.crews, ...(view.summary ? { moot: view.summary } : {}) } };
  }

  readonly actions: PageModel['actions'] = {
    ask: () => run('crewforge.askCrew', this.node),
    createCrew: () => run('crewforge.createCrewHere', this.node),
    deploySource: () => run('crewforge.deploySourceHere', this.node),
    edit: () => run('crewforge.editMoot', this.node),
    memory: () => run('crewforge.openCrewMemory', this.node),
    exportMemory: () => run('crewforge.exportMemory', this.node),
    importMemory: () => run('crewforge.importMemory', this.node),
    signIn: () => runCommand({ command: 'crewforge.signIn', title: '', arguments: [this.node] }),
    signOut: () => runCommand({ command: 'crewforge.signOut', title: '' }),
    copyDoor: async () => {
      const address = this.view?.summary?.doorAddress;
      if (address) {
        await vscode.env.clipboard.writeText(address);
        said('Copied the door address.');
      }
    },
    renameMoot: () => run('crewforge.renameMoot', this.node),
    copyName: () => copyName(this.view?.name ?? this.name),
    delete: () => run('crewforge.deleteMoot', this.node),
    ...this.state.actions,
    logs: openLogs,
    learnNames: async () => {
      await vscode.env.openExternal(vscode.Uri.parse(NAMES_URL));
    },
    openCrew: async (arg) => {
      const crew = this.view?.crews.find((c) => `${c.namespace}/${c.name}` === arg);
      if (crew) this.dashboards.openCrew({ kind: 'crew', crew });
    },
  };
}

/** The Moots view's own page: every Moot with its crews, and the connection in one line. */
class CrewsOverview implements PageModel {
  private crews: CrewSummary[] = [];
  private moots: MootSummary[] = [];
  private readonly state = new TabbedPageState(OVERVIEW_TABS);

  constructor(private readonly dashboards: Dashboards) {}

  title(): string {
    return 'Moots';
  }

  async render(): Promise<string> {
    const connection = await this.dashboards.status.update();
    if (connection.unreachable) return renderOverview({ connection, rows: [] }, this.state.tab);
    const { connect, kinds } = this.dashboards.overviewParts;
    const live = connect();
    const { client, context } = live;
    try {
      ({ crews: this.crews } = await listCrewsEach(client, namespaceScope(live)));
    } catch (err) {
      return renderOverview({ connection, rows: [], error: errorText(err) }, this.state.tab);
    }
    this.moots = await listMoots(client, []);
    const counts = await agentCounts(client, await kinds(client).catch(() => new Map()), this.crews.map((c) => c.namespace));
    const rows = await Promise.all(this.crews.map((crew) => this.dashboards.overviewRow(crew, counts, context)));
    return renderOverview({ connection, rows, moots: this.moots }, this.state.tab);
  }

  refreshMs(): number {
    return REFRESH.overview;
  }

  readonly actions: PageModel['actions'] = {
    open: async (arg) => {
      const crew = this.crews.find((c) => `${c.namespace}/${c.name}` === arg);
      if (crew) this.dashboards.openCrew({ kind: 'crew', crew });
    },
    openMoot: async (arg) => {
      this.dashboards.openMoot(arg);
    },
    ...this.state.actions,
    connection: () => this.dashboards.showConnection(),
    selectContext: () => selectContext(),
  };
}

/** The events about a Moot, read in the Moot's own namespace only; a refusal or a failure is said, never left out silently. */
export async function mootEvents(client: KubeTransport, name: string, namespace?: string): Promise<{ events: EventRow[]; eventsNote?: string }> {
  if (!namespace) return { events: [] };
  try {
    const [own, pods] = await Promise.all([readEvents(client, { kind: 'Moot', name, namespace }), readWarnings(client, namespace).catch((): EventRow[] => [])]);
    return { events: mergeEvents(own, pods) };
  } catch (err) {
    if (err instanceof KubeError && err.status === 403) return { events: [], eventsNote: 'No permission to read events.' };
    return { events: [], eventsNote: 'Cannot read events: ' + errorText(err) };
  }
}

/** The name people read for the crew of a deployment: the source's display name, else the live crew's, else its name. */
function fitnessTitle(at: { entry?: SourceEntry; deployment: Deployment }): string {
  return crewTitle({ entry: at.entry, crew: at.deployment.crew });
}

/** The fitness runs of one deployment, with the selected run in detail; reads every few seconds while a run is going. */
class FitnessDashboard implements PageModel {
  private view?: FitnessView;

  constructor(
    private at: { entry?: SourceEntry; deployment: Deployment },
    private readonly dashboards: Dashboards,
    private selectedName?: string,
  ) {}

  /** Shows this run in detail from the next render on; none keeps the one shown. */
  select(name?: string): void {
    if (name) this.selectedName = name;
  }

  title(): string {
    return `${fitnessTitle(this.at)} fitness`;
  }

  async render(): Promise<string> {
    // A rename changes the source's display name; the page names the crew by the source as it is now.
    this.at = { ...this.at, entry: this.dashboards.freshEntry(this.at.entry) };
    this.view = await this.dashboards.fitnessView(this.at, this.selectedName);
    return renderFitnessPage(this.view);
  }

  refreshMs(): number | undefined {
    return this.view?.runs.some((r) => isRunning(r) || isJudging(r)) ? REFRESH.fitnessRunning : undefined;
  }

  private runNamed(name?: string): FitnessRun | undefined {
    return this.view?.runs.find((r) => r.name === name);
  }

  private get node(): SourceNode | CrewNode {
    const { entry, deployment } = this.at;
    return entry ? { kind: 'deployment', entry, deployment } : { kind: 'crew', crew: deployment.crew };
  }

  readonly actions: PageModel['actions'] = {
    select: async (arg) => this.select(arg),
    // Run All Scenarios falls back, as the crew's Run Fitness does, to the fitness the source defines when the crew carries no scenarios.
    run: () => run('crewforge.runFitness', this.node),
    runScenarios: async () => run('crewforge.runScenarioBatch', await this.dashboards.fitnessSection(this.at.deployment.crew)),
    pause: async (arg) => this.control(arg, (r) => this.dashboards.fitnessControls.pause(r)),
    resume: async (arg) => this.control(arg, (r) => this.dashboards.fitnessControls.resume(r)),
    stop: async (arg) => this.control(arg, (r) => this.dashboards.fitnessControls.stop(r)),
    xlsx: async () => {
      if (this.view?.xlsxUrl) await vscode.env.openExternal(vscode.Uri.parse(this.view.xlsxUrl));
    },
    report: async (arg) => this.saveReport(arg),
    openDashboard: async () => {
      if (this.view?.dashboardRunUrl) await vscode.env.openExternal(vscode.Uri.parse(this.view.dashboardRunUrl));
    },
    refresh: async () => undefined,
    selectContext: () => selectContext(),
  };

  /** Saves the workbook of a finished suite where the person picks, read through the reports API with the kubeconfig's own access. */
  private async saveReport(name?: string): Promise<void> {
    const found = this.runNamed(name);
    if (found?.kind !== 'CrewFitnessSuite') return;
    const read = await readReport(this.dashboards.fitnessClient(), found.namespace, found.name);
    if ('problem' in read) {
      void showErrorText(redact(read.problem));
      return;
    }
    const target = await vscode.window.showSaveDialog({ defaultUri: vscode.Uri.file(`${found.name}.xlsx`), filters: { Workbook: ['xlsx'] }, saveLabel: 'Save Report' });
    if (!target) return;
    try {
      await vscode.workspace.fs.writeFile(target, read.bytes);
    } catch (err) {
      void showErrorText(`Could not save the report of ${found.name}: ${redact(errorText(err))}`);
      return;
    }
    said(`Saved the report of ${found.name} to ${target.fsPath}.`);
  }

  private async control(name: string | undefined, act: (run: FitnessRun) => Promise<void>): Promise<void> {
    const found = this.runNamed(name);
    if (found) await act(found);
  }
}
