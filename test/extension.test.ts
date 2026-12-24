import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { activate, Commands, deactivate, type CrewForgeApi } from '../src/extension';
import { PagePanel } from '../src/dashboard/pagePanel';
import type { AddCrewPage } from '../src/create/addCrewPage';
import { newConversation } from '../src/store/conversation';
import { ConversationStore } from '../src/store/conversations';
import { startFakeApi, type FakeApi } from './fakeApiServer';
import { CrewTreeProvider } from '../src/views/crewTree';
import { FakeCluster, seedCrew, seedInfrastructure } from './fakeCluster';
import { recorded, resetFake, Uri, workspaceState, type FakeTreeView } from './vscodeFake';

/** Puts a crew source on the list a person keeps in Crew Sources; nothing is found on its own. */
const addToList = (...roots: string[]) => workspaceState.update('crewforge.crewSources', roots);

const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8')) as {
  contributes: { commands: { command: string }[] };
};

let api: FakeApi;
let storage: string;
/** An in-memory SecretStorage. */
function fakeSecrets() {
  const kept = new Map<string, string>();
  return { get: (k: string) => Promise.resolve(kept.get(k)), store: (k: string, v: string) => Promise.resolve(void kept.set(k, v)) };
}

let subscriptions: { dispose(): unknown }[];
let exported: CrewForgeApi;

beforeAll(async () => (api = await startFakeApi()));
afterAll(() => api.close());

beforeEach(() => {
  resetFake();
  recorded.settings.set('crewforge.kubeconfig', api.kubeconfig);
  storage = fs.mkdtempSync(path.join(os.tmpdir(), 'crewforge-ext-'));
  subscriptions = [];
  exported = activate({ globalStorageUri: Uri.file(storage), extensionUri: Uri.file('/ext'), subscriptions, workspaceState, globalState: workspaceState, secrets: fakeSecrets() } as never);
});

afterEach(() => {
  for (const p of recorded.panels) p.dispose();
  for (const s of subscriptions) s.dispose();
  deactivate();
});

const run = (id: string, ...args: unknown[]) => recorded.commands.get(id)!(...args);

/** Runs a step with an empty PATH, so a program the extension spawns (helm, kmoot) is missing whatever the host has installed. */
async function withoutPrograms(step: () => Promise<void>): Promise<void> {
  const saved = process.env.PATH;
  process.env.PATH = '';
  try {
    await step();
  } finally {
    process.env.PATH = saved;
  }
}

describe('activate', () => {
  it('registers every command the manifest contributes, and the Moots view', () => {
    const declared = manifest.contributes.commands.map((c) => c.command).sort();
    expect([...recorded.commands.keys()].sort()).toEqual(declared);
    expect(recorded.treeViews.map((v) => v.id)).toEqual(['crewforge.crews', 'crewforge.sources', 'crewforge.prompts']);
  });

  it('lists Moots with their crews until Show as a Flat List, remembers the choice, and switches the title bar toggle', async () => {
    expect(exported.crews.grouped).toBe(true);
    expect(recorded.contexts.get('crewforge.groupByNamespace')).toBe(true);
    await run('crewforge.listFlat');
    expect(exported.crews.grouped).toBe(false);
    expect(recorded.contexts.get('crewforge.groupByNamespace')).toBe(false);
    expect(workspaceState.get('crewforge.groupByNamespace')).toBe(false);
    for (const s of subscriptions) s.dispose();
    deactivate();
    const again = activate({ globalStorageUri: Uri.file(storage), extensionUri: Uri.file('/ext'), subscriptions: [], workspaceState, globalState: workspaceState, secrets: fakeSecrets() } as never);
    expect(again.crews.grouped).toBe(false);
    await run('crewforge.groupByNamespace');
    expect(again.crews.grouped).toBe(true);
    expect(workspaceState.get('crewforge.groupByNamespace')).toBe(true);
  });

  it('refreshes the Moots view on the command and on a CrewForge setting change', () => {
    const view = recorded.treeViews[0];
    const provider = view.options.treeDataProvider as { onDidChangeTreeData: (l: () => void) => void };
    let refreshed = 0;
    provider.onDidChangeTreeData(() => refreshed++);
    run('crewforge.refreshCrews');
    recorded.configListeners.forEach((l) => l({ affectsConfiguration: (s) => s === 'crewforge' }));
    recorded.configListeners.forEach((l) => l({ affectsConfiguration: () => false }));
    expect(refreshed).toBe(2);
  });
});

describe('what CrewForge hands other code', () => {
  it('is its views and what each open page and chat shows', async () => {
    expect(exported.crewsView).toBe(recorded.treeViews[0]);
    expect(exported.sourcesView).toBe(recorded.treeViews[1]);
    expect(exported.crews).toBe(recorded.treeViews[0].options.treeDataProvider);
    expect(exported.sources).toBe(recorded.treeViews[1].options.treeDataProvider);
    expect(exported.pages()).toEqual([]);
    expect(exported.chats()).toEqual([]);
    await run('crewforge.openCrewsOverview');
    expect(exported.pages().map((p) => p.key)).toEqual(['overview']);
    expect(PagePanel.host.readingFrom()).toBe('fake');
    PagePanel.host.log('a page problem');
    expect(recorded.output).toContain('a page problem');
  });
});

