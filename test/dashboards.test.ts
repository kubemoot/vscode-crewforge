import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Connection } from '../src/connection';
import { loadCrewDetails } from '../src/crew/details';
import { Dashboards, mootEvents, type DashboardParts } from '../src/dashboard/register';
import { FitnessActivity } from '../src/fitness/controls';
import type { CrewSummary } from '../src/k8s/crews';
import { KubeError } from '../src/k8s/request';
import { OPENAPI_PATH } from '../src/schema/kubemootSchema';
import { discoverKinds } from '../src/source/live';
import type { Located } from '../src/source/locate';
import type { Manifest } from '../src/source/manifests';
import type { SourceEntry } from '../src/source/service';
import { newConversation } from '../src/store/conversation';
import { ConversationStore } from '../src/store/conversations';
import type { SourceNode } from '../src/views/sourceTree';
import { FakeCluster, mootFor, obj } from './fakeCluster';
import { TabbedPageState } from '../src/dashboard/tabState';
import { recorded, resetFake, type FakePanel } from './vscodeFake';

/** The fake API server plus /version, the operator Deployment, and the suite CRD's OpenAPI. */
class Cluster extends FakeCluster {
  reachable = true;
  async request(method: string, p: string, body?: unknown): Promise<string> {
    if (p === '/version') {
      if (!this.reachable) throw new Error('connect ECONNREFUSED');
      return JSON.stringify({ gitVersion: 'v1.33.2' });
    }
    if (p.startsWith('/apis/apps/v1/deployments')) return JSON.stringify({ items: [{ metadata: { namespace: 'kubemoot' }, spec: { template: { spec: { containers: [{ image: 'op:0.46.0' }] } } } }] });
    if (p === OPENAPI_PATH) return JSON.stringify({ components: { schemas: { s: { 'x-kubernetes-group-version-kind': [{ kind: 'CrewFitnessSuite' }], properties: { spec: { properties: { suspend: {}, cancel: {} } } } } } } });
    return super.request(method, p, body);
  }
}

const NS = 'crew-demo';
let cluster: Cluster;
let store: ConversationStore;
let parts: DashboardParts;
let deployed: boolean;
const entry: SourceEntry = { source: { kind: 'helm', root: '/w/demo', label: 'demo' }, identity: { id: 'local:demo' }, crewName: 'demo', chart: { version: '0.2.2' } };

function crewObject(): Manifest {
  const c = obj('Crew', 'demo', NS, { description: 'Answers lab questions' }, { 'app.kubernetes.io/managed-by': 'Helm', 'helm.sh/chart': 'demo-0.46.0' });
  c.metadata.annotations = { 'meta.helm.sh/release-name': 'demo', 'crewforge.kubemoot.ai/source': 'local:demo' };
  c.status = { ready: true, phase: 'Ready', agentCount: 1 };
  return c;
}

const liveCrew = (): CrewSummary => ({ name: 'demo', namespace: NS, ready: true, phase: 'Ready', labels: { 'app.kubernetes.io/managed-by': 'Helm', 'helm.sh/chart': 'demo-0.46.0' }, annotations: { 'meta.helm.sh/release-name': 'demo' } });

function suite(name: string, status: Record<string, unknown>, spec: Record<string, unknown> = {}): Manifest {
  return { apiVersion: 'kubemoot.ai/v1alpha1', kind: 'CrewFitnessSuite', metadata: { name, namespace: NS, creationTimestamp: '2026-09-30T10:00:00Z' }, spec: { crewRef: 'demo', scripts: [{ testRef: 'a' }], ...spec }, status };
}

beforeEach(async () => {
  resetFake();
  cluster = new Cluster();
  const agent = obj('Agent', 'demo-coordinator', NS, { discussRole: 'coordinator', capabilities: ['reasoning'] }, { 'kubemoot.ai/crew': 'demo' });
  agent.status = { ready: true, phase: 'Running' };
  cluster.add(crewObject(), agent, obj('Crew', 'other', 'elsewhere'));
  deployed = true;
  store = new ConversationStore(fs.mkdtempSync(path.join(os.tmpdir(), 'crewforge-dash-')));
  const convo = newConversation('lab', NS, 'demo');
  convo.messages.push({ role: 'user', content: 'q', timestamp: 'T1' }, { role: 'assistant', content: 'a', timestamp: 'T2', problems: ['Agent k8s failed'] });
  await store.save(convo);
  const located: Located[] = [{ manifest: obj('Crew', 'demo', 'default'), file: '/w/demo/templates/crew.yaml', line: 3 }];
  parts = {
    extensionUri: { fsPath: '/ext' } as never,
    crewforgeVersion: '0.14.0',
    connect: (): Connection => ({ source: '/k', context: 'lab', client: cluster as never, server: 'https://k' }),
    sources: {
      known: [entry],
      loadDeployments: async (e: SourceEntry): Promise<SourceNode[]> => (deployed ? [{ kind: 'deployment', entry: e, deployment: { namespace: NS, crew: { ...liveCrew(), agents: 1 }, channel: 'helm', release: 'demo', linked: true } }] : [{ kind: 'message', text: 'Not deployed in lab', icon: 'circle-slash' }]),
    },
    service: { located: async () => located, kinds: discoverKinds, declarations: async () => ({ sections: [] }) },
    details: async (crew) => loadCrewDetails(cluster, await discoverKinds(cluster), crew.namespace, crew.name),
    store,
    memory: { redeployNamespace: () => undefined },
    exec: async (cmd, args) => (cmd === 'helm' && args.includes('status') ? { code: 0, stdout: '{"version":2,"info":{"first_deployed":"F","last_deployed":"L"}}', stderr: '' } : { code: 1, stdout: '', stderr: '' }),
    activity: new FitnessActivity(),
  };
});

afterEach(() => {
  for (const p of recorded.panels) p.dispose();
  vi.useRealTimers();
});

