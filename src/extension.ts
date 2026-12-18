import { modalAnswers } from './views/confirm';
import { VIEW_DESCRIPTIONS } from './definitions';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { connect, yamlFormat, type Connection } from './connection';
import { MootCommands, type MootTarget, mootNameOf } from './moot/commands';
import { PROVIDER_ID } from './identity/authProvider';
import { registerIdentity } from './identity/register';
import { kubeconfigStartDir, loadKubeconfig, resolveKubeconfigSource } from './k8s/kubeconfig';
import { KubeconfigWatch } from './connectionInfo';
import { COPY_NAMES, copyNameId, nameOf } from './copyName';
import { listCrews, type CrewSummary } from './k8s/crews';
import { canAnswer } from './k8s/crewState';
import { crewTitle, titleOf } from './crew/displayName';
import { crewPath } from './k8s/paths';
import { ChatPanel, type ChatLinks } from './panels/chatPanel';
import { selectionPrompt } from './panels/selectionPrompt';
import { DeployCommands } from './deploy/commands';
import { FitnessCommands } from './fitness/commands';
import { followDeployment, followRolloutCommand } from './gitops/commands';
import { LiveCrewActions, sourceForCrew } from './deploy/liveCrew';
import { registerLoop } from './loop/register';
import { registerPrompts } from './prompts/register';
import { agentSourceMap } from './source/declared';
import { readAvailability } from './discussion/availability';
import { Doors } from './discussion/door';
import { CREWS_STATE, SOURCES_LOADED, UnreachableNotice } from './views/unreachable';
import { LIVE_SCHEME, LiveDocuments, showToolDetails } from './views/liveDocuments';
import { SourceDefinitions } from './source/defineCommands';
import type { NeedsPreset } from './source/needsQuestions';
import { DEFINITIONS } from './source/defineKinds';
import type { Answers } from './source/templates';
import { execProgram, listScripts, readText, readYamlFiles } from './source/nodeDeps';
import { Dashboards } from './dashboard/register';
import { PagePanel, type PageState } from './dashboard/pagePanel';
import { FitnessActivity, RunControls } from './fitness/controls';
import { LiveFitness } from './fitness/liveFitness';
import { FitnessBatches } from './fitness/batch';
import { SourceFitness } from './fitness/sourceFitness';
import { readDeployedScenarios } from './fitness/deployed';
import { registerScenarioCommands } from './fitness/scenarioCommands';
import { ScenarioFiles } from './fitness/scenarios';
import { LoopMemory } from './loop/state';
import { pickSource } from './views/pickSource';
import { SourceService } from './source/service';
import { SourceWatcher } from './source/watcher';
import { listFilesUnder } from './source/walk';
import { SourceActions } from './source/sourceActions';
import { SourceList } from './source/sourceList';
import { SourceListCommands } from './source/listCommands';
import { NewMootPage } from './moot/newMootPage';
import { RenameMootPage } from './moot/renamePage';
import { askForm } from './create/formPage';
import { hashKeySecrets } from './k8s/moot';
import { discoverKinds, listNames } from './source/live';
import { AddAgentPage } from './create/addAgent';
import { AddCrewPage, browseDialog, LAST_FOLDER_KEY } from './create/addCrewPage';
import { ConversationStore } from './store/conversations';
import { CrewTreeProvider, type CrewNode } from './views/crewTree';
import { askPickEntries } from './views/treeModel';
import { ExplorerCrews } from './views/explorer';
import { MANIFEST_SCHEME, ManifestDocuments } from './views/manifestDocuments';
import { SchemaProvider } from './schema/schemaProvider';
import { CrewCodeLens } from './views/codeLens';
import { ReferenceIndex } from './language/referenceIndex';
import { registerReferenceLanguage } from './language/register';
import { SourceTreeProvider, type SourceNode } from './views/sourceTree';
import { YamlCommands, type YamlTarget } from './views/yamlCommands';
import { CMD_COPY_REPORT, CMD_OPEN_ISSUE, copyReport, openIssue, useReportSource, type FailureReport } from './views/errorReport';
import { showError, useErrorOutput, writeLine } from './views/notify';

const REFRESH_MS = 30_000;
/** How often a view with something not Ready yet reads again. */
const SETTLING_MS = 5_000;

/** True for a Crew Sources node: every one carries its source entry; Moots nodes never do. */
export function isSourceNode(node: CrewNode | SourceNode | undefined): node is SourceNode {
  return node !== undefined && 'entry' in node;
}

/** The context key and workspace memory of the Moots view's grouping: true shows each Moot with its crews. */
export const GROUP_BY_NAMESPACE = 'crewforge.groupByNamespace';

/** Lists the Moots view flat or grouped by Moot, remembers it for the workspace, and switches the title bar's toggle. */
export async function setGrouping(context: Pick<vscode.ExtensionContext, 'workspaceState'>, tree: CrewTreeProvider, grouped: boolean): Promise<void> {
  tree.grouped = grouped;
  await context.workspaceState.update(GROUP_BY_NAMESPACE, grouped);
  await vscode.commands.executeCommand('setContext', GROUP_BY_NAMESPACE, grouped);
  tree.refresh();
}

/**
 * What CrewForge hands other code once it is active: its views and what each open page
 * shows. The integration tests read it to check what a person would see.
 */