describe('commands', () => {
  it('says it is reading until the first read of the cluster ends, never "no Moots" for a read in progress, then shows the context', async () => {
    const view = recorded.treeViews[0];
    expect(recorded.contexts.get('crewforge.crewsState')).toBe('loading');
    const provider = view.options.treeDataProvider as { getChildren: () => Promise<unknown> };
    await provider.getChildren();
    expect(['ready', 'empty']).toContain(recorded.contexts.get('crewforge.crewsState'));
    expect(view.description).toBe('fake');
  });

  it('askCrew opens a chat for the crew clicked in the view', async () => {
    await run('crewforge.askCrew', { kind: 'crew', crew: { name: 'lab-ops', namespace: 'team-a', ready: true, phase: 'Ready' } });
    expect(recorded.panels.map((p) => p.title)).toEqual(['Ask lab-ops']);
  });

  it('askCrew without a crew offers the loaded crews, and does nothing when none is picked', async () => {
    const provider = recorded.treeViews[0].options.treeDataProvider as { getChildren: () => Promise<unknown> };
    await provider.getChildren();
    recorded.quickPicks.push((items: { crew?: unknown }[]) => items.find((i) => i.crew));
    await run('crewforge.askCrew');
    expect(recorded.panels).toHaveLength(1);
    expect(recorded.quickPickPlaceholders.at(-1)).toBe('Ask which crew?');
    recorded.quickPicks.push(undefined);
    await run('crewforge.askCrew');
    expect(recorded.panels).toHaveLength(1);
  });

  it('askAboutSelection opens the picked crew with the selection fenced in the input', async () => {
    const provider = recorded.treeViews[0].options.treeDataProvider as { getChildren: () => Promise<unknown> };
    await provider.getChildren();
    recorded.workspaceFolders = [{ name: 'w', uri: Uri.file('/w') }];
    recorded.activeEditor = {
      document: { uri: Uri.file('/w/src/app.ts'), languageId: 'typescript', getText: (range) => (range === 'sel' ? 'const a = 1;' : 'everything') },
      selection: 'sel',
    };
    recorded.quickPicks.push((items: { crew?: unknown }[]) => items.find((i) => i.crew));
    await run('crewforge.askAboutSelection');
    const panel = recorded.panels[0];
    expect(panel.title).toMatch(/^Ask /);
    await panel.webview.receive({ type: 'ready' });
    await vi.waitFor(() =>
      expect(panel.webview.posted.find((m) => (m as { type: string }).type === 'prefill')).toEqual({ type: 'prefill', text: 'From src/app.ts:\n\n```typescript\nconst a = 1;\n```\n\n' }),
    );
  });

  it('askAboutSelection needs a selection, and does nothing when no crew is picked', async () => {
    await run('crewforge.askAboutSelection');
    recorded.activeEditor = { document: { uri: Uri.file('/x.go'), languageId: 'go', getText: () => '' }, selection: 'sel' };
    await run('crewforge.askAboutSelection');
    recorded.activeEditor = { document: { uri: Uri.file('/x.go'), languageId: 'go', getText: () => '  \n ' }, selection: 'sel' };
    await run('crewforge.askAboutSelection');
    expect(recorded.info).toEqual(Array(3).fill('Select some text in an editor first.'));
    recorded.activeEditor = { document: { uri: Uri.file('/x.go'), languageId: 'go', getText: () => 'x' }, selection: 'sel' };
    recorded.quickPicks.push(undefined);
    await run('crewforge.askAboutSelection');
    expect(recorded.panels).toHaveLength(0);
  });

  it('continueConversation says when there is nothing saved, and reopens a saved one', async () => {
    await run('crewforge.continueConversation');
    expect(recorded.info[0]).toMatch(/No saved conversations/);

    const store = new ConversationStore(path.join(storage, 'conversations'));
    const saved = newConversation('fake', 'team-a', 'lab-ops');
    saved.title = 'Earlier';
    await store.save(saved);
    recorded.quickPicks.push((items: unknown[]) => items[0]);
    await run('crewforge.continueConversation');
    expect(recorded.panels.map((p) => p.title)).toEqual(['Ask lab-ops']);
  });

  it('exportConversation needs an open chat', async () => {
    await run('crewforge.exportConversation');
    expect(recorded.info[0]).toMatch(/Open a crew chat first/);
  });

  it('selectContext stores the chosen context', async () => {
    recorded.quickPicks.push((items: { label: string }[]) => items[0]);
    await run('crewforge.selectContext');
    expect(recorded.settings.get('crewforge.context')).toBe('fake');
    expect(recorded.treeViews[0].description).toBe('fake');
  });

  it('selectKubeconfig stores the file and clears the context', async () => {
    recorded.settings.set('crewforge.context', 'old');
    recorded.openDialog = [Uri.file('/home/me/dev2next.yaml')];
    await run('crewforge.selectKubeconfig');
    expect(recorded.settings.get('crewforge.kubeconfig')).toBe('/home/me/dev2next.yaml');
    expect(recorded.settings.get('crewforge.context')).toBe('');
    expect(recorded.openDialogStarts.at(-1)).toMatch(/\.kube|^\/home/);
    recorded.openDialog = undefined;
    await run('crewforge.selectKubeconfig');
    expect(recorded.openDialogStarts.at(-1)).toBe('/home/me');
    expect(recorded.settings.get('crewforge.kubeconfig')).toBe('/home/me/dev2next.yaml');
  });

  it('openConversationsFolder creates the folder and reveals it', async () => {
    await run('crewforge.openConversationsFolder');
    const folder = path.join(storage, 'conversations');
    expect(fs.existsSync(folder)).toBe(true);
    expect(recorded.executed[0].id).toBe('revealFileInOS');
  });

  it('reports a failure as an error message', async () => {
    recorded.settings.set('crewforge.kubeconfig', '/no/such/kubeconfig');
    await run('crewforge.selectContext');
    expect(recorded.errors[0]).toMatch(/^CrewForge: /);
  });

  it('showDrift opens the diff for a resource and ignores anything else', async () => {
    const drift = { kind: 'Crew', name: 'demo', state: 'missing', paths: [] };
    const entry = { source: { kind: 'bundle', root: '/w/demo', label: 'demo' }, identity: { id: 'local:demo' } };
    await run('crewforge.showDrift', { kind: 'resource', entry, deployment: { namespace: 'ns', crew: { name: 'demo', namespace: 'ns' } }, drift });
    await run('crewforge.showDrift', { kind: 'message', text: 'x' });
    await run('crewforge.showDrift');
    expect(recorded.executed.map((e) => e.id)).toEqual(['vscode.diff']);
    expect(recorded.documentProviders.has('crewforge-manifest')).toBe(true);
    await run('crewforge.showSourceYaml', { kind: 'resource', entry, deployment: { namespace: 'ns', crew: { name: 'demo', namespace: 'ns' } }, drift });
    await run('crewforge.showSourceYaml', { kind: 'message', text: 'x' });
    await run('crewforge.showSourceYaml');
    expect(recorded.shownDocuments).toEqual(['crewforge-manifest:/rendered/ns/Crew-demo.yaml (yaml)']);
  });

  it('routes Undeploy, Delete Crew Source, and Rename Crew on a source, and says why when there is nothing to act on', async () => {
    const entry = { source: { kind: 'helm', root: '/w/none', label: 'none' }, identity: { id: 'local:none' } };
    await run('crewforge.removeDeployment', { kind: 'source', entry });
    await run('crewforge.deleteSource', { kind: 'message', text: 'x' });
    await run('crewforge.renameCrew', { kind: 'source', entry });
    await run('crewforge.deleteSource');
    expect(recorded.info).toEqual([
      'none is not deployed in this context.',
      'There is no crew source in this workspace to delete.',
      'none declares no Crew to rename.',
      'There is no crew source in this workspace to delete.',
    ]);
    expect(recorded.warnings).toEqual([]);
  });

  it('opens the dashboards and the connection info, and routes the scenario commands', async () => {
    const crew = { name: 'lab-ops', namespace: 'team-a', ready: true, phase: 'Ready' };
    await run('crewforge.openCrewsOverview');
    await run('crewforge.openCrewDashboard', { kind: 'crew', crew });
    await run('crewforge.openFitnessDashboard', { kind: 'crew', crew });
    await run('crewforge.openCrewDashboard');
    await run('crewforge.openFitnessDashboard', { kind: 'message', text: 'x' });
    expect(recorded.panels.map((p) => p.title)).toEqual(['Moots', 'lab-ops', 'lab-ops fitness']);
    recorded.quickPicks.push(undefined);
    await run('crewforge.showConnectionInfo');
    for (const id of ['crewforge.addScenario', 'crewforge.renameScenario', 'crewforge.deleteScenario', 'crewforge.runScenario']) await run(id, { kind: 'message', text: 'x' });
    expect(recorded.errors).toEqual([]);
  });

  it('follows fitness runs a view reads: the crew is marked busy and both views redraw', async () => {
    const sources = recorded.treeViews[1].options.treeDataProvider as { onRuns: (ns: string, crew: string, runs: unknown[]) => void; fitnessBusy: (ns: string, crew: string) => boolean };
    const crews = recorded.treeViews[0].options.treeDataProvider as { fitnessBusy: (ns: string, crew: string) => boolean; onDidChangeTreeData: (l: () => void) => void };
    let redrawn = 0;
    crews.onDidChangeTreeData(() => redrawn++);
    sources.onRuns('team-a', 'lab-ops', [{ name: 'r', phase: 'Running' }]);
    expect(sources.fitnessBusy('team-a', 'lab-ops')).toBe(true);
    expect(crews.fitnessBusy('team-a', 'lab-ops')).toBe(true);
    expect(redrawn).toBe(1);
  });

  it('showLiveYamlRaw opens the raw YAML of a crew and ignores anything else', async () => {
    await run('crewforge.showLiveYamlRaw', { kind: 'crew', crew: { name: 'lab-ops', namespace: 'team-a', ready: true, phase: 'Ready' } });
    await run('crewforge.showLiveYamlRaw', { kind: 'message', text: 'x' });
    await run('crewforge.showLiveYamlRaw');
    expect(recorded.shownDocuments).toEqual(['crewforge-live:/team-a/Crew/lab-ops.raw.yaml (yaml)']);
  });

  it('runs the live Fitness group commands only on their own nodes, and compares scenarios only with an open source', async () => {
    for (const id of ['crewforge.runDeployedFitness', 'crewforge.showDeployedScenario', 'crewforge.pauseRun', 'crewforge.resumeRun', 'crewforge.stopRun', 'crewforge.runScenarioBatch']) {
      await run(id);
      await run(id, { kind: 'message', text: 'x' });
    }
    await run('crewforge.runSelectedScenarios');
    await run('crewforge.runSelectedScenarios', { kind: 'fitness', entry: {}, deployment: {} }, []);
    expect(recorded.info).toEqual([
      'No scenarios are selected. Select scenario rows under a Fitness group, then choose Run Selected Scenarios.',
      'No scenarios are selected. Select scenario rows under Fitness, then choose Run Selected Scenarios.',
    ]);
    expect(recorded.errors).toEqual([]);
    expect(recorded.shownDocuments).toEqual([]);
    expect(await exported.crews.sourceScenarios?.({ name: 'lab-ops', namespace: 'team-a', ready: true, phase: 'Ready' })).toBeUndefined();
  });

  it('runs the lifecycle commands on a live crew from the Moots view', async () => {
    const crew = { name: 'lab-ops', namespace: 'team-a', ready: true, phase: 'Ready' };
    await run('crewforge.followRollout', { kind: 'crew', crew });
    expect(recorded.info[0]).toBe('lab-ops in team-a is not managed by a Flux HelmRelease.');
    await run('crewforge.updateDeployment', { kind: 'crew', crew });
    await run('crewforge.deployRevision', { kind: 'crew', crew });
    await run('crewforge.runFitness', { kind: 'crew', crew });
    expect(recorded.info.slice(1).every((m) => m.startsWith('CrewForge does not know the source of lab-ops in team-a'))).toBe(true);
    expect(recorded.info).toHaveLength(4);
    await run('crewforge.removeDeployment', { kind: 'crew', crew: { ...crew, labels: { 'helm.toolkit.fluxcd.io/name': 'lab' } } });
    expect(recorded.info[4]).toContain('the HelmRelease lab manages lab-ops');
    await run('crewforge.updateDeployment', { kind: 'message', text: 'x' });
    expect(recorded.info).toHaveLength(5);
  });

  it('opens live YAML for a crew, its bundle, and a leaf with an object, and ignores anything else', async () => {
    const crew = { name: 'lab-ops', namespace: 'team-a', ready: true, phase: 'Ready' };
    expect(recorded.documentProviders.has('crewforge-live')).toBe(true);
    await run('crewforge.showLiveYaml', { kind: 'crew', crew });
    await run('crewforge.showCrewBundleYaml', { kind: 'crew', crew });
    await run('crewforge.showLiveYaml', { kind: 'member', crew, view: { label: 'k8s', tooltip: '', icon: 'x', ref: { kind: 'Agent', name: 'k8s', namespace: 'team-a' } } });
    await run('crewforge.showLiveYaml', { kind: 'member', crew, view: { label: 'tool', tooltip: '', icon: 'x' } });
    await run('crewforge.showLiveYaml');
    await run('crewforge.showCrewBundleYaml', { kind: 'message', text: 'x' });
    expect(recorded.shownDocuments).toEqual([
      'crewforge-live:/team-a/Crew/lab-ops.yaml (yaml)',
      'crewforge-live:/team-a/lab-ops.bundle.yaml (yaml)',
      'crewforge-live:/team-a/Agent/k8s.yaml (yaml)',
    ]);
  });

  it('refreshes Crew Sources on its command, and finds sources through the workspace', async () => {
    const view = recorded.treeViews[1];
    const provider = view.options.treeDataProvider as { onDidChangeTreeData: (l: () => void) => void; getChildren: () => Promise<{ kind: string }[]> };
    let refreshed = 0;
    provider.onDidChangeTreeData(() => refreshed++);
    run('crewforge.refreshSources');
    recorded.configListeners.forEach((l) => l({ affectsConfiguration: (s) => s === 'crewforge' }));
    expect(refreshed).toBe(2);
    recorded.files.set('**/*.{yaml,yml}', [path.join(__dirname, 'fixtures', 'sources', 'bundles', 'demo', 'crew', '02-crew.yaml'), '/w/Chart.yaml']);
    // The list starts empty: nothing in the workspace is picked up on its own.
    expect((await provider.getChildren()).map((r) => r.kind)).toEqual([]);
    await addToList(path.join(__dirname, 'fixtures', 'sources', 'bundles', 'demo', 'crew'));
    run('crewforge.refreshSources');
    expect((await provider.getChildren()).map((r) => r.kind)).toEqual(['source']);
  });
});