/** Tells the page it is ready and returns the body it was sent. */
async function body(panel: FakePanel): Promise<string> {
  await panel.webview.receive({ type: 'ready' });
  return (panel.webview.posted.at(-1) as { html: string }).html;
}

const press = (panel: FakePanel, action: string, arg?: string) => panel.webview.receive({ type: 'action', action, arg });

describe('the crew dashboard', () => {
  it('opens from a Crew Sources crew with its vitals, and its buttons run the lifecycle commands', async () => {
    const dashboards = new Dashboards(parts);
    dashboards.openCrew({ kind: 'source', entry });
    const [panel] = recorded.panels;
    const html = await body(panel);
    for (const text of ['demo', 'crew-demo in lab', 'Chart version differs: source 0.2.2, deployed 0.46.0', 'L', 'demo-coordinator', 'Agent k8s failed']) expect(html).toContain(text);
    expect(html).not.toContain('Discussions (Kubemoot)');
    expect(panel.title).toBe('demo');
    for (const action of ['redeploy', 'undeploy', 'ask', 'fitness', 'lint', 'refresh', 'deploy']) await press(panel, action);
    expect(recorded.executed.map((e) => e.id)).toEqual([
      'crewforge.redeploy',
      'crewforge.removeDeployment',
      'crewforge.askCrew',
      'crewforge.runFitness',
      'crewforge.lintCrew',
      'crewforge.deployToNamespace',
    ]);
    expect(recorded.executed[1].args[0]).toMatchObject({ kind: 'deployment', entry });
    await press(panel, 'fitnessDashboard');
    expect(recorded.panels.map((p) => p.title)).toContain('demo fitness');
    dashboards.openCrew({ kind: 'deployment', entry, deployment: { namespace: NS, crew: liveCrew(), channel: 'helm', linked: true } });
    expect(recorded.panels.filter((p) => p.viewType === 'crewforge.page' && p.title === 'demo')).toHaveLength(1);
    dashboards.dispose();
  });

  it('shows the new display name on an open crew page after the source is renamed', async () => {
    const dashboards = new Dashboards(parts);
    dashboards.openCrew({ kind: 'source', entry });
    const [panel] = recorded.panels;
    await body(panel);
    expect(panel.title).toBe('demo');
    parts.sources.known[0] = { ...entry, displayName: 'Renamed Desk' };
    await press(panel, 'refresh');
    expect(await body(panel)).toContain('Renamed Desk');
    expect(panel.title).toBe('Renamed Desk');
    parts.sources.known[0] = entry;
    dashboards.dispose();
  });

  it('opens from a live crew, finding its source, or without one', async () => {
    const dashboards = new Dashboards(parts);
    dashboards.openCrew({ kind: 'crew', crew: liveCrew() });
    await body(recorded.panels[0]);
    parts.sources.known.length = 0;
    const alone = new Dashboards({ ...parts, sources: { ...parts.sources, known: [] } });
    alone.openCrew({ kind: 'crew', crew: { ...liveCrew(), name: 'other', namespace: 'elsewhere' } });
    const panel = recorded.panels[1];
    const html = await body(panel);
    expect(html).toContain('No workspace source renders this crew');
    await press(panel, 'deploy');
    await press(panel, 'undeploy');
    expect(recorded.executed.map((e) => [e.id, (e.args[0] as { kind?: string })?.kind])).toEqual([
      ['crewforge.removeDeployment', 'crew'],
    ]);
    expect(alone.openCrew({ kind: 'message', text: 'x' })).toBeUndefined();
    expect(alone.openCrew()).toBeUndefined();
  });

  it('shows an undeployed source, and says why when the deployments cannot be read', async () => {
    deployed = false;
    const dashboards = new Dashboards(parts);
    dashboards.openCrew({ kind: 'source', entry });
    const panel = recorded.panels[0];
    expect(await body(panel)).toContain('not deployed in lab');
    await press(panel, 'ask');
    await press(panel, 'fitnessDashboard');
    expect(recorded.executed).toEqual([]);
    panel.dispose();
    const failing = new Dashboards({ ...parts, sources: { known: [], loadDeployments: async () => [{ kind: 'message', text: 'Forbidden.', detail: 'crews is forbidden' }] } });
    failing.openCrew({ kind: 'source', entry });
    expect(await body(recorded.panels[1])).toContain('Cannot tell where it is deployed: crews is forbidden');
  });
});

describe('the crew dashboard tabs', () => {
  it('switches between Overview, Source, Live, and Diff, and their links open the file, the diff, and a source folder', async () => {
    const rendered = obj('Crew', 'demo', NS, { description: 'new' });
    const drift = [{ kind: 'Crew', name: 'demo', state: 'changed' as const, paths: ['spec.description'], rendered, live: crewObject() }];
    const loaded = parts.sources.loadDeployments;
    parts.sources.loadDeployments = async (e) => (await loaded(e)).map((n) => (n.kind === 'deployment' ? { ...n, drift } : n));
    new Dashboards(parts).openCrew({ kind: 'source', entry });
    const [panel] = recorded.panels;
    expect(await body(panel)).toContain('aria-selected="true" data-action="tab" data-arg="overview"');
    const shown = () => (panel.webview.posted.filter((m) => (m as { type: string }).type === 'render').at(-1) as { html: string }).html;
    await press(panel, 'tab', 'source');
    expect(shown()).toContain('data-action="openAt" data-arg="0"');
    await press(panel, 'openAt', '0');
    await press(panel, 'openAt', '9');
    expect(recorded.executed.at(-1)).toMatchObject({ id: 'vscode.open', args: [{ fsPath: '/w/demo/templates/crew.yaml' }, { selection: { startLine: 3 } }] });
    await press(panel, 'tab', 'live');
    expect(shown()).toContain('Normalized:');
    await press(panel, 'format', 'yaml:raw');
    expect(shown()).toContain('Raw:');
    await press(panel, 'openEditor');
    expect(recorded.executed.at(-1)).toMatchObject({ id: 'crewforge.openText', args: [{ language: 'yaml' }] });
    await press(panel, 'tab', 'diff');
    expect(shown()).toContain('1 of 1 objects differ');
    await press(panel, 'openDiff', 'Crew/demo');
    await press(panel, 'openDiff', 'Crew/nope');
    expect(recorded.executed.filter((e) => e.id === 'crewforge.showDrift')).toHaveLength(1);
    expect(recorded.executed.at(-1)?.args[0]).toMatchObject({ kind: 'resource', entry, drift: drift[0] });
    await press(panel, 'tab', 'nonsense');
    expect(shown()).toContain('1 of 1 objects differ');
    await press(panel, 'openSourceFolder');
    expect(recorded.executed.at(-1)?.id).toBe('crewforge.addExistingCrew');
  });

  it('reads a live crew without a source by its label on the Live tab', async () => {
    new Dashboards(parts).openCrew({ kind: 'crew', crew: liveCrew() });
    const [panel] = recorded.panels;
    await body(panel);
    await press(panel, 'tab', 'live');
    const html = (panel.webview.posted.at(-1) as { html: string }).html;
    expect(html).toMatch(/<h2[^>]*>Agent \(1\)<\/h2>/);
    expect(html).toContain('demo-coordinator');
  });
});