export interface CrewForgeApi {
  crews: CrewTreeProvider;
  sources: SourceTreeProvider;
  crewsView: vscode.TreeView<CrewNode>;
  sourcesView: vscode.TreeView<SourceNode>;
  pages: () => PageState[];
  /** Runs a button of an open page as if pressed on it. */
  press: (key: string, action: string, arg?: string) => Promise<boolean>;
  chats: () => ReturnType<typeof ChatPanel.states>;
  /** Answers for the native folder dialog, which no automated test can drive; unset, the dialog opens. */
  pickers: { folder?: () => Promise<vscode.Uri[] | undefined> };
  /** Answers for modal warnings, which no automated test can press; unset, they are shown. */
  modals: typeof modalAnswers;
}

export function activate(context: vscode.ExtensionContext): CrewForgeApi {
  registerIdentity(context, () => tree.connection ?? connect());
  const store = new ConversationStore(path.join(context.globalStorageUri.fsPath, 'conversations'));
  const tree = new CrewTreeProvider();
  void guard(() => setGrouping(context, tree, context.workspaceState.get<boolean>(GROUP_BY_NAMESPACE, true)));
  const view = vscode.window.createTreeView('crewforge.crews', { treeDataProvider: tree, showCollapseAll: false, canSelectMany: true });
  const sourceList = new SourceList(context.workspaceState);
  const service = new SourceService({ exec: execProgram, readText, readYamlFiles, listFiles: listFilesUnder, listScripts, addedRoots: () => sourceList.roots() });
  const sources = new SourceTreeProvider(service);
  const links: ChatLinks = {
    agentSources: async (crew) => {
      const entry = sourceForCrew(crew, await sources.entries());
      return entry ? agentSourceMap(await service.located(entry)) : new Map();
    },
    availability: async (crew) => {
      const { client, doors } = tree.connection ?? connect();
      return readAvailability(client, await service.kinds(client), crew.namespace, crew.name, doors ?? new Doors(client));
    },
    crewNow: async (crew) => (await listCrews((tree.connection ?? connect()).client, [crew.namespace])).find((c) => c.name === crew.name),
  };
  const commands = new Commands(context.extensionUri, tree, view, store, links, context.globalState);
  const activity = new FitnessActivity();
  const fitness = new FitnessCommands(service, () => sources.refresh(), undefined, activity, (crew) => dashboards.openMemory({ kind: 'crew', crew }));
  const busy = (namespace: string, crew: string) => activity.isBusy(namespace, crew);
  sources.fitnessBusy = busy;
  tree.fitnessBusy = busy;
  sources.onRuns = (namespace, crew, runs) => activity.record(namespace, crew, runs);
  const sourcesView = vscode.window.createTreeView('crewforge.sources', { treeDataProvider: sources, showCollapseAll: false, canSelectMany: true });
  tree.onMessage = (text) => (view.message = text);
  // Until the cluster has answered, the view's welcome text says it is reading: never "no Moots found" for a read that has not ended.
  void vscode.commands.executeCommand('setContext', CREWS_STATE, 'loading');
  const unreachable = new UnreachableNotice();
  let reachable: boolean | undefined;
  let followConnection: () => void = () => undefined;
  tree.onLoaded = (state, reason) => {
    void vscode.commands.executeCommand('setContext', CREWS_STATE, state);
    unreachable.report(state === 'unreachable' ? reason : undefined);
    view.description = tree.connection?.context;
    // The status bar follows what the reads found: it is redrawn when the cluster becomes reachable or stops being so.
    if (reachable !== (state !== 'unreachable')) {
      const first = reachable === undefined;
      reachable = state !== 'unreachable';
      if (!first) followConnection();
    }
  };
  view.description = VIEW_DESCRIPTIONS.crews;
  sourcesView.description = VIEW_DESCRIPTIONS.sources;
  sources.onMessage = (text) => (sourcesView.message = text);
  void vscode.commands.executeCommand('setContext', SOURCES_LOADED, false);
  const documents = new ManifestDocuments();
  const output = vscode.window.createOutputChannel('CrewForge');
  useErrorOutput(output);
  PagePanel.useHost({ log: (line) => writeLine(output, line), readingFrom: () => (tree.connection ?? connect()).context });
  const schemas = new SchemaProvider(() => currentConnection(tree)?.client);
  void schemas.register();
  const deploy = new DeployCommands(sources, { exec: execProgram, readYamlFiles }, output, () => {
    sources.refresh();
    tree.refresh();
  });
  // A Moot made or deleted (as the watch of the Moots view reads it) changes where the sources are deployed.
  tree.onMootsChanged = () => sources.refresh();
  const pickers: CrewForgeApi['pickers'] = {};
  const listCommands = new SourceListCommands({ list: sourceList, reload: () => sources.reload() });
  const actions = new SourceActions({
    sources,
    deploy,
    forget: (root) => sourceList.remove(root),
    askForm: (spec) => askForm(context.extensionUri, `form:${spec.title}`, spec),
    annotateCrew: async (namespace, crew, annotations) => {
      await (tree.connection ?? connect()).client.request('PATCH', crewPath(namespace, crew), { metadata: { annotations } });
    },
  });
  const liveDocuments = new LiveDocuments(() => tree.connection ?? connect());
  const yaml = new YamlCommands(documents, liveDocuments, service);
  tree.sourceScenarios = async (crew) => {
    const entry = sourceForCrew(crew, sources.known);
    return entry && service.scenarioScripts(entry, crew.namespace);
  };
  const batches = new FitnessBatches({
    runDefinition: (deployment, definition) => fitness.runDefinition(deployment, definition),
    openDashboard: (deployment, run) => {
      dashboards.openFitness({ kind: 'crew', crew: deployment.crew }, run);
      tree.refresh();
    },
  });
  const liveFitness = new LiveFitness({
    batches,
    controls: new RunControls(() => (tree.connection ?? connect()).client, (client) => service.kinds(client)),
    scenarios: (crew) => readDeployedScenarios((tree.connection ?? connect()).client, crew.namespace, crew.name),
    refresh: () => tree.refresh(),
  });
  const moots = new MootCommands({ connection: () => tree.connection ?? connect(), exec: execProgram, yamlFormat,
    // Crew Sources shows where each crew is deployed, so a created or deleted Moot refreshes it too.
    refresh: () => {
      tree.refresh();
      sources.refresh();
      // An open Moot page reads the Moot again at once, so it says Deleting while the operator removes it, not Ready until its next turn.
      PagePanel.refreshAll();
    },
    crewsIn: (namespace) => tree.known.filter((c) => c.namespace === namespace),
    openForm: (cluster, create) => {
      const key = 'new-moot';
      PagePanel.show(context.extensionUri, key, new NewMootPage(cluster, create, async () => PagePanel.find(key)?.close()));
    },
    askForm: (key, spec) => askForm(context.extensionUri, key, spec),
    openRename: (old, cluster, run, done) => {
      const key = `rename-moot:${old}`;
      PagePanel.show(context.extensionUri, key, new RenameMootPage(old, cluster, () => tree.knownMoots.map((m) => m.name), run, async () => PagePanel.find(key)?.close(), done));
    },
    select: (name) => {
      void commands.revealMoot(name).then(() => dashboards.openMoot(name));
    },
    secrets: async (space, key) => hashKeySecrets(connect().client, space, key),
    openPage: (name) => {
      dashboards.openMoot(name);
    },
    openMemory: (crew) => {
      dashboards.openMemory({ kind: 'crew', crew });
    },
  });
  const live = new LiveCrewActions({
    sources: async () => (sources.known.length ? sources.known : service.load()),
    deploy,
    fitness,
    deployedFitness: (crew) => liveFitness.runCrew(crew),
    details: (crew) => tree.detailsOf(crew),
    follow: (deployment) => followDeployment(deployment, () => tree.refresh()),
  });
  // The last loaded sources: asking for a load here would fire the load event again.
  registerPrompts(context, { entries: async () => sources.known, crews: () => tree.known, connection: () => currentConnection(tree), documents: liveDocuments, onSourcesLoaded: sources.onDidLoadSources, onCrewsChanged: tree.onDidChangeTreeData });
  const loopMemory = new LoopMemory(context.workspaceState);
  const loop = registerLoop(context, {
    sources,
    service,
    deploy,
    fitness,
    chat: { ask: (crew) => commands.askCrew({ kind: 'crew', crew }), reaskLast: (crew) => commands.reaskLast(crew) },
    revealLive: (crew) => commands.revealLive(crew),
    deps: { exec: execProgram, readText, readYamlFiles },
    schema: () => schemas.schemaText(),
    yamlChecksSchema: (text) => schemas.checks(text),
    output,
    guard,
  });
  const sourceFitness = new SourceFitness({ batches, scenarioScripts: (entry, namespace) => service.scenarioScripts(entry, namespace), redeployTarget: (node) => loop.redeployTargetOf(node) });
  /** Run Scenarios... on a Fitness node: a source's scenarios in Crew Sources, a live crew's deployed ones in Moots. */
  const chooseBatch = (node?: CrewNode | SourceNode): Promise<void> => {
    if (isSourceNode(node)) return sourceFitness.choose(node);
    return liveFitness.choose(node?.kind === 'section' ? node : undefined);
  };
  const reportVersion = (context.extension?.packageJSON as { version?: string } | undefined)?.version ?? 'dev';
  const dashboards = new Dashboards({
    extensionUri: context.extensionUri,
    crewforgeVersion: (context.extension?.packageJSON as { version?: string } | undefined)?.version ?? 'dev',
    connect: () => tree.connection ?? connect(),
    sources,
    service,
    details: (crew) => tree.detailsOf(crew),
    store,
    memory: loopMemory,
    exec: execProgram,
    activity,
    revealGroup: async ({ crew, entry }, group) => {
      if (crew) return view.reveal(await tree.sectionNode(crew, group), { select: true, focus: true, expand: true });
      const node = entry && (await sources.sectionNode(entry.source.root, group));
      if (node) await sourcesView.reveal(node, { select: true, focus: true, expand: true });
    },
  });
  useReportSource(() => dashboards.status.latest, reportVersion);
  const definitions = new SourceDefinitions({
    askForm: (spec) => askForm(context.extensionUri, `form:${spec.title}`, spec),
    clusterNames: async (kind) => {
      const { client } = tree.connection ?? connect();
      return listNames(client, await discoverKinds(client), kind);
    },
    service,
    readText,
    reload: () => sources.reload(),
    reveal: async (file) => {
      const node = await sources.nodeForPath(file);
      if (node) await sourcesView.reveal(node, { select: true, focus: false });
    },
  });
  const updateStatus = () => void dashboards.status.update().then(() => tree.refresh());
  updateStatus();
  followConnection = () => void dashboards.status.update();
  const settings = () => vscode.workspace.getConfiguration('crewforge').get<string>('kubeconfig', '');
  /** The settings or the kubeconfig changed: drop the connection made from them, so the next read, and every open page, uses the new context. */
  const followContext = () => {
    tree.connection = undefined;
    PagePanel.refreshAll();
  };
  const kubeconfigWatch = new KubeconfigWatch(() => {
    followContext();
    updateStatus();
  });
  kubeconfigWatch.watch(resolveKubeconfigSource(settings(), process.env));
  const explorer = new ExplorerCrews({
    sources,
    reveal: (node) => sourcesView.reveal(node, { select: true, focus: true, expand: node.kind === 'source' }),
    openDashboard: (node) => {
      dashboards.openCrew(node);
    },
  });
  /** The Add Crew page: one form to create a new crew or add existing ones. */
  const openAddCrew = (mode: 'create' | 'add' = 'create', here?: { folder?: string; created?: (root: string) => Promise<void>; moot?: { name: string; namespace: string } }) => {
    const panel = PagePanel.show(
      context.extensionUri,
      'add-crew',
      new AddCrewPage({
        exec: execProgram,
        connection: () => currentConnection(tree),
        archetypes: async () => {
          const { client } = tree.connection ?? connect();
          return listNames(client, await discoverKinds(client), 'CrewArchetype');
        },
        list: sourceList,
        find: (folder) => service.find(folder),
        reload: () => sources.reload(),
        reveal: (node) => sourcesView.reveal(node, { select: true, focus: true, expand: true }),
        openCrew: (node) => {
          dashboards.openCrew(node);
        },
        memory: context.globalState,
        workspaceFolders: () => (vscode.workspace.workspaceFolders ?? []).map((f) => f.uri.fsPath),
        browse: async (start) => (await pickers.folder?.())?.[0]?.fsPath ?? (await browseDialog(start)),
        deployHere: async (root, namespace) => {
          const entry = (await sources.entries()).find((e) => e.source.root === root && e.crewName);
          if (entry) await loop.deployToMoot({ kind: 'source', entry }, namespace);
        },
        close: async () => PagePanel.find('add-crew')?.close(),
      }),
    );
    if (panel.model instanceof AddCrewPage) {
      if (mode === 'add') panel.model.state.mode = 'add';
      panel.model.use(here);
      void panel.refresh();
    }
  };
  /** The Add Agent page of a crew source: a form for the agent's name, what it does and how it takes part. */
  const openAddAgent = (node?: SourceNode) => {
    const entry = node && 'entry' in node ? node.entry : undefined;
    if (!entry?.crewName) {
      void vscode.window.showInformationMessage('Choose a crew source that renders a crew to add an agent to.');
      return;
    }
    const crew = entry.crewName;
    PagePanel.show(
      context.extensionUri,
      `add-agent:${entry.source.root}`,
      new AddAgentPage({
        crew,
        crewTitle: crewTitle({ entry }),
        root: entry.source.root,
        kind: entry.source.kind,
        exec: execProgram,
        agents: () => (entry.rendered ?? []).filter((r) => r.manifest.kind === 'Agent').map((r) => r.manifest.metadata.name),
        done: async () => {
          const shown = (await sources.reload()).find((n) => n.kind === 'source' && n.entry.source.root === entry.source.root);
          if (shown) await sourcesView.reveal(shown, { select: true, focus: true, expand: true });
        },
        close: async () => PagePanel.find(`add-agent:${entry.source.root}`)?.close(),
      }),
    );
  };
  /** A lifecycle command from either view: a live crew goes through the adapter, a Crew Sources node straight on. */
  const either = (onCrew: (crew: CrewSummary) => Promise<void>, onSource: (node?: SourceNode) => Promise<void>) => (node?: SourceNode | CrewNode) =>
    guard(() => (node?.kind === 'crew' ? onCrew(node.crew) : onSource(node as SourceNode | undefined)));

  let timer: ReturnType<typeof setInterval> | undefined;
  const followVisibility = () => {
    if (timer) clearInterval(timer);
    timer = view.visible ? setInterval(() => tree.refresh(), REFRESH_MS) : undefined;
  };
  followVisibility();
  // State, not the clock: while a Moot or crew is not Ready the view reads every few seconds, and stops once all are.
  const settle = setInterval(() => view.visible && tree.settling && !tree.reading.busy && tree.refresh(), SETTLING_MS);

  context.subscriptions.push(
    view,
    view.onDidChangeVisibility(followVisibility),
    { dispose: () => timer && clearInterval(timer) },
    { dispose: () => clearInterval(settle) },
    vscode.workspace.onDidCloseTextDocument((doc) =>
      guard(async () => {
        await moots.closed(doc.uri.fsPath);
      }),
    ),
    vscode.workspace.onDidSaveTextDocument((doc) =>
      guard(async () => {
        await moots.saved(doc.uri.fsPath);
      }),
    ),
    // A sign-in made, renewed or ended here or in the Accounts menu: every open page says who CrewForge acts as now.
    vscode.authentication.onDidChangeSessions((e) => {
      if (e.provider.id === PROVIDER_ID) PagePanel.refreshAll();
    }),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('crewforge')) {
        followContext();
        tree.refresh();
        sources.refresh();
        kubeconfigWatch.watch(resolveKubeconfigSource(settings(), process.env));
        updateStatus();
      }
    }),
    kubeconfigWatch,
    dashboards,
    activity.onDidChange(() => {
      sources.redraw();
      tree.refresh();
    }),
    sources.onDidLoadSources(() => {
      void vscode.commands.executeCommand('setContext', SOURCES_LOADED, true);
      void explorer.update();
      tree.refresh();
    }),
    vscode.commands.registerCommand('crewforge.viewInCrewForge', (uri?: vscode.Uri) => guard(() => explorer.viewInCrewForge(uri))),
    vscode.commands.registerCommand('crewforge.openCrewDashboard', (node?: SourceNode | CrewNode) =>
      guard(async () => {
        dashboards.openCrew(node);
      }),
    ),
    vscode.commands.registerCommand('crewforge.openCrewsOverview', () =>
      guard(async () => {
        dashboards.openOverview();
      }),
    ),
    vscode.commands.registerCommand('crewforge.openFitnessDashboard', (node?: SourceNode | CrewNode) =>
      guard(async () => {
        dashboards.openFitness(node);
      }),
    ),
    vscode.commands.registerCommand('crewforge.openCrewMemory', (node?: SourceNode | CrewNode) =>
      guard(async () => {
        if (node?.kind === 'namespace') await dashboards.openMootMemory(node);
        else dashboards.openMemory(node);
      }),
    ),
    vscode.commands.registerCommand('crewforge.exportMemory', (node?: SourceNode | CrewNode) => guard(() => dashboards.memoryAction(node, 'exportZip'))),
    vscode.commands.registerCommand('crewforge.importMemory', (node?: SourceNode | CrewNode) => guard(() => dashboards.memoryAction(node, 'importZip'))),
    vscode.commands.registerCommand('crewforge.addMemoryFact', (node?: SourceNode | CrewNode) => guard(() => dashboards.memoryAction(node, 'addFact'))),
    vscode.commands.registerCommand('crewforge.clearMemory', (node?: SourceNode | CrewNode) => guard(() => dashboards.memoryAction(node, 'clearAll'))),
    // Refresh reads the object again: a memory row opens its page and reads it; any other row reads both trees and every open page.
    vscode.commands.registerCommand('crewforge.refreshObject', (node?: SourceNode | CrewNode) =>
      guard(async () => {
        if (node?.kind === 'message') return dashboards.memoryAction(node, 'refresh');
        tree.refresh();
        sources.refresh();
        PagePanel.refreshAll();
      }),
    ),
    vscode.commands.registerCommand('crewforge.showConnectionInfo', () => guard(() => dashboards.showConnection())),
    ...registerScenarioCommands({ files: new ScenarioFiles((spec) => askForm(context.extensionUri, 'form:scenario', spec)), runScenario: (node) => (node.kind === 'member' ? liveFitness.runOne(node) : sourceFitness.runOne(node as SourceNode)), reload: () => sources.reload(), guard }),
    sourcesView,
    new SourceWatcher(() => sources.known.map((e) => e.source.root), () => sources.reload()),
    vscode.languages.registerCodeLensProvider({ language: 'yaml' }, new CrewCodeLens(sources)),
    // Go to Definition, Find All References, names and warnings for promptRefs and crewRef.
    registerReferenceLanguage(context, { index: new ReferenceIndex({ entries: () => sources.known, declarations: (entry) => service.declarations(entry) }), readText }, sources.onDidLoadSources),
    vscode.workspace.registerTextDocumentContentProvider(MANIFEST_SCHEME, documents),
    vscode.commands.registerCommand('crewforge.refreshSources', () => sources.refresh()),
    vscode.commands.registerCommand('crewforge.showDrift', (target?: YamlTarget) => guard(() => yaml.compare(target))),
    vscode.commands.registerCommand('crewforge.showSourceYaml', (target?: YamlTarget) => guard(() => yaml.showSource(target))),
    vscode.commands.registerCommand('crewforge.showLiveYamlRaw', (target?: YamlTarget) => guard(() => yaml.showLive(target, true))),
    output,
    vscode.commands.registerCommand('crewforge.createCrew', () => guard(async () => {
        openAddCrew();
      })),
    vscode.commands.registerCommand('crewforge.newMoot', () => guard(async () => {
        await moots.newMoot();
      })),
    vscode.commands.registerCommand('crewforge.deleteMoot', (node?: MootTarget) => guard(async () => {
        await moots.delete(node);
      })),
    vscode.commands.registerCommand('crewforge.renameMoot', (node?: MootTarget) => guard(async () => {
        await moots.rename(node);
      })),
    vscode.commands.registerCommand('crewforge.editMoot', (node?: MootTarget) => guard(async () => {
        await moots.edit(node);
      })),
    vscode.commands.registerCommand('crewforge.openMootPage', (node?: MootTarget) =>
      guard(async () => {
        dashboards.openMoot(node as never);
      }),
    ),
    vscode.commands.registerCommand('crewforge.createCrewHere', (node?: MootTarget) =>
      guard(async () => {
        const namespace = namespaceOf(node);
        const name = mootNameOf(node) ?? namespace;
        openAddCrew('create', name && namespace ? { moot: { name, namespace } } : undefined);
      }),
    ),
    vscode.commands.registerCommand('crewforge.deploySourceHere', (node?: MootTarget) =>
      guard(async () => {
        const namespace = namespaceOf(node);
        const entry = namespace && (await pickSource((await sources.entries()).filter((e) => e.crewName), `Deploy which crew source to ${namespace}?`, 'No crew sources on the list; Add Crew... first.'));
        if (entry) await loop.deployToMoot({ kind: 'source', entry }, namespace);
      }),
    ),
    vscode.commands.registerCommand('crewforge.addCrew', () => guard(async () => {
        openAddCrew();
      })),
    vscode.commands.registerCommand('crewforge.addExistingCrew', () => guard(async () => {
        openAddCrew('add');
      })),
    vscode.commands.registerCommand('crewforge.collapseCrews', () => vscode.commands.executeCommand('workbench.actions.treeView.crewforge.crews.collapseAll')),
    vscode.commands.registerCommand('crewforge.collapseSources', () => vscode.commands.executeCommand('workbench.actions.treeView.crewforge.sources.collapseAll')),
    vscode.commands.registerCommand('crewforge.removeFromList', (node?: SourceNode) => guard(async () => {
        await listCommands.removeFromList(node);
      })),
    vscode.commands.registerCommand('crewforge.openObjectPage', (node?: SourceNode | CrewNode) =>
      guard(async () => {
        dashboards.openObject(node);
      }),
    ),
    ...COPY_NAMES.map((c) =>
      vscode.commands.registerCommand(copyNameId(c), (node?: SourceNode | CrewNode) =>
        guard(async () => {
          const name = nameOf(node);
          if (name) await vscode.env.clipboard.writeText(name);
        }),
      ),
    ),
    vscode.commands.registerCommand('crewforge.editSource', (node?: SourceNode) =>
      guard(async () => {
        const item = node?.kind === 'declared' ? node.item : undefined;
        if (item?.file) await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(item.file), { selection: new vscode.Range(item.line, 0, item.line, 0) });
      }),
    ),
    vscode.commands.registerCommand('crewforge.newCrewHere', (folder?: vscode.Uri) => guard(async () => {
        openAddCrew('create', { folder: folder?.fsPath });
      })),
    vscode.commands.registerCommand('crewforge.updateDeployment', either((crew) => live.update(crew), (node) => deploy.updateDeployment(node))),
    vscode.commands.registerCommand('crewforge.applyResource', (node?: SourceNode) => guard(() => deploy.applyResource(node))),
    vscode.commands.registerCommand('crewforge.deployRevision', either((crew) => live.deployRevision(crew), (node) => deploy.deployRevision(node))),
    vscode.commands.registerCommand(
      'crewforge.runFitness',
      either(
        (crew) => live.runFitness(crew),
        async (node) => {
          if (node?.kind === 'source') await loop.runFitness(node);
          else await fitness.runFitness(node);
        },
      ),
    ),
    vscode.commands.registerCommand('crewforge.showRun', (node?: SourceNode | CrewNode) =>
      guard(async () => {
        dashboards.openFitness(node?.kind === 'member' && node.view.run ? { kind: 'crew', crew: node.crew } : node, node?.kind === 'member' ? node.view.run?.name : undefined);
      }),
    ),
    vscode.commands.registerCommand('crewforge.runDeployedFitness', (node?: CrewNode) => guard(() => liveFitness.runAll(node?.kind === 'section' ? node : undefined))),
    vscode.commands.registerCommand('crewforge.runScenarioBatch', (node?: CrewNode | SourceNode) => guard(() => chooseBatch(node))),
    vscode.commands.registerCommand('crewforge.runSelectedScenarios', (clicked?: CrewNode | SourceNode, selected?: (CrewNode | SourceNode)[]) =>
      guard(() => (isSourceNode(clicked) ? sourceFitness.runSelected(clicked, selected as SourceNode[]) : liveFitness.runSelected(clicked, selected as CrewNode[]))),
    ),
    vscode.commands.registerCommand('crewforge.showDeployedScenario', (node?: CrewNode) => guard(() => liveFitness.show(node?.kind === 'member' ? node : undefined))),
    vscode.commands.registerCommand('crewforge.pauseRun', (node?: CrewNode) => guard(() => liveFitness.pause(node?.kind === 'member' ? node : undefined))),
    vscode.commands.registerCommand('crewforge.resumeRun', (node?: CrewNode) => guard(() => liveFitness.resume(node?.kind === 'member' ? node : undefined))),
    vscode.commands.registerCommand('crewforge.stopRun', (node?: CrewNode) => guard(() => liveFitness.stop(node?.kind === 'member' ? node : undefined))),
    vscode.commands.registerCommand('crewforge.followRollout', either((crew) => live.followRollout(crew), (node) => followRolloutCommand(node, () => sources.refresh()))),
    vscode.commands.registerCommand('crewforge.removeDeployment', either((crew) => live.remove(crew), (node) => actions.undeploy(node))),
    vscode.commands.registerCommand('crewforge.deleteSource', (node?: SourceNode) => guard(() => actions.deleteSource(node))),
    vscode.commands.registerCommand('crewforge.renameCrew', (node?: SourceNode) => guard(async () => {
        await actions.rename(node);
        // Open crew pages show the name they read before the rename; Ask tabs take the new one.
        await sources.reload();
        ChatPanel.retitleAll(titleFromSources(sources));
        PagePanel.refreshAll();
      })),
    vscode.workspace.registerTextDocumentContentProvider(LIVE_SCHEME, liveDocuments),
    vscode.commands.registerCommand('crewforge.showLiveYaml', (target?: YamlTarget) => guard(() => yaml.showLive(target))),
    vscode.commands.registerCommand('crewforge.showCrewBundleYaml', (node?: CrewNode) => guard(() => showCrewBundleYaml(liveDocuments, node))),
    vscode.commands.registerCommand('crewforge.openText', (text?: { path: string; text: string; language: string }) => guard(async () => {
        if (text) await liveDocuments.show({ kind: 'text', ...text });
      })),
    vscode.commands.registerCommand('crewforge.openPodLogs', (pod?: unknown) => guard(async () => {
        const at = podLogsTarget(pod);
        if (at) await liveDocuments.show({ kind: 'logs', ...at });
      })),
    vscode.commands.registerCommand('crewforge.showToolDetails', (node?: CrewNode) => guard(() => showToolDetails(liveDocuments, node, (crew) => tree.catalogFor(crew)))),
    ...Object.keys(DEFINITIONS).map((kind) =>
      vscode.commands.registerCommand(`crewforge.add${kind}`, (node?: SourceNode, answers?: Answers) =>
        guard(async () => {
          // An agent is made on a form page; a caller that already has the answers (a script, a test) still goes straight to the file.
          if (kind === 'Agent' && !answers) openAddAgent(node);
          else await definitions.add(kind, node, answers);
        }),
      ),
    ),
    vscode.commands.registerCommand('crewforge.editSchedulingNeeds', (node?: SourceNode, preset?: NeedsPreset) =>
      guard(async () => {
        await definitions.editNeeds(node, preset);
      }),
    ),
    vscode.commands.registerCommand('crewforge.removeFromSource', (node?: SourceNode) => guard(() => definitions.remove(node))),
    vscode.commands.registerCommand('crewforge.refreshCrews', () => tree.refresh()),
    vscode.commands.registerCommand(CMD_COPY_REPORT, (node?: { report?: FailureReport }) => (node?.report ? copyReport(node.report) : undefined)),
    vscode.commands.registerCommand(CMD_OPEN_ISSUE, (node?: { report?: FailureReport }) => (node?.report ? openIssue(node.report) : undefined)),
    vscode.commands.registerCommand('crewforge.groupByNamespace', () => setGrouping(context, tree, true)),
    vscode.commands.registerCommand('crewforge.listFlat', () => setGrouping(context, tree, false)),
    vscode.commands.registerCommand('crewforge.askCrew', (node?: CrewNode) => commands.askCrew(node)),
    vscode.commands.registerCommand('crewforge.askAboutSelection', () => commands.askAboutSelection()),
    vscode.commands.registerCommand('crewforge.continueConversation', () => commands.continueConversation()),
    vscode.commands.registerCommand('crewforge.exportConversation', () => commands.exportConversation()),
    vscode.commands.registerCommand('crewforge.selectContext', () => commands.selectContext()),
    vscode.commands.registerCommand('crewforge.selectKubeconfig', () => commands.selectKubeconfig()),
    vscode.commands.registerCommand('crewforge.openConversationsFolder', () => commands.openConversationsFolder()),
  );
  return { crews: tree, sources, crewsView: view, sourcesView, pages: () => PagePanel.states(), press: (key, action, arg) => PagePanel.press(key, action, arg), chats: () => ChatPanel.states(), pickers, modals: modalAnswers };
}