describe('the inner loop in the extension', () => {
  const BUNDLE = path.join(__dirname, 'fixtures', 'sources', 'bundles', 'demo', 'crew');
  const loadBundle = async () => {
    await addToList(BUNDLE);
    recorded.files.set('**/*.{yaml,yml}', [path.join(BUNDLE, '02-crew.yaml')]);
    const provider = recorded.treeViews[1].options.treeDataProvider as { getChildren: () => Promise<{ kind: string; entry: unknown }[]> };
    return (await provider.getChildren())[0];
  };

  it('marks the crew folders for the Explorer menu, and View in CrewForge selects the Crew and opens the dashboard', async () => {
    await loadBundle();
    await vi.waitFor(() => expect(recorded.contexts.get('crewforge.crewRoots')).toMatchObject({ [BUNDLE]: true }));
    await run('crewforge.viewInCrewForge', Uri.file(path.join(BUNDLE, '02-crew.yaml')));
    expect(recorded.revealed.at(-1)).toMatchObject({ view: 'crewforge.sources', node: { kind: 'declared', item: { label: 'demo' } }, options: { select: true, expand: false } });
    expect(recorded.panels.map((p) => p.title)).toEqual(['demo']);
    await run('crewforge.viewInCrewForge', Uri.file(BUNDLE));
    expect(recorded.revealed.at(-1)).toMatchObject({ node: { kind: 'source' }, options: { expand: true } });
  });

  it('keeps whether a live crew has an open source off its row', async () => {
    const tree = recorded.treeViews[0].options.treeDataProvider as CrewTreeProvider;
    await loadBundle();
    expect((tree as unknown as { sourceOpen?: unknown }).sourceOpen).toBeUndefined();
  });

  it('adds a status bar item and the Problems collection, and follows the active editor and saves', async () => {
    expect(recorded.statusBarItems).toHaveLength(2);
    expect(recorded.statusBarItems[1].command).toMatchObject({ command: 'crewforge.selectContext' });
    expect(recorded.diagnostics.map((d) => d.name)).toEqual(['crewforge-prompts', 'crewforge', 'crewforge-references']);
    await loadBundle();
    const source = await loadBundle();
    const provider = recorded.treeViews[1].options.treeDataProvider as { getTreeItem: (n: unknown) => { description?: string; contextValue?: string } };
    // Every source's state is read when the sources load, before any of its files is open.
    await vi.waitFor(() => expect(provider.getTreeItem(source)).toMatchObject({ description: 'Not deployed', contextValue: 'source-bundle' }));
    recorded.editorListeners.forEach((l) => l({ document: { uri: Uri.file(path.join(BUNDLE, '02-crew.yaml')) } }));
    expect(recorded.statusBarItems[0]).toMatchObject({ visible: true, text: expect.stringContaining('demo: ') });
    await vi.waitFor(() => expect(recorded.statusBarItems[0].text).toBe('$(organization) demo: not deployed'));
    expect(provider.getTreeItem(source)).toMatchObject({ description: 'Not deployed', contextValue: 'source-bundle' });
    recorded.editorListeners.forEach((l) => l(undefined));
    expect(recorded.statusBarItems[0].visible).toBe(false);
    // Three save listeners: the inner loop, the Moot being edited, and the prompt files.
    expect(recorded.saveListeners).toHaveLength(3);
    expect(() => recorded.saveListeners.forEach((l) => l({ uri: Uri.file('/nowhere/x.yaml') }))).not.toThrow();
    // Closing a document that is no Moot being edited is none of the Moot command's business.
    expect(() => recorded.documentListeners.close.forEach((l) => l({ uri: Uri.file('/nowhere/x.yaml') }))).not.toThrow();
  });

  it('lints a bundle source from its node, without helm', async () => {
    const source = await loadBundle();
    await run('crewforge.lintCrew', source);
    expect([...recorded.said, ...recorded.info].at(-1)).toMatch(/^Lint: demo has /);
  });

  it('asks for the Moot on the first deploy, and says when the crew is not deployed for Run Fitness', async () => {
    const source = await loadBundle();
    await run('crewforge.deployToNamespace', source);
    await run('crewforge.redeploy', source);
    await run('crewforge.runFitness', source);
    expect(recorded.info.filter((m) => m === 'demo is not deployed in fake. Deploy it to a Moot first.')).toHaveLength(1);
    recorded.quickPicks.push(undefined);
    await run('crewforge.crewActions', source);
    expect(recorded.errors).toEqual([]);
  });

  it('creates a crew in the Explorer folder, and reports a missing kmoot before asking anything', async () => {
    await withoutPrograms(async () => {
      await run('crewforge.newCrewHere', Uri.file(os.tmpdir()));
      const page = PagePanel.find('add-crew')?.model as AddCrewPage;
      expect(page.state.folder).toBe(os.tmpdir());
      await exported.press('add-crew', 'field', JSON.stringify({ field: 'name', value: 'demo' }));
      await exported.press('add-crew', 'create');
      expect(page.state.error).toContain('needs kmoot');
    });
    expect(recorded.modalErrors).toEqual([]);
  });

  it('opens the Add Agent form from a crew source, and adds the agent it describes', async () => {
    const source = (await loadBundle()) as { kind: string; entry: { source: { root: string }; crewName?: string } };
    await run('crewforge.addAgent', { kind: 'message', text: 'x' });
    expect(recorded.panels).toHaveLength(0);
    // With no kmoot to run, CrewForge writes the agent file itself, whatever the host has installed.
    await withoutPrograms(async () => {
      await run('crewforge.addAgent', source);
      expect(recorded.panels).toHaveLength(1);
      const key = `add-agent:${source.entry.source.root}`;
      const field = (name: string, value: string) => exported.press(key, 'field', JSON.stringify({ field: name, value }));
      await field('name', 'events');
      await field('what', 'Reads events');
      await exported.press(key, 'create');
      const file = path.join(source.entry.source.root, 'agent-events.yaml');
      expect(fs.existsSync(file)).toBe(true);
      fs.rmSync(file);
      await run('crewforge.addAgent', source);
      await exported.press(key, 'cancel');
    });
  });

  it('opens the Add Crew form and the New Moot form as pages, browses with the folder picker, and closes them on Cancel', async () => {
    await run('crewforge.addCrew');
    await run('crewforge.createCrew');
    expect(recorded.panels).toHaveLength(1);
    exported.pickers.folder = async () => [Uri.file('/picked') as never];
    await exported.press('add-crew', 'browse');
    expect(String(JSON.stringify(recorded.panels[0].webview.html ?? ''))).toBeDefined();
    await exported.press('add-crew', 'cancel');
    expect(exported.pages().some((p) => p.key === 'add-crew')).toBe(false);
    await run('crewforge.newMoot');
    await exported.press('new-moot', 'field', JSON.stringify({ field: 'name', value: 'pilot' }));
    await exported.press('new-moot', 'cancel');
    expect(exported.pages().some((p) => p.key === 'new-moot')).toBe(false);
  });

  it('registers Add Crew and the title bars Collapse All, which the views no longer draw themselves', async () => {
    for (const id of ['crewforge.addCrew', 'crewforge.collapseCrews', 'crewforge.collapseSources', 'crewforge.createCrew', 'crewforge.addExistingCrew']) expect(recorded.commands.has(id), id).toBe(true);
    expect(recorded.treeViews.map((v) => (v.options as { showCollapseAll?: boolean }).showCollapseAll)).toEqual([false, false, true]);
    await run('crewforge.collapseCrews');
    await run('crewforge.collapseSources');
    expect(recorded.executed.map((e) => e.id)).toEqual(expect.arrayContaining(['workbench.actions.treeView.crewforge.crews.collapseAll', 'workbench.actions.treeView.crewforge.sources.collapseAll']));
  });

  it('registers the Moot commands, with New Moot as the one way to make a Moot, and does nothing when the person cancels', async () => {
    for (const id of ['crewforge.newMoot', 'crewforge.editMoot', 'crewforge.deleteMoot', 'crewforge.openMootPage', 'crewforge.openObjectPage', 'crewforge.createCrewHere', 'crewforge.deploySourceHere']) expect(recorded.commands.has(id), id).toBe(true);
    for (const id of ['crewforge.createMoot', 'crewforge.applyMoot', 'crewforge.deploySource', 'crewforge.runDeployedScenario']) expect(recorded.commands.has(id), id).toBe(false);
    await run('crewforge.newMoot');
    recorded.inputs.push(undefined);
    await run('crewforge.editMoot');
    expect(recorded.errors).toEqual([]);
  });

  it('opens the Rename Moot form for a Moot with no crews, and routes the memory row and Refresh commands', async () => {
    const cluster = new FakeCluster();
    cluster.add({ apiVersion: 'kubemoot.ai/v1alpha1', kind: 'Moot', metadata: { name: 'solo' }, spec: {}, status: { namespace: 'solo', crews: [] } } as never);
    const live = await startFakeApi({ cluster });
    try {
      recorded.settings.set('crewforge.kubeconfig', live.kubeconfig);
      await run('crewforge.renameMoot', { kind: 'moot', moot: { name: 'solo' } });
      expect(exported.pages().some((p) => p.key === 'rename-moot:solo')).toBe(true);
      await exported.press('rename-moot:solo', 'cancel');
      expect(exported.pages().some((p) => p.key === 'rename-moot:solo')).toBe(false);
    } finally {
      await live.close();
    }
    const spy = vi.spyOn(PagePanel, 'refreshAll');
    await run('crewforge.refreshObject', { kind: 'moot' });
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
    for (const id of ['crewforge.refreshObject', 'crewforge.addMemoryFact', 'crewforge.clearMemory']) await run(id, { kind: 'message', text: 'Memory' });
    expect(recorded.errors).toEqual([]);
  });

  it('refreshes the open pages after Rename Crew ends', async () => {
    const spy = vi.spyOn(PagePanel, 'refreshAll');
    await run('crewforge.renameCrew');
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
  });

  it('opens text as a read-only document, and ignores a call without text', async () => {
    await run('crewforge.openText', { path: '/a/b.md', text: 'hello', language: 'markdown' });
    expect(recorded.shownDocuments).toEqual(['crewforge-live:/a/b.md (markdown)']);
    await run('crewforge.openText');
    expect(recorded.shownDocuments).toHaveLength(1);
  });

  it('Copy Name commands put the name of a row on the clipboard, and do nothing for a row without one', async () => {
    await run('crewforge.copyName.Agent', { kind: 'member', crew: {}, view: { label: 'demo-coordinator' } });
    expect(recorded.clipboard).toEqual(['demo-coordinator']);
    await run('crewforge.copyName.Crew', { kind: 'crew', crew: { name: 'lab-ops' } });
    expect(recorded.clipboard.at(-1)).toBe('lab-ops');
    await run('crewforge.copyName.Crew');
    expect(recorded.clipboard).toHaveLength(2);
    expect(recorded.errors).toEqual([]);
  });

  it('says who CrewForge acts as again when a sign-in changes, for CrewForge\'s own provider only', async () => {
    let reads = 0;
    PagePanel.show(Uri.file('/ext') as never, 'overview', { title: () => 'Moots', render: async () => `<p>${++reads}</p>`, actions: {}, refreshMs: () => undefined });
    await recorded.panels[0].webview.receive({ type: 'ready' });
    await vi.waitFor(() => expect(reads).toBeGreaterThan(0));
    const before = reads;
    recorded.sessionListeners.forEach((l) => l({ provider: { id: 'github' } }));
    await new Promise((r) => setTimeout(r, 20));
    expect(reads).toBe(before);
    recorded.sessionListeners.forEach((l) => l({ provider: { id: 'crewforge-oidc' } }));
    await vi.waitFor(() => expect(reads).toBeGreaterThan(before));
  });

  it('follows a context switch: the status bar and the open pages read the context the setting now names', async () => {
    const two = await startFakeApi({ otherContexts: [{ name: 'down', server: 'http://127.0.0.1:1' }] });
    try {
      recorded.settings.set('crewforge.kubeconfig', two.kubeconfig);
      const changed = () => recorded.configListeners.forEach((l) => l({ affectsConfiguration: (x) => x === 'crewforge' }));
      changed();
      const status = recorded.statusBarItems.find((i) => i.command?.command === 'crewforge.selectContext')!;
      await vi.waitFor(() => expect(status.text).toContain('fake'), { timeout: 10_000 });
      // The Moots view has read the cluster, so it holds a connection made from the old setting.
      await (recorded.treeViews[0].options.treeDataProvider as { getChildren: () => Promise<unknown> }).getChildren();
      let reads = 0;
      PagePanel.show(Uri.file('/ext') as never, 'overview', { title: () => 'Moots', render: async () => `<p>${++reads}</p>`, actions: {}, refreshMs: () => undefined });
      await recorded.panels[0].webview.receive({ type: 'ready' });
      await vi.waitFor(() => expect(reads).toBeGreaterThan(0), { timeout: 10_000 });
      const before = reads;
      recorded.settings.set('crewforge.context', 'down');
      changed();
      await vi.waitFor(() => expect(status.text).toContain('down'), { timeout: 10_000 });
      await vi.waitFor(() => expect(reads).toBeGreaterThan(before), { timeout: 10_000 });
    } finally {
      await two.close();
    }
  });

  it('links a chat to the agents of the crew source open in the workspace', async () => {
    await loadBundle();
    await run('crewforge.askCrew', { kind: 'crew', crew: { name: 'demo', namespace: 'somewhere', ready: true, phase: 'Ready' } });
    const states = () => recorded.panels[0].webview.posted as { type: string; links?: { agents: string[] } }[];
    await vi.waitFor(() => expect(states().at(-1)?.links?.agents).toEqual([]));
  });
});