describe('the Crews Overview', () => {
  it('lists every deployed crew with the connection on top, and opens a crew\'s dashboard', async () => {
    const dashboards = new Dashboards(parts);
    dashboards.openOverview();
    const [panel] = recorded.panels;
    const html = await body(panel);
    expect(html).toContain('Kubernetes v1.33.2');
    expect(html).toContain('data-action="open" data-arg="crew-demo/demo"');
    expect(html).toContain('<td>1/1</td>');
    expect(html).not.toContain('<td>0.46.0</td>');
    expect(html).toMatch(/badge bad"[^>]*>1 problems</);
    expect(html).toMatch(/<h2[^>]*>.*Moot/s);
    await press(panel, 'open', 'crew-demo/demo');
    await press(panel, 'open', 'nowhere/none');
    expect(recorded.panels.map((p) => p.title)).toEqual(['Moots', 'demo']);
    recorded.quickPicks.push(undefined);
    await press(panel, 'connection');
    await press(panel, 'refresh');
    expect(dashboards.status.latest?.kubernetes).toBe('v1.33.2');
  });

  it('says plainly when the cluster cannot be reached or the crews cannot be listed', async () => {
    cluster.reachable = false;
    new Dashboards(parts).openOverview();
    const unreachable = await body(recorded.panels[0]);
    expect(unreachable).toContain('Cannot reach the cluster: connect ECONNREFUSED');
    expect(unreachable).toContain('No Moots are listed until CrewForge can reach the cluster.');
    expect(unreachable).toContain('data-action="selectContext"');
    await press(recorded.panels[0], 'selectContext');
    expect(recorded.executed.map((e) => e.id)).toContain('crewforge.selectContext');
    recorded.panels[0].dispose();
    cluster.reachable = true;
    cluster.failures.set('/apis/kubemoot.ai/v1alpha1/crews', new Error('crews is forbidden'));
    new Dashboards(parts).openOverview();
    expect(await body(recorded.panels[1])).toContain('Cannot list the crews: crews is forbidden');
  });
});

describe('the fitness dashboard', () => {
  it('shows the runs and the selected one, and its controls act on the run', async () => {
    cluster.add(suite('s-new', { phase: 'Running', iterationsTotal: 2, iterationsCompleted: 1 }), { ...suite('s-old', { phase: 'Completed', artifactRef: { bucket: 'b', objectKey: 'k' }, scenarios: [{ name: 'a', iterations: 1, passed: 1, meanDurationMs: 2000 }], judge: { phase: 'Complete', judged: 1, total: 1, mean: 90, completedAt: '2026-09-29T11:00:00Z', scores: [{ scenario: 'a', score: 90, reason: 'matches' }] } }), metadata: { name: 's-old', namespace: NS, creationTimestamp: '2026-09-29T10:00:00Z' } });
    recorded.settings.set('crewforge.dashboardUrl', 'http://dash/');
    const dashboards = new Dashboards(parts);
    const deployment = { namespace: NS, crew: liveCrew(), channel: 'helm' as const, linked: true };
    dashboards.openFitness({ kind: 'fitness', entry, deployment });
    const [panel] = recorded.panels;
    let html = await body(panel);
    expect(html).toMatch(/<h2[^>]*>s-new<\/h2>/);
    expect(html).toContain('1 of 2 iterations');
    expect(parts.activity.isBusy(NS, 'demo')).toBe(true);
    await press(panel, 'pause', 's-new');
    recorded.warningAnswers.push('Stop');
    await press(panel, 'stop', 's-new');
    await press(panel, 'resume', 's-new');
    await press(panel, 'pause', 'missing');
    expect(cluster.calls.filter((c) => c.method === 'PATCH').map((c) => c.body)).toEqual([{ spec: { suspend: true } }, { spec: { cancel: true } }, { spec: { suspend: false } }]);
    await press(panel, 'select', 's-old');
    html = (panel.webview.posted.at(-1) as { html: string }).html;
    expect(html).toMatch(/<h2[^>]*>s-old<\/h2>/);
    expect(html).toContain('Judge: done, 1 scenarios scored, mean 90');
    expect(html).toContain('<td>a</td><td>1</td><td>1</td><td>0</td><td>0</td><td>2 s</td><td>90</td><td>matches</td>');
    await press(panel, 'xlsx', 's-old');
    await press(panel, 'openDashboard', 's-old');
    expect(recorded.opened).toEqual(['http://dash/api/kubemoot/crewfitnesssuites/crew-demo/s-old/artifact', 'http://dash/fitness']);
    expect(cluster.calls.map((c) => c.path).filter((p) => p.includes('/services/'))).toEqual([]);
    await press(panel, 'run');
    expect(recorded.executed.at(-1)).toMatchObject({ id: 'crewforge.runFitness', args: [{ kind: 'deployment', entry }] });
    dashboards.openFitness({ kind: 'run', entry, deployment, run: { kind: 'CrewFitnessSuite', name: 's-new', namespace: NS, crew: 'demo', phase: 'Running', createdAt: '', assertions: [] } });
    expect(recorded.panels).toHaveLength(1);
    await vi.waitFor(() => expect((panel.webview.posted.at(-1) as { html: string }).html).toMatch(/<h2[^>]*>s-new<\/h2>/));
  });

  it('leaves judging by itself when the judge finishes, with no Refresh', async () => {
    vi.useFakeTimers();
    const judging = suite('s-judge', { phase: 'Completed', passed: 1, scenarios: [{ name: 'a', iterations: 1, passed: 1 }], judge: { phase: 'Judging', judged: 0, total: 1, scores: [] } });
    cluster.add(judging);
    const dashboards = new Dashboards(parts);
    dashboards.openFitness({ kind: 'fitness', entry, deployment: { namespace: NS, crew: liveCrew(), channel: 'helm', linked: true } });
    const [panel] = recorded.panels;
    await vi.waitFor(async () => expect(await body(panel)).toContain('Judge: judging'));
    (cluster.objects.find((o) => o.metadata.name === 's-judge') as Manifest & { status: Record<string, unknown> }).status.judge = { phase: 'Complete', judged: 1, total: 1, mean: 72, scores: [{ scenario: 'a', score: 72, reason: 'close' }] };
    await vi.advanceTimersByTimeAsync(3_000);
    await vi.waitFor(() => expect((panel.webview.posted.at(-1) as { html: string }).html).toContain('Judge: done, 1 scenarios scored, mean 72'));
    const settled = panel.webview.posted.length;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(panel.webview.posted).toHaveLength(settled);
  });

  it('saves the results workbook of a finished suite through the reports API, with no dashboard address', async () => {
    cluster.add(suite('s-done', { phase: 'Completed', passed: 1, scenarios: [{ name: 'a', iterations: 1, passed: 1 }] }));
    const asked: string[] = [];
    (cluster as unknown as { requestBinary: unknown }).requestBinary = async (p: string) => (asked.push(p), { status: 200, body: Buffer.from('xlsx-bytes') });
    const dashboards = new Dashboards(parts);
    dashboards.openFitness({ kind: 'fitness', entry, deployment: { namespace: NS, crew: liveCrew(), channel: 'helm', linked: true } });
    const [panel] = recorded.panels;
    expect(await body(panel)).toContain('data-action="report" data-arg="s-done"');
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'crewforge-report-')), 's-done.xlsx');
    recorded.saveDialog = { fsPath: file, toString: () => file } as never;
    await press(panel, 'report', 's-done');
    expect(asked).toEqual([`/apis/reports.kubemoot.ai/v1alpha1/namespaces/${NS}/crewfitnesssuites/s-done/report`]);
    expect(fs.readFileSync(file, 'utf8')).toBe('xlsx-bytes');
    expect(recorded.said.at(-1)).toContain(`Saved the report of s-done to ${file}`);
    expect(recorded.opened).toEqual([]);
    recorded.saveDialog = undefined;
    await press(panel, 'report', 's-done');
    await press(panel, 'report', 'nothing');
    expect(asked).toHaveLength(2);
  });

  it('says why a report could not be written, a single run has no report, and secrets stay out of the errors', async () => {
    cluster.add(suite('s-done', { phase: 'Completed', passed: 1, scenarios: [{ name: 'a', iterations: 1, passed: 1 }] }));
    const dashboards = new Dashboards(parts);
    dashboards.openFitness({ kind: 'fitness', entry, deployment: { namespace: NS, crew: liveCrew(), channel: 'helm', linked: true } });
    const [panel] = recorded.panels;
    await body(panel);
    const bin = cluster as unknown as { requestBinary: unknown };
    bin.requestBinary = async () => ({ status: 200, body: Buffer.from('x') });
    const missing = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'crewforge-report-')), 'no-such-dir', 'r.xlsx');
    recorded.saveDialog = { fsPath: missing, toString: () => missing } as never;
    await press(panel, 'report', 's-done');
    expect(recorded.errors.at(-1)).toContain('Could not save the report of s-done');
    expect(recorded.said.some((s) => s.includes('Saved the report'))).toBe(false);
    bin.requestBinary = async () => {
      throw new Error('refused with Bearer abc.def');
    };
    await press(panel, 'report', 's-done');
    expect(recorded.errors.at(-1)).not.toContain('abc.def');
    cluster.add({ apiVersion: 'kubemoot.ai/v1alpha1', kind: 'CrewFitness', metadata: { name: 'single', namespace: NS, creationTimestamp: '2026-09-30T10:00:00Z' }, spec: { crewRef: 'demo' }, status: { phase: 'Passed' } } as Manifest);
    const errors = recorded.errors.length;
    await press(panel, 'report', 'single');
    expect(recorded.errors).toHaveLength(errors);
  });

  it('says in words why a report cannot be saved: no reports API, no access, any other refusal, or no download support', async () => {
    cluster.add(suite('s-done', { phase: 'Completed', passed: 1, scenarios: [{ name: 'a', iterations: 1, passed: 1 }] }));
    const dashboards = new Dashboards(parts);
    dashboards.openFitness({ kind: 'fitness', entry, deployment: { namespace: NS, crew: liveCrew(), channel: 'helm', linked: true } });
    const [panel] = recorded.panels;
    await body(panel);
    const reply = (status: number) => ((cluster as unknown as { requestBinary: unknown }).requestBinary = async () => ({ status, body: Buffer.from('') }));
    await press(panel, 'report', 's-done');
    expect(recorded.errors.at(-1)).toMatch(/cannot download files/);
    reply(404);
    await press(panel, 'report', 's-done');
    expect(recorded.errors.at(-1)).toMatch(/reports API is not served on this cluster/);
    reply(403);
    await press(panel, 'report', 's-done');
    expect(recorded.errors.at(-1)).toMatch(/needs get on crewfitnesssuites\/report/);
    reply(500);
    await press(panel, 'report', 's-done');
    expect(recorded.errors.at(-1)).toMatch(/answered 500/);
    (cluster as unknown as { requestBinary: unknown }).requestBinary = async () => {
      throw new Error('socket hang up');
    };
    await press(panel, 'report', 's-done');
    expect(recorded.errors.at(-1)).toMatch(/socket hang up/);
  });

  it('opens for a live crew without a source, and says why it cannot run or read', async () => {
    cluster.add(suite('s-cancel', { phase: 'Cancelled' }));
    const dashboards = new Dashboards({ ...parts, sources: { ...parts.sources, known: [] } });
    dashboards.openFitness({ kind: 'crew', crew: liveCrew() });
    const [panel] = recorded.panels;
    const html = await body(panel);
    expect(html).toContain('The crew carries no fitness scenarios and no workspace source renders it');
    expect(html).toContain('Judge: skipped, since the suite was cancelled');
    await press(panel, 'xlsx');
    await press(panel, 'run');
    expect(recorded.executed.at(-1)).toMatchObject({ id: 'crewforge.runFitness', args: [{ kind: 'crew' }] });
    expect(dashboards.openFitness({ kind: 'message', text: 'x' })).toBeUndefined();
    cluster.failures.set('/apis/kubemoot.ai/v1alpha1', new Error('discovery down'));
    const broken = new Dashboards({ ...parts, service: { ...parts.service, kinds: async () => Promise.reject(new Error('discovery down')) } });
    broken.openFitness({ kind: 'crew', crew: { ...liveCrew(), name: 'x' } });
    expect(await body(recorded.panels[1])).toContain('Cannot read the fitness runs: discovery down');
  });

  it('runs a live crew without a source when it carries its scenarios', async () => {
    const crew = liveCrew();
    cluster.add({ apiVersion: 'v1', kind: 'ConfigMap', metadata: { name: `${crew.name}-fitness`, namespace: crew.namespace, labels: { 'kubemoot.ai/crew': crew.name, 'kubemoot.ai/fitness-kind': 'scenarios' } }, data: { 'a.adl': 'DESCRIPTION a' } } as never);
    const dashboards = new Dashboards({ ...parts, sources: { ...parts.sources, known: [] } });
    dashboards.openFitness({ kind: 'crew', crew });
    const html = await body(recorded.panels[0]);
    expect(html).not.toContain('carries no fitness scenarios');
    expect(html).not.toMatch(/data-action="run"[^>]*disabled/);
  });

  it('shows a Connection Info quick pick', async () => {
    recorded.quickPicks.push((items: { label: string }[]) => items[0]);
    await new Dashboards(parts).showConnection();
    expect(recorded.quickPicks).toEqual([]);
  });
});

