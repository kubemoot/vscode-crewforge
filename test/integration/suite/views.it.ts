import * as assert from 'node:assert/strict';
import * as path from 'node:path';
import * as vscode from 'vscode';
import type { CrewForgeApi } from '../../../src/extension';
import type { CrewNode } from '../../../src/views/crewTree';
import type { SourceNode } from '../../../src/views/sourceTree';
import { addFixtureSource, answerWarnings, closeAll, crewforge, liveCrew, pageShows, sourceNode, until } from './helpers';

const workspace = process.env.CREWFORGE_IT_WORKSPACE ?? '';

/** The text of the active editor, once one shows a document whose URI matches. */
async function editorShowing(scheme: string, words: string[]): Promise<string> {
  return until(
    `an editor of ${scheme} showing ${words.join(', ')}`,
    () => {
      const doc = vscode.window.activeTextEditor?.document;
      return doc?.uri.scheme === scheme && words.every((w) => doc.getText().includes(w)) ? doc.getText() : undefined;
    },
    () => vscode.window.activeTextEditor?.document.uri.toString(),
  );
}

const API = process.env.CREWFORGE_IT_API ?? '';

type Suite = { metadata: { name: string }; spec: { iterations?: number; scripts: { testRef: string }[] } };

/** The CrewFitnessSuites in a namespace of the fake cluster. */
async function suites(namespace: string): Promise<Suite[]> {
  return ((await (await fetch(`${API}/apis/kubemoot.ai/v1alpha1/namespaces/${namespace}/crewfitnesssuites`)).json()) as { items: Suite[] }).items;
}

/** Accepts each quick pick VS Code shows, as Enter would, until `done` finds what it waits for. */
async function acceptPicksUntil<T>(what: string, done: () => Promise<T | undefined>): Promise<T> {
  return until(what, async () => {
    await vscode.commands.executeCommand('workbench.action.acceptSelectedQuickOpenItem');
    return done();
  });
}

/** The Fitness group of a live crew in Moots. */
async function fitnessGroup(api: CrewForgeApi, namespace: string, name: string): Promise<CrewNode> {
  const crew = await liveCrew(api, namespace, name);
  const group = (await api.crews.getChildren(crew)).find((n) => n.kind === 'section' && n.section === 'fitness');
  assert.ok(group, `${name} has a Fitness group`);
  return group;
}