describe('the Moot, Crew Sources and run commands of the rework', () => {
  const crew = { name: 'lab-ops', namespace: 'team-a', ready: true, phase: 'Ready' };
  const mootNode = (crews: unknown[] = [crew]) => ({ kind: 'namespace', group: { namespace: 'team-a', crews, moot: { name: 'team-a' } } });

  it('opens the page of a Moot from its row, and ignores a node that is no Moot', async () => {
    await run('crewforge.openMootPage', mootNode());
    await run('crewforge.openMootPage', { kind: 'message', text: 'x' });
    await run('crewforge.openMootPage');
    expect(recorded.panels.map((p) => p.title)).toEqual(['team-a']);
  });

  it('asks a Moot crew: its only crew, the one picked, or says it has none', async () => {
    await run('crewforge.askCrew', mootNode([]));
    expect(recorded.info.at(-1)).toBe('This Moot has no crews to ask yet.');
    await run('crewforge.askCrew', mootNode());
    expect(recorded.panels.map((p) => p.title)).toEqual(['Ask lab-ops']);
    recorded.quickPicks.push((items: { crew: unknown }[]) => items[1]);
    await run('crewforge.askCrew', mootNode([crew, { ...crew, name: 'second' }]));
    expect(recorded.quickPickPlaceholders.at(-1)).toBe('Ask which crew of this Moot?');
    expect(recorded.panels.map((p) => p.title)).toContain('Ask second');
  });

  it('opens the memory of a Moot crew, and the memory of a crew', async () => {
    await run('crewforge.openCrewMemory', mootNode());
    await run('crewforge.openCrewMemory', { kind: 'crew', crew });
    await run('crewforge.openCrewMemory');
    expect(recorded.panels.filter((p) => p.title.toLowerCase().includes('memory')).length).toBeGreaterThan(0);
  });

  it('exports and imports memory from a right-click on a crew or a Moot, and does nothing for a row without memory', async () => {
    recorded.openDialog = undefined;
    await run('crewforge.exportMemory', { kind: 'crew', crew });
    await run('crewforge.importMemory', { kind: 'crew', crew });
    await run('crewforge.exportMemory', mootNode());
    await run('crewforge.importMemory', mootNode());
    await run('crewforge.exportMemory');
    expect(recorded.panels.filter((p) => p.title.toLowerCase().includes('memory')).length).toBeGreaterThan(1);
  });

  it('creates a crew in a Moot, and deploys a listed crew source to one', async () => {
    await run('crewforge.createCrewHere', mootNode());
    expect(PagePanel.find('add-crew')).toBeDefined();
    expect(PagePanel.find('add-crew')?.model.title()).toBe('New crew in Moot team-a');
    await run('crewforge.deploySourceHere', mootNode());
    expect(recorded.quickPickPlaceholders.at(-1)).toContain('No crew sources on the list');
    await run('crewforge.deploySourceHere', { kind: 'message', text: 'x' });
    expect(recorded.errors).toEqual([]);
  });

  it('adds an existing crew from a folder the person picks, and removes it from the list with its files kept', async () => {
    await run('crewforge.addExistingCrew');
    expect(workspaceState.get('crewforge.crewSources')).toBeUndefined();
    const folder = path.join(__dirname, 'fixtures', 'sources', 'bundles', 'demo');
    recorded.files.set('**/*.{yaml,yml}', [path.join(folder, 'crew', '02-crew.yaml')]);
    const field = (name: string, value: string) => exported.press('add-crew', 'field', JSON.stringify({ field: name, value }));
    await field('folder', folder);
    await exported.press('add-crew', 'search');
    await exported.press('add-crew', 'add');
    expect(workspaceState.get('crewforge.crewSources')).toEqual([path.join(folder, 'crew')]);
    const provider = recorded.treeViews[1].options.treeDataProvider as { getChildren: () => Promise<{ kind: string }[]> };
    const [source] = await provider.getChildren();
    expect(source.kind).toBe('source');
    await run('crewforge.removeFromList', source);
    expect(workspaceState.get('crewforge.crewSources')).toEqual([]);
    expect(recorded.said.at(-1)).toContain('Its files are kept');
    expect(recorded.trashed).toEqual([]);
  });

  it('routes Delete, Deploy Here, Run Fitness and Follow Rollout of a listed crew source and a Moot', async () => {
    const BUNDLE = path.join(__dirname, 'fixtures', 'sources', 'bundles', 'demo', 'crew');
    await addToList(BUNDLE);
    recorded.files.set('**/*.{yaml,yml}', [path.join(BUNDLE, '02-crew.yaml')]);
    const provider = recorded.treeViews[1].options.treeDataProvider as { getChildren: () => Promise<{ kind: string }[]> };
    const [source] = await provider.getChildren();
    await run('crewforge.deleteMoot', mootNode());
    recorded.quickPicks.push((items: unknown[]) => items[0]);
    await run('crewforge.deploySourceHere', mootNode());
    expect(recorded.quickPickPlaceholders.some((p) => p?.startsWith('Deploy which crew source to team-a?'))).toBe(true);
    await run('crewforge.runFitness', source);
    await run('crewforge.runFitness', { kind: 'message', text: 'x' });
    await run('crewforge.followRollout', source);
    await run('crewforge.runScenario', source);
    expect(recorded.panels).toEqual([]);
  });

  it('opens a declared object at its line, and does nothing for anything else', async () => {
    await run('crewforge.editSource', { kind: 'declared', entry: {}, item: { label: 'a', tooltip: '', icon: 'x', file: '/w/a.yaml', line: 4 } });
    expect(recorded.executed.at(-1)).toMatchObject({ id: 'vscode.open', args: [{ fsPath: '/w/a.yaml' }, { selection: { startLine: 4 } }] });
    const count = recorded.executed.length;
    await run('crewforge.editSource', { kind: 'message', text: 'x' });
    await run('crewforge.editSource');
    expect(recorded.executed).toHaveLength(count);
  });

  it('opens the fitness page for a run, a crew, or nothing', async () => {
    const view = { label: 'run', tooltip: '', icon: 'x', run: { kind: 'CrewFitnessSuite', name: 'r1', namespace: 'team-a', crew: 'lab-ops', phase: 'Completed', createdAt: '', assertions: [] } };
    await run('crewforge.showRun', { kind: 'member', crew, view });
    await run('crewforge.showRun', { kind: 'crew', crew });
    await run('crewforge.showRun');
    expect(recorded.panels.map((p) => p.title)).toEqual(['lab-ops fitness']);
    expect(recorded.errors).toEqual([]);
  });

  it('runs a scenario from a live row or a source row', async () => {
    await run('crewforge.runScenario', { kind: 'member', crew, view: { label: 's', tooltip: '', icon: 'x' } });
    await run('crewforge.runScenario', { kind: 'message', text: 'x' });
    expect(recorded.errors).toEqual([]);
  });
});