describe("a leaf object's page", () => {
  const member = (): never => ({ kind: 'member', crew: liveCrew(), view: { label: 'demo-coordinator', status: 'Ready', description: 'coordinator · reasoning', tooltip: 'Agent demo-coordinator\nRole: coordinator', icon: 'x', ref: { kind: 'Agent', name: 'demo-coordinator', namespace: NS } } }) as never;
  const shown = (panel: FakePanel) => (panel.webview.posted.filter((m) => (m as { type: string }).type === 'render').at(-1) as { html: string }).html;

  it('opens a page that says a listed object is missing', async () => {
    const missing = { kind: 'member', crew: liveCrew(), view: { label: 'gone', status: 'Missing', description: 'PromptModule', tooltip: 'PromptModule gone\nWhy it is listed: an agent names it', icon: 'warning', missing: { kind: 'PromptModule', name: 'gone', namespace: 'crew-demo' } } } as never;
    new Dashboards(parts).openObject(missing);
    const [panel] = recorded.panels;
    expect(panel.title).toBe('PromptModule: gone');
    expect(await body(panel)).toContain('PromptModule gone is missing');
    await press(panel, 'openEditor');
    expect(recorded.executed.at(-1)).toMatchObject({ id: 'crewforge.openText', args: [{ path: '/crew-demo/PromptModule/gone.live.yaml' }] });
  });

  it('opens from a member row, shows the dropped facts, and its tabs and actions work', async () => {
    const dashboards = new Dashboards(parts);
    expect(dashboards.openObject()).toBeUndefined();
    expect(dashboards.openObject({ kind: 'crew', crew: liveCrew() } as never)).toBeUndefined();
    dashboards.openObject(member());
    dashboards.openObject(member());
    expect(recorded.panels.filter((p) => p.title === 'Agent: demo-coordinator')).toHaveLength(1);
    const [panel] = recorded.panels;
    expect(await body(panel)).toContain('coordinator · reasoning');
    for (const tab of ['source', 'live', 'runtime', 'diff']) {
      await press(panel, 'tab', tab);
      expect(shown(panel).length).toBeGreaterThan(100);
    }
    await press(panel, 'tab', 'live');
    expect(shown(panel)).toContain('discussRole');
    await press(panel, 'tab', 'runtime');
    expect(shown(panel)).toContain('demo-coordinator');
    await press(panel, 'tab', 'source');
    await press(panel, 'openAt', '0');
    await press(panel, 'editSource');
    await press(panel, 'removeFromSource');
    await press(panel, 'openDiff');
    await press(panel, 'refresh');
  });

  it('opens from a declared row of a source and finds where it is deployed', async () => {
    const declared = { kind: 'declared', entry, item: { label: 'demo-coordinator', tooltip: 't', icon: 'x', status: 'Missing', object: { kind: 'Agent', name: 'demo-coordinator' }, file: '/w/demo/templates/agents.yaml', line: 4 } } as never;
    new Dashboards(parts).openObject(declared);
    const [panel] = recorded.panels;
    expect(await body(panel)).toContain('Missing');
    await press(panel, 'tab', 'live');
    expect(shown(panel)).toContain('demo-coordinator');
  });
});