export function deactivate(): void {
  // Panels dispose with the window; nothing else holds resources.
}

export class Commands {
  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly tree: CrewTreeProvider,
    private readonly view: vscode.TreeView<CrewNode>,
    private readonly store: ConversationStore,
    private readonly links?: ChatLinks,
    private readonly memory?: Pick<vscode.Memento, 'get' | 'update'>,
  ) {}

  async askCrew(node?: CrewNode): Promise<void> {
    await guard(async () => {
      await this.openChat(node);
    });
  }

  /** Opens a chat with a crew the person picks, with the editor's selection in the input, fenced, for their question. */
  async askAboutSelection(): Promise<void> {
    await guard(async () => {
      const editor = vscode.window.activeTextEditor;
      const text = editor?.document.getText(editor.selection);
      if (!editor || !text?.trim()) {
        void vscode.window.showInformationMessage('Select some text in an editor first.');
        return;
      }
      const panel = await this.openChat();
      panel?.prefill(selectionPrompt(vscode.workspace.asRelativePath(editor.document.uri), editor.document.languageId, text));
    });
  }

  /** Opens a chat with the crew clicked in the view, with one of a Moot's crews, or with one the person picks. */
  private async openChat(node?: CrewNode): Promise<ChatPanel | undefined> {
    const crew = node?.kind === 'crew' ? node.crew : await this.crewOf(node);
    if (!crew) return undefined;
    return ChatPanel.show(this.extensionUri, this.tree.connection ?? connect(), crew, this.store, undefined, this.links);
  }

  /** The crew to ask for a Moot's node: its only crew, or the one the person picks from the Moot's crews; any other node asks across all Moots. */
  private async crewOf(node?: CrewNode): Promise<CrewSummary | undefined> {
    if (node?.kind !== 'namespace') return this.pickCrew();
    const crews = node.group.crews;
    if (crews.length === 0) {
      void vscode.window.showInformationMessage('This Moot has no crews to ask yet.');
      return undefined;
    }
    if (crews.length === 1) return crews[0];
    const choice = await vscode.window.showQuickPick(crews.map((c) => ({ label: titleOf(c), description: crewPickState(c), crew: c })), { placeHolder: 'Ask which crew of this Moot?' });
    return choice?.crew;
  }

  /**
   * Asks a crew its last question again, after a redeploy: from its open chat, else from
   * its newest saved conversation, which opens.
   */
  async reaskLast(crew: CrewSummary): Promise<void> {
    const connection = this.tree.connection ?? connect();
    let panel = ChatPanel.find(connection.context, crew);
    if (!panel) {
      const [latest] = await this.store.list(connection.context, crew.namespace, crew.name);
      const conversation = latest && (await this.store.load(latest));
      panel = ChatPanel.show(this.extensionUri, connection, crew, this.store, conversation, this.links);
    }
    if (!(await panel.reaskLast())) void vscode.window.showInformationMessage(`There is no earlier question for ${crew.name} to ask again. Ask it one in the chat.`);
  }

  /** Selects a Moot in the Moots view, reading the Moots again first; a Moot the view does not list is left unselected. */
  async revealMoot(name: string): Promise<void> {
    this.tree.refresh();
    const node = await this.tree.mootNodeFor(name);
    if (node) await this.view.reveal(node, { select: true, focus: false, expand: true });
  }

  /** Selects a live crew in the Moots view, reading the crews again first. */
  async revealLive(crew: CrewSummary): Promise<void> {
    this.tree.refresh();
    const node = await this.tree.nodeFor(crew.namespace, crew.name);
    if (node) await this.view.reveal(node, { select: true, focus: false, expand: true });
    else void vscode.window.showInformationMessage(`The Moots view does not list ${crew.namespace}; add it to the crewforge.namespaces setting to see ${crew.name} there.`);
  }

  async continueConversation(): Promise<void> {
    await guard(async () => {
      const saved = await this.store.listAll();
      if (saved.length === 0) {
        void vscode.window.showInformationMessage('No saved conversations yet. Ask a crew first.');
        return;
      }
      const choice = await vscode.window.showQuickPick(
        saved.map((m) => ({ label: m.title, description: `${m.namespace}/${m.crewName}`, detail: `${m.context} · ${m.startedAt}`, meta: m })),
        { placeHolder: 'Continue which conversation?', matchOnDescription: true, matchOnDetail: true },
      );
      if (!choice) return;
      const conversation = await this.store.load(choice.meta);
      const connection = connect(choice.meta.context);
      const crew = this.tree.known.find((c) => c.name === conversation.crewName && c.namespace === conversation.namespace) ?? placeholderCrew(conversation.crewName, conversation.namespace);
      ChatPanel.show(this.extensionUri, connection, crew, this.store, conversation);
    });
  }

  async exportConversation(): Promise<void> {
    const panel = ChatPanel.active;
    if (!panel) {
      void vscode.window.showInformationMessage('Open a crew chat first.');
      return;
    }
    await guard(() => panel.export());
  }

  async selectContext(): Promise<void> {
    await guard(async () => {
      const settings = vscode.workspace.getConfiguration('crewforge');
      const { config, source } = loadKubeconfig(settings.get<string>('kubeconfig', ''), '');
      const current = this.tree.connection?.context ?? config.getCurrentContext();
      const choice = await vscode.window.showQuickPick(
        config.getContexts().map((c) => ({ label: c.name, description: c.name === current ? 'current' : c.cluster })),
        { placeHolder: `Context from ${source}` },
      );
      if (!choice) return;
      await settings.update('context', choice.label, vscode.ConfigurationTarget.Global);
      this.view.description = choice.label;
    });
  }

  async selectKubeconfig(): Promise<void> {
    const start = this.memory?.get<string>(LAST_FOLDER_KEY) ?? kubeconfigStartDir();
    const picked = await vscode.window.showOpenDialog({ canSelectMany: false, defaultUri: vscode.Uri.file(start), openLabel: 'Use this kubeconfig', title: 'Select a kubeconfig file' });
    if (!picked?.[0]) return;
    await this.memory?.update(LAST_FOLDER_KEY, path.dirname(picked[0].fsPath));
    const settings = vscode.workspace.getConfiguration('crewforge');
    await settings.update('kubeconfig', picked[0].fsPath, vscode.ConfigurationTarget.Global);
    await settings.update('context', '', vscode.ConfigurationTarget.Global);
  }

  async openConversationsFolder(): Promise<void> {
    await fs.mkdir(this.store.root, { recursive: true });
    await vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(this.store.root));
  }

  private async pickCrew(): Promise<CrewSummary | undefined> {
    const items = askPickEntries(this.tree.known, this.tree.knownMoots).map((entry) =>
      entry.kind === 'namespace'
        ? { label: entry.label, kind: vscode.QuickPickItemKind.Separator as const }
        : { label: entry.crew.name, description: crewPickState(entry.crew), crew: entry.crew },
    );
    const choice = await vscode.window.showQuickPick(items, { placeHolder: this.tree.known.length ? 'Ask which crew?' : 'No crews loaded; refresh the Moots view first' });
    return choice && 'crew' in choice ? choice.crew : undefined;
  }
}