describe('defining a crew in the extension', () => {
  const FIXTURE = path.join(__dirname, 'fixtures', 'sources', 'bundles', 'demo', 'crew');
  type Node = { kind: string; section?: string; item?: { label: string }; entry?: unknown };
  const provider = () => recorded.treeViews[1].options.treeDataProvider as { getChildren: (n?: Node) => Promise<Node[]> };

  it('adds an object to a bundle from its group, removes it again, and reveals a group from the dashboard', async () => {
    const dir = path.join(storage, 'demo');
    fs.cpSync(FIXTURE, dir, { recursive: true });
    await addToList(dir);
    recorded.files.set('**/*.{yaml,yml}', [path.join(dir, '02-crew.yaml')]);
    const [source] = await provider().getChildren();
    const sinks = (await provider().getChildren(source)).find((n) => n.kind === 'declSection' && n.section === 'notifications')!;
    const adding = run('crewforge.addNotificationSink', sinks);
    const form = 'form:Add NotificationSink to demo';
    await vi.waitFor(() => expect(PagePanel.find(form)).toBeDefined());
    await exported.press(form, 'field', JSON.stringify({ field: 'name', value: 'pager' }));
    await exported.press(form, 'field', JSON.stringify({ field: 'url', value: 'https://ntfy.example.com/lab' }));
    await exported.press(form, 'submit');
    await adding;
    const file = path.join(dir, 'notificationsink-pager.yaml');
    expect(fs.readFileSync(file, 'utf8')).toContain('kind: NotificationSink');
    expect(recorded.executed.map((e) => e.id)).toEqual(['vscode.open', 'crewforge.lintCrew']);
    expect(recorded.revealed.at(-1)).toMatchObject({ view: 'crewforge.sources', node: { kind: 'declared', item: { label: 'pager' } } });

    const [reloaded] = await provider().getChildren();
    const group = (await provider().getChildren(reloaded)).find((n) => n.kind === 'declSection' && n.section === 'notifications')!;
    const [pager] = await provider().getChildren(group);
    recorded.warningAnswers.push('Remove');
    await run('crewforge.removeFromSource', pager);
    expect(recorded.trashed).toEqual([`${file} (trash)`]);

    await run('crewforge.openCrewDashboard', reloaded);
    expect(await exported.press(`crew:${dir}`, 'group', 'models')).toBe(true);
    expect(recorded.revealed.at(-1)).toMatchObject({ view: 'crewforge.sources', node: { kind: 'declSection', section: 'models' }, options: { expand: true } });
    await exported.press(`crew:${dir}`, 'group', 'deployment');
    expect(recorded.revealed.at(-1)).toMatchObject({ node: { kind: 'source' } });
    const count = recorded.revealed.length;
    await exported.press(`crew:${dir}`, 'group', 'not-a-group');
    expect(recorded.revealed).toHaveLength(count);
  });

  it("reveals a live crew's group in Moots, and shows a tool's details", async () => {
    const cluster = seedInfrastructure(seedCrew(new FakeCluster()));
    const live = await startFakeApi({ cluster });
    try {
      recorded.settings.set('crewforge.kubeconfig', live.kubeconfig);
      const crew = { name: 'lab-ops', namespace: 'team-a', ready: true, phase: 'Ready' };
      await run('crewforge.openCrewDashboard', { kind: 'crew', crew });
      // Each read of the page runs `helm status` for the release; without helm the read is quick and the same on every host.
      await withoutPrograms(async () => {
        // The first press reads the crew, as the page does when its script starts.
        await exported.press('crew:team-a/lab-ops', 'refresh');
        await exported.press('crew:team-a/lab-ops', 'group', 'rag');
      });
      expect(recorded.revealed.at(-1)).toMatchObject({ view: 'crewforge.crews', node: { kind: 'section', section: 'rag' }, options: { select: true, expand: true } });
      const tool = { kind: 'member', crew, view: { label: 't', tooltip: '', icon: 'wrench', tool: { info: { name: 't', agents: ['k8s'] } } } };
      await run('crewforge.showToolDetails', tool);
      expect(recorded.shownDocuments.at(-1)).toBe('crewforge-live:/team-a/lab-ops/tools/t.md (markdown)');
    } finally {
      await live.close();
    }
  });
});