describe("a Moot's page", () => {
  const withMoot = () => cluster.add(mootFor('moot-demo', NS));

  it('opens from the Moot node or its name, and shows its crews, with the action set as buttons', async () => {
    withMoot();
    const dashboards = new Dashboards(parts);
    expect(dashboards.openMoot()).toBeUndefined();
    dashboards.openMoot({ kind: 'namespace', group: { namespace: NS, moot: { name: 'moot-demo' } } });
    dashboards.openMoot('moot-demo');
    expect(recorded.panels.filter((p) => p.title === 'moot-demo')).toHaveLength(1);
    const panel = recorded.panels[0];
    const html = await body(panel);
    expect(html).toContain('data-action="openCrew" data-arg="crew-demo/demo"');
    expect(html).toContain('data-action="ask"');
    for (const action of ['ask', 'createCrew', 'deploySource', 'edit', 'memory', 'delete']) await press(panel, action);
    expect(recorded.executed.map((e) => e.id)).toEqual(['crewforge.askCrew', 'crewforge.createCrewHere', 'crewforge.deploySourceHere', 'crewforge.editMoot', 'crewforge.openCrewMemory', 'crewforge.deleteMoot']);
    expect(recorded.executed[0].args[0]).toMatchObject({ kind: 'namespace', group: { namespace: NS, crews: [{ name: 'demo' }] } });
    await press(panel, 'openCrew', 'crew-demo/demo');
    await press(panel, 'openCrew', 'nowhere/none');
    expect(recorded.panels.map((p) => p.title)).toEqual(['moot-demo', 'demo']);
    expect(html).toContain('data-action="learnNames"');
    await press(panel, 'logs', '{"namespace":"n","pod":"p","container":"c"}');
    await press(panel, 'logs');
    expect(recorded.executed.filter((e) => e.id === 'crewforge.openPodLogs')).toHaveLength(1);
    await press(panel, 'learnNames');
    expect(recorded.opened).toContain('https://kubernetes.io/docs/concepts/overview/working-with-objects/names/#names');
  });

  it('reads a Moot being deleted every few seconds, not at the pace of a settled one', async () => {
    const delays: number[] = [];
    const real = globalThis.setTimeout;
    const spy = vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void, ms?: number, ...rest: unknown[]) => {
      if (typeof ms === 'number') delays.push(ms);
      return real(fn, ms, ...rest);
    }) as never);
    try {
      const moot = mootFor('moot-demo', NS) as unknown as { metadata: Record<string, unknown>; status: Record<string, unknown> };
      moot.status.conditions = [{ type: 'Ready', status: 'True' }];
      cluster.add(moot as never);
      new Dashboards(parts).openMoot('moot-demo');
      await body(recorded.panels[0]);
      expect(delays).toContain(10_000);
      delays.length = 0;
      moot.metadata.deletionTimestamp = '2026-12-05T10:00:00Z';
      await press(recorded.panels[0], 'refresh');
      expect(delays).toContain(3_000);
      expect(delays).not.toContain(10_000);
    } finally {
      spy.mockRestore();
      for (const p of recorded.panels) p.dispose();
    }
  });

  it('switches to the Live tab in each format and to Runtime, and ignores a tab or format it does not have', async () => {
    withMoot();
    new Dashboards(parts).openMoot('moot-demo');
    const [panel] = recorded.panels;
    await body(panel);
    const shown = () => (panel.webview.posted.filter((m) => (m as { type: string }).type === 'render').at(-1) as { html: string }).html;
    await press(panel, 'tab', 'live');
    expect(shown()).toContain('apiVersion');
    await press(panel, 'format', 'json');
    expect(shown()).toContain('&quot;kind&quot;');
    await press(panel, 'format', 'nope');
    expect(shown()).toContain('&quot;kind&quot;');
    await press(panel, 'format', 'json:raw');
    await press(panel, 'format', 'json:raw:x');
    await press(panel, 'format', 'json:cooked');
    await press(panel, 'openEditor');
    expect(recorded.executed.at(-1)).toMatchObject({ id: 'crewforge.openText', args: [{ path: '/moots/moot-demo.live.json', language: 'json' }] });
    await press(panel, 'tab', 'runtime');
    expect(shown()).toMatch(/Cannot read what moot-demo runs/);
    await press(panel, 'tab', 'diff');
    expect(shown()).toMatch(/Cannot read what moot-demo runs/);
    await press(panel, 'refresh');
  });

  it('says who CrewForge acts as on the Moot page, and runs Sign In and Sign Out from it', async () => {
    withMoot();
    new Dashboards(parts).openMoot('moot-demo');
    const [panel] = recorded.panels;
    expect(await body(panel)).toContain('Acting as your kubeconfig user');
    await press(panel, 'signIn');
    await press(panel, 'signOut');
    expect(recorded.executed.map((e) => e.id).slice(-2)).toEqual(['crewforge.signIn', 'crewforge.signOut']);
  });

  it('copies the door address from the Moot page, and says the Moot was deleted once it is gone', async () => {
    cluster.add({ apiVersion: 'kubemoot.ai/v1alpha1', kind: 'Moot', metadata: { name: 'moot-demo' }, spec: {}, status: { namespace: NS, doorAddress: 'http://door.test' } } as never);
    new Dashboards(parts).openMoot('moot-demo');
    const [panel] = recorded.panels;
    expect(await body(panel)).toContain('data-action="copyDoor"');
    await press(panel, 'copyDoor');
    expect(recorded.said.at(-1)).toBe('Copied the door address.');
    await cluster.request('DELETE', '/apis/kubemoot.ai/v1alpha1/moots/moot-demo');
    const gone = await body(panel);
    expect(gone).toContain('Deleted');
    expect(gone).toContain('was deleted from');
  });

  it('still shows the Moot when the sign-in cannot be read, with no identity line', async () => {
    withMoot();
    parts.connect = (): Connection => ({ source: '/k', context: 'lab', client: cluster as never, identity: { viewOf: () => Promise.reject(new Error('keychain locked')) } as never });
    new Dashboards(parts).openMoot('moot-demo');
    const html = await body(recorded.panels[0]);
    expect(html).toContain('moot-demo');
    expect(html).not.toContain('Acting as');
    expect(html).not.toContain('keychain');
  });

  it('shows a Moot the operator has not made, and says when the cluster cannot be read', async () => {
    new Dashboards(parts).openMoot('nobody');
    const html = await body(recorded.panels[0]);
    expect(html).toContain('Starting');
    expect(html).toContain('This Moot has no crews yet.');
    cluster.failures.set('/apis/reports.kubemoot.ai/v1alpha1/moots', new Error('moots refused'));
    cluster.failures.set('/apis/kubemoot.ai/v1alpha1/moots/broken', new Error('moots refused'));
    new Dashboards(parts).openMoot('broken');
    expect(await body(recorded.panels[1])).toMatch(/Cannot read the Moot broken|Starting/);
  });

  it('opens the memory of a Moot as one page of its own, read through its first crew, and nothing for a Moot with no crew', async () => {
    const dashboards = new Dashboards(parts);
    const crew = liveCrew();
    const group = (crews: CrewSummary[], moot?: { name: string }) => ({ kind: 'namespace' as const, group: { namespace: NS, crews, moot } as never });
    const first = await dashboards.openMootMemory(group([crew, { ...crew, name: 'second' }], { name: 'lab' }));
    expect(first).toBeDefined();
    expect(await dashboards.openMootMemory(group([crew]))).toBe(first);
    expect(recorded.panels.map((p) => p.title).filter((t) => t.includes('emory'))).toHaveLength(1);
    expect(await dashboards.openMootMemory(group([], { name: 'lab' }))).toBeUndefined();
    expect(recorded.info.at(-1)).toBe('The Moot lab has no crews yet. Its memory is read through a crew: create or deploy one first.');
    expect(dashboards.openMemory({ kind: 'namespace', group: { namespace: NS, crews: [crew] } as never })).toBeUndefined();
  });

  it('runs a memory button from a right-click on a crew or a Moot, and nothing for a row that has no memory', async () => {
    const dashboards = new Dashboards(parts);
    const crew = liveCrew();
    const actions: string[] = [];
    const spy = (panel: { model: { actions: Record<string, () => Promise<unknown>> } } | undefined, name: string) => {
      if (panel) panel.model.actions[name] = async () => void actions.push(name);
    };
    spy(dashboards.openMemory({ kind: 'crew', crew }) as never, 'exportZip');
    await dashboards.memoryAction({ kind: 'crew', crew }, 'exportZip');
    spy((await dashboards.openMootMemory({ kind: 'namespace', group: { namespace: NS, crews: [crew] } as never })) as never, 'importZip');
    await dashboards.memoryAction({ kind: 'namespace', group: { namespace: NS, crews: [crew] } as never }, 'importZip');
    await dashboards.memoryAction({ kind: 'message', text: 'x' } as never, 'exportZip');
    expect(actions).toEqual(['exportZip', 'importZip']);
  });

  it('lists each Moot on the Moots page and opens its page, and switches the page tab', async () => {
    withMoot();
    new Dashboards(parts).openOverview();
    const [panel] = recorded.panels;
    const html = await body(panel);
    expect(html).toContain('data-action="openMoot"');
    await press(panel, 'openMoot', 'moot-demo');
    await press(panel, 'tab', 'live');
    await press(panel, 'tab', 'bogus');
    expect(recorded.panels.map((p) => p.title)).toContain('moot-demo');
  });
});