/** The connection the Moots view uses, or one from the settings; undefined when there is no usable kubeconfig. */
function currentConnection(tree: CrewTreeProvider): Connection | undefined {
  try {
    return tree.connection ?? connect();
  } catch {
    return undefined;
  }
}

/** The namespace of the Moot a node of the Moots view stands for, which is where a crew deployed to it goes. */
export function namespaceOf(node: MootTarget): string | undefined {
  return node?.kind === 'namespace' ? node.group?.namespace : undefined;
}

/** The container a page's Logs button names, or undefined when the argument is not one: the page is untrusted. */
export function podLogsTarget(arg: unknown): { namespace: string; pod: string; container: string; previous: boolean } | undefined {
  const at = typeof arg === 'string' ? safeParse(arg) : arg;
  if (typeof at !== 'object' || at === null) return undefined;
  const { namespace, pod, container, previous } = at as Record<string, unknown>;
  if (typeof namespace !== 'string' || typeof pod !== 'string' || typeof container !== 'string') return undefined;
  return { namespace, pod, container, previous: previous === true };
}

function safeParse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

async function showCrewBundleYaml(documents: LiveDocuments, node?: CrewNode): Promise<void> {
  if (node?.kind === 'crew') return documents.show({ kind: 'bundle', namespace: node.crew.namespace, crew: node.crew.name });
}

/** The title an Ask tab takes for a crew, read from the sources as they are now. */
function titleFromSources(sources: SourceTreeProvider): (crew: CrewSummary) => string {
  return (crew) => crewTitle({ entry: sources.known.find((e) => e.crewName === crew.name), crew });
}

/** A crew's phase for the picker, under its Moot's heading, with what a crew that cannot answer is waiting for. */
function crewPickState(crew: CrewSummary): string {
  const answer = canAnswer(crew);
  const waiting = !answer.ok && answer.kind === 'capacity' ? ` · ${answer.reason}` : '';
  return `${crew.phase}${waiting}`;
}

/** A crew known only from a saved conversation, before the Moots view has loaded it. */
function placeholderCrew(name: string, namespace: string): CrewSummary {
  return { name, namespace, ready: true, phase: 'Unknown' };
}

async function guard(action: () => Promise<void>): Promise<void> {
  try {
    await action();
  } catch (err) {
    void showError(err);
  }
}