describe('Commands', () => {
  const tree = () => new CrewTreeProvider();
  const view = (id = 'crewforge.crews') => ({ id, reveal: (node: unknown, options?: unknown) => (recorded.revealed.push({ view: id, node, options }), Promise.resolve()) }) as unknown as FakeTreeView;

  it('reveals a live crew in the Moots view, or says its namespace is not listed', async () => {
    const commands = new Commands(Uri.file('/ext') as never, tree(), view() as never, new ConversationStore(path.join(storage, 'c')));
    await commands.revealLive({ name: 'lab-ops', namespace: 'team-a', ready: true, phase: 'Ready' });
    expect(recorded.revealed).toMatchObject([{ view: 'crewforge.crews', node: { kind: 'crew', crew: { name: 'lab-ops' } }, options: { select: true, expand: true } }]);
    await commands.revealLive({ name: 'lab-ops', namespace: 'elsewhere', ready: true, phase: 'Ready' });
    expect(recorded.info.at(-1)).toContain('does not list elsewhere');
  });

  it('selects a Moot in the Moots view once it is listed, and leaves the view alone for one it does not list', async () => {
    const found = { kind: 'namespace', group: { namespace: 'solo' } };
    const tree = { refresh: () => undefined, mootNodeFor: async (name: string) => (name === 'solo' ? found : undefined) };
    const commands = new Commands(Uri.file('/ext') as never, tree as never, view() as never, new ConversationStore(path.join(storage, 'c')));
    await commands.revealMoot('solo');
    await commands.revealMoot('elsewhere');
    expect(recorded.revealed).toMatchObject([{ view: 'crewforge.crews', node: found, options: { select: true, expand: true } }]);
  });

  it('asks the last question again from the newest saved conversation, or says there is none', async () => {
    const store = new ConversationStore(path.join(storage, 'c'));
    const commands = new Commands(Uri.file('/ext') as never, tree(), view() as never, store);
    const crew = { name: 'lab-ops', namespace: 'team-a', ready: true, phase: 'Ready' };
    await commands.reaskLast(crew);
    expect(recorded.info.at(-1)).toBe('There is no earlier question for lab-ops to ask again. Ask it one in the chat.');
    for (const p of recorded.panels) p.dispose();
    const saved = newConversation('fake', 'team-a', 'lab-ops');
    saved.messages.push({ role: 'user', content: 'Which nodes have a GPU?', timestamp: saved.startedAt });
    await store.save(saved);
    await commands.reaskLast(crew);
    expect(api.posts.map((p) => JSON.parse(p.body).message)).toContain('Which nodes have a GPU?');
    // The question reached the gateway over a port-forward, carrying the kubeconfig's token.
    expect(api.gatewayRequests.length).toBeGreaterThan(0);
    expect(api.gatewayRequests.every((r) => r.authorization === 'Bearer t')).toBe(true);
    await commands.reaskLast(crew);
    expect(recorded.panels.filter((p) => p.title === 'Ask lab-ops')).toHaveLength(2);
  });
});

describe('the Logs button of a Runtime tab', () => {
  it('names a container, and refuses anything else the page could send', async () => {
    const { podLogsTarget } = await import('../src/extension');
    expect(podLogsTarget(JSON.stringify({ namespace: 'n', pod: 'p', container: 'c', previous: true }))).toEqual({ namespace: 'n', pod: 'p', container: 'c', previous: true });
    expect(podLogsTarget({ namespace: 'n', pod: 'p', container: 'c' })).toEqual({ namespace: 'n', pod: 'p', container: 'c', previous: false });
    for (const bad of [undefined, 'not json', '{"namespace":1}', 'null', JSON.stringify({ namespace: 'n', pod: 'p' })]) expect(podLogsTarget(bad)).toBeUndefined();
  });
});