describe('the crew page buttons of the one action set', () => {
  it('runs every action of the set from its button, and takes the Live format from the page', async () => {
    new Dashboards(parts).openCrew({ kind: 'source', entry });
    const [panel] = recorded.panels;
    await body(panel);
    for (const action of ['revision', 'follow', 'memory', 'rename', 'removeFromList', 'deleteFiles', 'selectContext', 'refresh']) await press(panel, action);
    expect(recorded.executed.map((e) => e.id)).toEqual([
      'crewforge.deployRevision',
      'crewforge.followRollout',
      'crewforge.renameCrew',
      'crewforge.removeFromList',
      'crewforge.deleteSource',
      'crewforge.selectContext',
    ]);
    expect(recorded.panels.map((p) => p.title)).toContain('demo memory');
    const shown = () => (panel.webview.posted.filter((m) => (m as { type: string }).type === 'render').at(-1) as { html: string }).html;
    await press(panel, 'tab', 'live');
    await press(panel, 'format', 'kyaml');
    expect(shown()).toContain('<option value="kyaml" selected>');
    await press(panel, 'format', 'toml');
    await press(panel, 'tab', 'runtime');
    expect(shown()).toMatch(/Read-only|Cannot read what/);
  });
});

describe("a Moot's events", () => {
  it('reads only the namespace of the Moot, says when the account may not read them, and says a failure', async () => {
    expect(await mootEvents(cluster as never, 'moot-demo')).toEqual({ events: [] });
    expect(cluster.calls.filter((c) => c.path.includes('/events'))).toEqual([]);
    await mootEvents(cluster as never, 'moot-demo', NS).catch(() => undefined);
    const paths = cluster.calls.filter((c) => c.path.includes('events')).map((c) => c.path);
    expect(paths).toHaveLength(2);
    expect(paths.every((x) => x.includes(`/api/v1/namespaces/${NS}/events?`))).toBe(true);
    expect(paths[1]).toContain('type%3DWarning');
    const forbidden = { request: async () => { throw new KubeError('forbidden', 403); } };
    expect(await mootEvents(forbidden as never, 'm', NS)).toEqual({ events: [], eventsNote: 'No permission to read events.' });
    const broken = { request: async () => { throw new Error('socket closed'); } };
    expect(await mootEvents(broken as never, 'm', NS)).toEqual({ events: [], eventsNote: 'Cannot read events: socket closed' });
  });
});