describe('CrewForge views and commands in a real VS Code', () => {
  let api: CrewForgeApi;

  before(async () => {
    api = await crewforge();
    await vscode.commands.executeCommand('workbench.view.extension.kubemoot');
    await addFixtureSource(api, workspace);
  });
  let warnings: ReturnType<typeof answerWarnings>;
  beforeEach(() => {
    // A run asks before it deletes the crew's memory: the tests that start runs press Run Fitness.
    warnings = answerWarnings(api, 'Run Fitness');
  });
  afterEach(async () => {
    warnings.restore();
    await closeAll();
    // Each test starts grouped by Moot, so a test that fails while the list is flat cannot change what the next one reads.
    if (!api.crews.grouped) await vscode.commands.executeCommand('crewforge.groupByNamespace');
  });

  it('Moots lists each Moot with its crews, Show as a Flat List lists the crews by the name people read, and Group by Moot brings the Moots back', async () => {
    await vscode.commands.executeCommand('crewforge.listFlat');
    const rows = await until('the flat list of crews', async () => {
      const items = (await api.crews.getChildren()).filter((n) => n.kind === 'crew').map((n) => api.crews.getTreeItem(n));
      return items.length === 2 ? items : undefined;
    }, () => api.crews.known);
    assert.deepEqual(rows.map((i) => i.label), ['Demo Crew', 'lab-ops']);
    // A row is the Moot and a short status; the agent counts live on the crew's page.
    assert.deepEqual(rows.map((i) => i.description), ['somewhere · Ready', 'team-a · Ready']);
    assert.deepEqual(rows.map((i) => String(i.tooltip)), ['Demo Crew (Crew): somewhere · Ready', 'lab-ops (Crew): team-a · Ready']);
    await vscode.commands.executeCommand('crewforge.openCrewDashboard', await liveCrew(api, 'team-a', 'lab-ops'));
    await pageShows(api, 'crew:team-a/lab-ops', ['Agents (2)']);
    await vscode.commands.executeCommand('crewforge.groupByNamespace');
    try {
      const namespaces = await until('the crews grouped under Moots', async () => {
        const roots = await api.crews.getChildren();
        return roots.every((n) => n.kind !== 'crew') && roots.some((n) => n.kind === 'namespace') ? roots : undefined;
      });
      assert.deepEqual(namespaces.filter((n) => n.kind === 'namespace').map((n) => api.crews.getTreeItem(n).label), ['somewhere', 'team-a']);
      const demo = await liveCrew(api, 'somewhere', 'demo');
      assert.equal(api.crews.getParent(demo)?.kind, 'namespace');
    } finally {
      await vscode.commands.executeCommand('crewforge.groupByNamespace');
    }
    assert.equal(api.crews.grouped, true);
  });

  it('a live crew lists the fitness scenarios it carries, and runs one from them', async () => {
    const crew = await liveCrew(api, 'somewhere', 'demo');
    const fitness = (await api.crews.getChildren(crew)).find((n) => n.kind === 'section' && n.section === 'fitness');
    assert.ok(fitness, 'the crew has a Fitness group');
    // The group's row says only that the source's scenarios changed since the deploy; the scenarios and runs are its children.
    assert.equal(api.crews.getTreeItem(fitness).description, 'Changed since deploy: 1 no longer in the source');
    const rowsUnder = (await api.crews.getChildren(fitness)).map((n) => api.crews.getTreeItem(n));
    assert.equal(rowsUnder.filter((i) => i.contextValue === 'liveScenario').length, 1);
    // The demo crew's runs: the finished demo-smoke and the demo-judging suite the judge-polling test follows.
    assert.deepEqual(rowsUnder.filter((i) => String(i.contextValue).startsWith('liveObject')).map((i) => i.label).sort(), ['demo-judging', 'demo-smoke']);
    const members = await api.crews.getChildren(fitness);
    const greeting = members.find((n) => api.crews.getTreeItem(n).label === 'greeting');
    assert.ok(greeting, members.map((n) => api.crews.getTreeItem(n).label).join(', '));
    assert.equal(api.crews.getTreeItem(greeting).contextValue, 'liveScenario');
    await vscode.commands.executeCommand('crewforge.runScenario', greeting);
    const started = await until('the suite of the one scenario in the cluster', async () => (await suites('somewhere')).find((s) => s.metadata.name.startsWith('demo-greeting-')));
    assert.deepEqual(started.spec.scripts.map((s) => s.testRef), ['greeting']);
  });

  it('a run asks first, naming the crew, the Moot and the memory it deletes, and starts nothing when declined or when Export Memory First is chosen', async () => {
    const fitness = await fitnessGroup(api, 'team-a', 'lab-ops');
    for (const answer of [undefined, 'Export Memory First...']) {
      warnings.restore();
      warnings = answerWarnings(api, answer);
      const before = (await suites('team-a')).length;
      await vscode.commands.executeCommand('crewforge.runDeployedFitness', fitness);
      const ask = warnings.shown.find((w) => w.message.startsWith('Run fitness on crew lab-ops in Moot'));
      assert.ok(ask, JSON.stringify(warnings.shown));
      assert.match(ask.detail ?? '', /deletes all of crew lab-ops's memory in Moot .* before every trial\. It is not restored\./);
      assert.ok(ask.buttons.includes('Run Fitness') && ask.buttons.includes('Export Memory First...'), ask.buttons.join(', '));
      assert.equal((await suites('team-a')).length, before, `answer ${String(answer)} starts nothing`);
    }
  });

  it('Run Scenarios... runs the picked scenarios, all checked at first, for the iterations picked, as one suite', async () => {
    const fitness = await fitnessGroup(api, 'team-a', 'lab-ops');
    const asked = vscode.commands.executeCommand('crewforge.runScenarioBatch', fitness);
    const suite = await acceptPicksUntil('the batch of every lab-ops scenario in the cluster', async () => (await suites('team-a')).find((s) => s.metadata.name.startsWith('lab-ops-all-')));
    await asked;
    assert.deepEqual(suite.spec.scripts.map((s) => s.testRef), ['events', 'gpus', 'pods']);
    assert.equal(suite.spec.iterations, 1);
  });

  it('Run Selected runs the selected scenario rows as one batch, and refuses while a run of the crew is in progress', async () => {
    const fitness = await fitnessGroup(api, 'team-a', 'lab-ops');
    const rows = (await api.crews.getChildren(fitness)).filter((n) => api.crews.getTreeItem(n).contextValue === 'liveScenario');
    assert.deepEqual(rows.map((n) => api.crews.getTreeItem(n).label), ['events', 'gpus', 'pods']);
    const asked = vscode.commands.executeCommand('crewforge.runSelectedScenarios', rows[0], [rows[0], rows[2]]);
    const batch = await acceptPicksUntil('the batch of two lab-ops scenarios in the cluster', async () => (await suites('team-a')).find((s) => s.metadata.name.startsWith('lab-ops-batch-2-')));
    await asked;
    assert.deepEqual(batch.spec.scripts.map((s) => s.testRef), ['events', 'pods']);
    const busy = { apiVersion: 'kubemoot.ai/v1alpha1', kind: 'CrewFitnessSuite', metadata: { name: 'lab-ops-busy', namespace: 'team-a' }, spec: { crewRef: 'lab-ops' }, status: { phase: 'Running' } };
    await fetch(`${API}/apis/kubemoot.ai/v1alpha1/namespaces/team-a/crewfitnesssuites`, { method: 'POST', body: JSON.stringify(busy) });
    try {
      const before = (await suites('team-a')).length;
      await vscode.commands.executeCommand('crewforge.runDeployedFitness', fitness);
      assert.equal((await suites('team-a')).length, before);
    } finally {
      await fetch(`${API}/apis/kubemoot.ai/v1alpha1/namespaces/team-a/crewfitnesssuites/lab-ops-busy`, { method: 'DELETE' });
    }
  });

  it('Moots lists the crews, and a crew expands to what it is made of', async () => {
    const crew = await liveCrew(api, 'team-a', 'lab-ops');
    assert.equal(api.crews.getTreeItem(crew).label, 'lab-ops');
    assert.equal(api.crews.getTreeItem(crew).description, 'Ready');
    // Where the crew's source stands is on its page, not on the row.
    await vscode.commands.executeCommand('crewforge.openCrewDashboard', crew);
    await pageShows(api, 'crew:team-a/lab-ops', ['No workspace source renders this crew']);
    const sections = (await api.crews.getChildren(crew)).map((n) => String(api.crews.getTreeItem(n).label));
    assert.ok(sections.some((l) => l.startsWith('Agents')), sections.join(', '));
    const demo = api.crews.getTreeItem(await liveCrew(api, 'somewhere', 'demo'));
    assert.equal(demo.description, 'Ready');
    const demoNode = await liveCrew(api, 'somewhere', 'demo');
    await vscode.commands.executeCommand('crewforge.openCrewDashboard', demoNode);
    // A crew with a source has one page, keyed by its source, whichever row opens it.
    const key = `crew:${(await sourceNode(api, 'demo/crew')).entry.source.root}`;
    await pageShows(api, key, ['Source']);
    await vscode.commands.executeCommand('crewforge.openCrewDashboard', await sourceNode(api, 'demo/crew'));
    assert.equal(api.pages().filter((p) => p.title === 'Demo Crew').length, 1);
  });

  it('a live crew shows every group in order, a shared Model marked so, and where a tool comes from', async () => {
    const crew = await liveCrew(api, 'team-a', 'lab-ops');
    const sections = await api.crews.getChildren(crew);
    const labels = sections.map((n) => String(api.crews.getTreeItem(n).label));
    assert.deepEqual(labels, ['Agents', 'Prompts', 'Skills', 'Models', 'RAG Sources', 'Tools', 'Policies', 'Archetypes', 'Notifications', 'Recruitments', 'Fitness', 'Deployment', 'Memory']);
    const models = await api.crews.getChildren(sections[3]);
    const shared = models.map((n) => api.crews.getTreeItem(n)).find((i) => i.label === 'big');
    // The row is a name and a short status; the kind and model facts are on the object's page.
    assert.equal(shared?.description, 'Shared');
    // A tooltip is one line; the Shared line is on the object's page.
    assert.equal(shared?.tooltip, 'big (Model): Shared');
    const sharedNode = models.find((n) => api.crews.getTreeItem(n).label === 'big');
    assert.ok(sharedNode);
    await vscode.commands.executeCommand('crewforge.openObjectPage', sharedNode);
    await until('the page of the shared Model to say who owns it', () => api.pages().find((p) => p.key.endsWith('/Model/big') && p.shown?.includes('Shared: owned by crew')), () => api.pages());
    assert.equal(shared?.contextValue, 'liveObject-shared:Model');
    // Tools lists the MCP servers; each expands to the tools the crew's agents use from it.
    const servers = await api.crews.getChildren(sections[5]);
    const server = servers.find((n) => api.crews.getTreeItem(n).label === 'kubernetes');
    assert.ok(server, servers.map((n) => String(api.crews.getTreeItem(n).label)).join(', '));
    const tools = await api.crews.getChildren(server);
    const pods = tools.find((n) => api.crews.getTreeItem(n).label === 'pods_list');
    assert.ok(pods, 'pods_list is listed under its server');
    assert.equal(api.crews.getTreeItem(pods).description, undefined);
    await vscode.commands.executeCommand('crewforge.showToolDetails', pods);
    await editorShowing('crewforge-live', ['# Tool pods_list', 'List pods', '"namespace"']);
  });

  it('Add Skill writes a new object into a bundle source, opens it, and shows it in Crew Sources', async () => {
    const source = await sourceNode(api, 'demo/crew');
    const skills = (await api.sources.getChildren(source)).find((n) => n.kind === 'declSection' && n.section === 'skills');
    assert.ok(skills, 'the source has a Skills group');
    await vscode.commands.executeCommand('crewforge.addSkill', skills, { name: 'restart', description: 'Restart a crashing pod', order: '10' });
    await editorShowing('file', ['kind: Skill', 'name: restart', 'namespace: somewhere']);
    await until(
      'the new Skill in Crew Sources',
      async () => {
        const fresh = await sourceNode(api, 'demo/crew');
        const group = (await api.sources.getChildren(fresh)).find((n) => n.kind === 'declSection' && n.section === 'skills');
        const items = group ? await api.sources.getChildren(group) : [];
        return items.find((n) => n.kind === 'declared' && n.item.label === 'restart');
      },
      () => api.sources.known.map((e) => e.source.root),
    );
  });

  it('Crew Sources lists the source by its crew name, where it stands, and its deployment', async () => {
    const source = await sourceNode(api, 'demo/crew');
    const item = api.sources.getTreeItem(source);
    assert.equal(item.label, 'demo');
    await until('the source to say it is deployed and edited', () => String(api.sources.getTreeItem(source).description) === 'Deployed to Moot somewhere, edited' || undefined, () => api.sources.getTreeItem(source).description);
    const edited = api.sources.getTreeItem(source);
    assert.equal((edited.iconPath as vscode.ThemeIcon).id, 'diff');
    assert.ok(String(edited.tooltip).includes('edited'), String(edited.tooltip));
    const children = await api.sources.getChildren(source);
    assert.ok(children.some((n) => n.kind === 'deployment' && n.deployment.namespace === 'somewhere'), children.map((n) => n.kind).join(', '));
  });

  it('Show Live YAML opens the live Crew', async () => {
    await vscode.commands.executeCommand('crewforge.showLiveYaml', await liveCrew(api, 'team-a', 'lab-ops'));
    await editorShowing('crewforge-live', ['kind: Crew', 'lab-ops']);
  });

  it('Compare with Live opens the diff editor for a changed object', async () => {
    const source = await sourceNode(api, 'demo/crew');
    const deployment = (await api.sources.getChildren(source)).find((n): n is Extract<SourceNode, { kind: 'deployment' }> => n.kind === 'deployment');
    assert.ok(deployment, 'the demo source has a deployment');
    const resource = (await api.sources.getChildren(deployment)).find((n) => n.kind === 'resource' && n.drift.kind === 'Crew');
    assert.ok(resource && resource.kind === 'resource' && resource.drift.state === 'changed', JSON.stringify(resource && resource.kind === 'resource' && resource.drift.state));
    await vscode.commands.executeCommand('crewforge.showDrift', resource);
    await until('a diff editor', () => vscode.window.tabGroups.activeTabGroup.activeTab?.input instanceof vscode.TabInputTextDiff || undefined, () => vscode.window.tabGroups.activeTabGroup.activeTab?.label);
  });

  it('Lint runs on a bundle source without helm and reports no errors in its files', async () => {
    const source = await sourceNode(api, 'demo/crew');
    await vscode.commands.executeCommand('crewforge.lintCrew', source);
    const errors = vscode.languages.getDiagnostics().flatMap(([uri, list]) => (uri.fsPath.startsWith(source.entry.source.root) ? list.filter((d) => d.severity === vscode.DiagnosticSeverity.Error) : []));
    assert.deepEqual(errors.map((d) => d.message), []);
  });

  it("Edit Scheduling Needs writes a phase's needs into the crew's CrewSchedulingPolicy and opens it at the rule", async () => {
    const group = async (section: string) => {
      const found = (await api.sources.getChildren(await sourceNode(api, 'demo/crew'))).find((n) => n.kind === 'declSection' && n.section === section);
      assert.ok(found, `the source has a ${section} group`);
      return found;
    };
    await vscode.commands.executeCommand('crewforge.addCrewSchedulingPolicy', await group('policies'), { name: 'demo-scheduling' });
    await editorShowing('file', ['kind: CrewSchedulingPolicy', 'name: demo-scheduling']);
    await until('the policy in Crew Sources', async () => {
      const items = await api.sources.getChildren(await group('policies'));
      return items.find((n) => n.kind === 'declared' && n.item.label === 'demo-scheduling');
    });
    await vscode.commands.executeCommand('crewforge.editSchedulingNeeds', await group('models'), { phase: 'triage', capabilities: 'tool-calling', size: 'small', preferFaster: '30' });
    const text = await editorShowing('file', ['kubemoot.ai/size: small', 'preferFaster: 30']);
    assert.equal(vscode.window.activeTextEditor?.document.lineAt(vscode.window.activeTextEditor.selection.active.line).text, '    - phase: triage', text);
  });

  it('View in CrewForge selects the Crew of a manifest in Crew Sources and opens its dashboard', async () => {
    const file = vscode.Uri.file(path.join(workspace, 'demo', 'crew', '02-crew.yaml'));
    await vscode.commands.executeCommand('crewforge.viewInCrewForge', file);
    await until('the Crew selected in Crew Sources', () => api.sourcesView.selection.find((n) => n.kind === 'declared' && n.item.label === 'demo'), () => api.sourcesView.selection);
    const source = await sourceNode(api, 'demo/crew');
    await pageShows(api, `crew:${source.entry.source.root}`, ['demo']);
  });

  it('an unreachable context is said plainly in the tree and the Crews Overview, with Select Kubernetes Context', async () => {
    const settings = vscode.workspace.getConfiguration('crewforge');
    await settings.update('context', 'down', vscode.ConfigurationTarget.Global);
    try {
      // The tree has no rows for a cluster it cannot reach: the view's welcome text says so, with the links that fix it.
      await until('the tree to have no rows for the unreachable context', async () => ((await api.crews.getChildren()).length === 0 ? true : undefined), () => api.crews.known);
      await vscode.commands.executeCommand('crewforge.openCrewsOverview');
      await pageShows(api, 'overview', ['No response from context down at http://127.0.0.1:1. Is the cluster running?', 'Select Kubernetes Context', 'connect ECONNREFUSED']);
    } finally {
      await settings.update('context', undefined, vscode.ConfigurationTarget.Global);
    }
  });
});
