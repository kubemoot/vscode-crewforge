import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import type { CrewForgeApi } from '../../../src/extension';
import { openTokenSetting } from '../../../src/settingsLink';
import { JUDGE_DONE_ROUTE, REQUESTS_ROUTE } from '../../fakeRoutes';
import { addFixtureSource, closeAll, crewforge, liveCrew, pageShows, sourceNode, until } from './helpers';

const API = process.env.CREWFORGE_IT_API ?? '';
const workspace = process.env.CREWFORGE_IT_WORKSPACE ?? '';

describe('CrewForge webviews in a real VS Code', () => {
  let api: CrewForgeApi;

  before(async () => {
    api = await crewforge();
    await addFixtureSource(api, workspace);
  });
  afterEach(closeAll);

  it('the Crews Overview shows the crews, not "Reading..."', async () => {
    await vscode.commands.executeCommand('crewforge.openCrewsOverview');
    const shown = await pageShows(api, 'overview', ['Moots', 'lab-ops', 'Demo Crew', 'demo', 'kind-fake']);
    assert.ok(!shown.includes('Reading...'), shown);
    const page = api.pages().find((p) => p.key === 'overview');
    assert.equal(page?.title, 'Moots');
    assert.deepEqual(page?.errors, []);
  });

  it('the dashboard of a live crew shows its agents, titled with its name', async () => {
    const node = await liveCrew(api, 'team-a', 'lab-ops');
    await vscode.commands.executeCommand('crewforge.openCrewDashboard', node);
    await pageShows(api, 'crew:team-a/lab-ops', ['lab-ops', 'Agents', 'coordinator', 'Ready']);
    assert.equal(api.pages().find((p) => p.key === 'crew:team-a/lab-ops')?.title, 'lab-ops');
  });

  it('the dashboard of a live crew counts every group, and a group opens in Moots', async () => {
    const node = await liveCrew(api, 'team-a', 'lab-ops');
    await vscode.commands.executeCommand('crewforge.openCrewDashboard', node);
    await pageShows(api, 'crew:team-a/lab-ops', ['Contents', 'RAG Sources', 'Notifications']);
    assert.ok(await api.press('crew:team-a/lab-ops', 'group', 'models'));
    await until('the Models group selected in Moots', () => api.crewsView.selection.find((n) => n.kind === 'section' && n.section === 'models'), () => api.crewsView.selection);
  });

  it('the dashboard of a crew source shows its source and its deployment', async () => {
    const node = await sourceNode(api, 'demo/crew');
    await vscode.commands.executeCommand('crewforge.openCrewDashboard', node);
    const key = `crew:${node.entry.source.root}`;
    await pageShows(api, key, ['demo', 'Source', 'somewhere']);
    assert.equal(api.pages().find((p) => p.key === key)?.title, 'Demo Crew');
  });

  it('the crew dashboard of a source shows its Source, Live, and Diff tabs', async () => {
    const node = await sourceNode(api, 'demo/crew');
    await vscode.commands.executeCommand('crewforge.openCrewDashboard', node);
    const key = `crew:${node.entry.source.root}`;
    await pageShows(api, key, ['Overview', 'Source', 'Live', 'Diff']);
    assert.ok(await api.press(key, 'tab', 'source'));
    await pageShows(api, key, ['Crew (1)', '02-crew.yaml']);
    await api.press(key, 'tab', 'live');
    await pageShows(api, key, ['Normalized:', 'demo']);
    await api.press(key, 'format', 'yaml:raw');
    await pageShows(api, key, ['Raw:']);
    await api.press(key, 'tab', 'diff');
    await pageShows(api, key, ['objects differ', 'Crew/demo', 'changed', 'A demo crew, changed in the cluster']);
  });

  it('the Live tab of a crew with no local source reads it by its label, and Source says how to open one', async () => {
    const node = await liveCrew(api, 'team-a', 'lab-ops');
    await vscode.commands.executeCommand('crewforge.openCrewDashboard', node);
    const key = 'crew:team-a/lab-ops';
    await pageShows(api, key, ['lab-ops']);
    await api.press(key, 'tab', 'live');
    await pageShows(api, key, ['Agent (2)', 'coordinator', 'k8s']);
    await api.press(key, 'tab', 'source');
    await pageShows(api, key, ['No local source is open', "Open the Crew's Source Folder..."]);
  });

  it('the fitness dashboard lists the runs, titled "<display name> fitness"', async () => {
    const node = await liveCrew(api, 'somewhere', 'demo');
    await vscode.commands.executeCommand('crewforge.openFitnessDashboard', node);
    await pageShows(api, 'fitness:somewhere/demo', ['Runs', 'demo-smoke']);
    assert.equal(api.pages().find((p) => p.key === 'fitness:somewhere/demo')?.title, 'Demo Crew fitness');
  });

  it('the fitness dashboard shows a finished suite from its status, reading only the Kubernetes API', async () => {
    const node = await liveCrew(api, 'team-a', 'lab-ops');
    await vscode.commands.executeCommand('crewforge.openFitnessDashboard', node);
    const key = 'fitness:team-a/lab-ops';
    await pageShows(api, key, ['Runs', 'lab-ops-baseline']);
    assert.ok(await api.press(key, 'select', 'lab-ops-baseline'));
    await pageShows(api, key, [
      'Scenarios',
      'Judge: done, 2 scenarios scored, mean 72',
      'Lists every pod with its phase.',
      'Names the warning events but misses their reasons.',
      'Download the report to read each answer',
      'Download Report',
    ]);
    const shown = api.pages().find((p) => p.key === key)?.shown ?? '';
    assert.ok(!shown.includes('Open in Kubemoot dashboard'), 'with no dashboard address set, the button is left out');
    assert.ok(!shown.includes('Kubemoot dashboard'), 'with no dashboard address set, the page points nowhere that cannot be reached');
    const requests = (await (await fetch(`${API}${REQUESTS_ROUTE}`)).json()) as string[];
    const dashboardReads = requests.filter((r) => /\/api\/v1\/services\?|\/proxy(\/dashboard)?\/api\/(kubemoot|nats)\//.test(r));
    assert.deepEqual(dashboardReads, [], 'CrewForge reads no Kubemoot dashboard API');
  });

  it('a suite being judged leaves "judging" by itself once the judge finishes, with no Refresh', async () => {
    const node = await liveCrew(api, 'somewhere', 'demo');
    await vscode.commands.executeCommand('crewforge.openFitnessDashboard', node);
    const key = 'fitness:somewhere/demo';
    await pageShows(api, key, ['Runs', 'demo-judging']);
    assert.ok(await api.press(key, 'select', 'demo-judging'));
    await pageShows(api, key, ['Judge: judging']);
    assert.equal((await fetch(`${API}${JUDGE_DONE_ROUTE}/somewhere/demo-judging`)).status, 200);
    await pageShows(api, key, ['Judge: done']);
    assert.ok(!(api.pages().find((p) => p.key === key)?.shown ?? '').includes('Judge: judging'));
  });

  it('Open Settings from Ask lands on the Settings editor, and the setting it names is machine scope, so a remote window uses the Remote tab', async () => {
    await openTokenSetting();
    await until('the Settings editor', () => vscode.window.tabGroups.all.flatMap((g) => g.tabs).find((t) => /settings/i.test(t.label)), () => vscode.window.tabGroups.all.flatMap((g) => g.tabs.map((t) => t.label)));
    const declared = vscode.extensions.getExtension('kubemoot.crewforge')?.packageJSON as { contributes: { configuration: { properties: Record<string, { scope?: string }> } } };
    assert.equal(declared.contributes.configuration.properties['crewforge.tokenServiceAccount']?.scope, 'machine');
  });

  it('the chat opens and shows the crew', async () => {
    const node = await liveCrew(api, 'team-a', 'lab-ops');
    await vscode.commands.executeCommand('crewforge.askCrew', node);
    const chat = await until(
      'the chat to show lab-ops',
      () => api.chats().find((c) => c.ready && c.shown?.includes('lab-ops')),
      () => api.chats(),
    );
    assert.ok(chat.shown);
  });
});