describe("a Moot's events show why its pods fail", () => {
  it('reads the Moot events and the pod warnings of its space, and keeps the events when the warnings cannot be read', async () => {
    const pod = JSON.stringify({ items: [{ type: 'Warning', reason: 'Failed', message: 'ImagePullBackOff', lastTimestamp: '2026-12-05T10:00:00Z', involvedObject: { kind: 'Pod', name: 'agent-1' } }] });
    const own = JSON.stringify({ items: [{ type: 'Normal', reason: 'Created', message: 'made', lastTimestamp: '2026-12-05T09:00:00Z' }] });
    const both = { request: async (_m: string, p: string) => (p.includes('type%3DWarning') ? pod : own) };
    expect((await mootEvents(both as never, 'm', NS)).events.map((e) => e.message)).toEqual(['Pod agent-1: ImagePullBackOff', 'made']);
    const noWarnings = { request: async (_m: string, p: string) => { if (p.includes('type%3DWarning')) throw new Error('forbidden'); return own; } };
    expect((await mootEvents(noWarnings as never, 'm', NS)).events.map((e) => e.message)).toEqual(['made']);
  });

  it('merges the pod warnings of the Moot space with its own events, naming the pod, and quotes a failing condition when nothing was recorded', async () => {
    const { mergeEvents, parseEvents, renderEvents } = await import('../src/dashboard/describe');
    const pod = JSON.stringify({ items: [{ type: 'Warning', reason: 'Failed', message: 'ImagePullBackOff: pull access denied', lastTimestamp: '2026-12-05T10:00:00Z', involvedObject: { kind: 'Pod', name: 'agent-1' } }] });
    const own = JSON.stringify({ items: [{ type: 'Normal', reason: 'Created', message: 'made', lastTimestamp: '2026-12-05T09:00:00Z' }] });
    const merged = mergeEvents(parseEvents(own), parseEvents(pod, true));
    expect(merged.map((e) => e.message)).toEqual(['Pod agent-1: ImagePullBackOff: pull access denied', 'made']);
    expect(renderEvents([], [{ type: 'Ready', status: 'False', message: 'agent-1 ImagePullBackOff' }] as never)).toContain('The Ready condition says: agent-1 ImagePullBackOff');
    expect(renderEvents([], [{ type: 'Ready', status: 'True' }] as never)).toContain('No recent events.');
  });
});

describe('the tabbed page state', () => {
  it('opens its live objects in a document under a default path, in the format and rawness chosen', async () => {
    const state = new TabbedPageState();
    state.liveObjects = [{ apiVersion: 'v1', kind: 'A', metadata: { name: 'a' } } as never];
    await state.actions.format('json:raw');
    await state.actions.openEditor();
    expect(recorded.executed.at(-1)).toMatchObject({ id: 'crewforge.openText', args: [{ path: '/live.live.json', language: 'json' }] });
    state.select('nope');
    expect(state.tab).toBe('overview');
  });
});

describe('the buttons added with the one action list per object', () => {
  it('Moot page: Rename and Copy Name act on the Moot, and Refresh reads again', async () => {
    cluster.add(mootFor('moot-demo', NS));
    new Dashboards(parts).openMoot('moot-demo');
    const [panel] = recorded.panels;
    await body(panel);
    await press(panel, 'renameMoot');
    await press(panel, 'copyName');
    await press(panel, 'refresh');
    expect(recorded.executed.map((e) => e.id)).toEqual(['crewforge.renameMoot']);
    expect(recorded.clipboard).toEqual(['moot-demo']);
    expect(recorded.said.at(-1)).toBe('Copied moot-demo.');
  });

  it('crew page: Copy Crew Name and Copy Crew Source Name copy the names', async () => {
    new Dashboards(parts).openCrew({ kind: 'source', entry });
    const [panel] = recorded.panels;
    await body(panel);
    await press(panel, 'copyCrewName');
    await press(panel, 'copySourceName');
    expect(recorded.clipboard).toEqual(['demo', 'demo']);
  });

  it("object page: Copy Name copies the object's name", async () => {
    const member = { kind: 'member', crew: liveCrew(), view: { label: 'demo-coordinator', status: 'Ready', description: 'coordinator', tooltip: 'Agent demo-coordinator', icon: 'x', ref: { kind: 'Agent', name: 'demo-coordinator', namespace: NS } } } as never;
    new Dashboards(parts).openObject(member);
    const [panel] = recorded.panels;
    await body(panel);
    await press(panel, 'copyName');
    expect(recorded.clipboard).toEqual(['demo-coordinator']);
  });

  it("fitness page: Run Scenarios... opens the batch picker on the crew's Fitness group", async () => {
    new Dashboards(parts).openFitness({ kind: 'fitness', entry, deployment: { namespace: NS, crew: liveCrew(), channel: 'helm', linked: true } });
    const [panel] = recorded.panels;
    const html = await body(panel);
    expect(html).toContain('Run All Scenarios');
    await press(panel, 'runScenarios');
    expect(recorded.executed.at(-1)).toMatchObject({ id: 'crewforge.runScenarioBatch', args: [{ kind: 'section', section: 'fitness', crew: { name: 'demo' } }] });
  });

  it('a memory row runs its menu through the node it stands for', async () => {
    const dashboards = new Dashboards(parts);
    const crew = liveCrew();
    const ran: string[] = [];
    const panel = dashboards.openMemory({ kind: 'crew', crew });
    for (const name of ['addFact', 'clearAll', 'refresh']) (panel as never as { model: { actions: Record<string, () => Promise<void>> } }).model.actions[name] = async () => void ran.push(name);
    const row = { kind: 'message', text: 'Memory', context: 'memory-crew', target: { kind: 'crew', crew } } as never;
    for (const action of ['addFact', 'clearAll', 'refresh'] as const) await dashboards.memoryAction(row, action);
    expect(ran).toEqual(['addFact', 'clearAll', 'refresh']);
  });
});
