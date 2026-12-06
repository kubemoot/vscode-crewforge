import { beforeEach, describe, expect, it } from 'vitest';
import { judgeText, renderFitnessPage, type FitnessView } from '../src/dashboard/fitnessPage';
import { controlsIn, ControlsReader, FitnessActivity, RunControls, runControls, shownPhase } from '../src/fitness/controls';
import { isRunning, listIterations, listRuns, scenarioResults, toRun, type FitnessRun } from '../src/fitness/fitness';
import { KubeError } from '../src/k8s/request';
import { OPENAPI_PATH } from '../src/schema/kubemootSchema';
import { discoverKinds } from '../src/source/live';
import type { Manifest } from '../src/source/manifests';
import { FakeCluster } from './fakeCluster';
import { recorded, resetFake } from './vscodeFake';

beforeEach(resetFake);

const suite = (over: Partial<FitnessRun> = {}): FitnessRun => ({ kind: 'CrewFitnessSuite', name: 's1', namespace: 'ns', crew: 'demo', phase: 'Running', createdAt: '2026-09-30T10:00:00Z', assertions: [], scripts: ['a', 'b'], ...over });
const single = (over: Partial<FitnessRun> = {}): FitnessRun => ({ kind: 'CrewFitness', name: 'f1', namespace: 'ns', crew: 'demo', phase: 'Running', createdAt: '2026-09-30T10:00:00Z', assertions: [], ...over });

function fitnessObject(kind: string, name: string, spec: Record<string, unknown>, status: Record<string, unknown> = {}, labels: Record<string, string> = {}, annotations: Record<string, string> = {}): Manifest {
  return { apiVersion: 'kubemoot.ai/v1alpha1', kind, metadata: { name, namespace: 'ns', labels, annotations, creationTimestamp: '2026-09-30T10:00:00Z' }, spec, status };
}

describe('the fitness run model', () => {
  it('reads a suite\'s progress, times, artifact, controls, and scripts', () => {
    const run = toRun(
      'CrewFitnessSuite',
      fitnessObject(
        'CrewFitnessSuite',
        's1',
        { crewRef: 'demo', suspend: true, scripts: [{ testRef: 'a' }, {}, { testRef: 'b' }] },
        { phase: 'Paused', iterationsTotal: 4, iterationsCompleted: 2, startedAt: 'T0', runId: 'r1', artifactRef: { bucket: 'b', objectKey: 'k' }, conditions: [{ type: 'Ready', status: 'False' }] },
        {},
        { 'crewforge.kubemoot.ai/single-scenario': 'true' },
      ) as never,
    );
    expect(run).toMatchObject({ iterationsTotal: 4, iterationsCompleted: 2, startedAt: 'T0', runId: 'r1', artifact: { bucket: 'b', objectKey: 'k' }, suspend: true, cancel: false, scripts: ['a', 'b'], single: true });
    expect(isRunning(run)).toBe(true);
    expect(isRunning(suite({ phase: 'Cancelled' }))).toBe(false);
  });

  it('keeps suite iterations out of the crew\'s runs, and lists them for their suite', async () => {
    const cluster = new FakeCluster().add(
      fitnessObject('CrewFitnessSuite', 's1', { crewRef: 'demo' }),
      fitnessObject('CrewFitness', 's1-a-0', { crewRef: 'demo', testRef: 'a' }, { phase: 'Passed', durationMs: 2000 }, { 'kubemoot.ai/fitness-suite': 's1' }),
      fitnessObject('CrewFitness', 'other-it', { crewRef: 'demo', testRef: 'a' }, {}, { 'kubemoot.ai/fitness-suite': 's2' }),
    );
    const kinds = await discoverKinds(cluster);
    expect((await listRuns(cluster, kinds, 'ns', 'demo')).map((r) => r.name)).toEqual(['s1']);
    expect((await listIterations(cluster, kinds, 'ns', 's1')).map((r) => [r.name, r.testRef, r.iterationOf])).toEqual([['s1-a-0', 'a', 's1']]);
    expect(await listIterations(cluster, new Map(), 'ns', 's1')).toEqual([]);
  });

  it('groups iterations by scenario, in script order, with outcomes and mean durations', () => {
    const results = scenarioResults(['b', 'a'], [
      { scenario: 'a', status: 'Passed', durationMs: 1000 },
      { scenario: 'a', status: 'Failed', durationMs: 3000 },
      { scenario: 'a', status: 'Running' },
      { scenario: 'z', status: 'Timeout' },
      { scenario: 'y', status: 'Error', durationMs: 0 },
    ]);
    expect(results).toEqual([
      { scenario: 'b', done: 0, passed: 0, failed: 0, errored: 0, running: 0 },
      { scenario: 'a', done: 2, passed: 1, failed: 1, errored: 0, running: 1, meanMs: 2000 },
      { scenario: 'y', done: 1, passed: 0, failed: 0, errored: 1, running: 0 },
      { scenario: 'z', done: 1, passed: 0, failed: 0, errored: 1, running: 0 },
    ]);
  });
});

describe('suite controls', () => {
  const openapi = (spec: Record<string, object>): Parameters<typeof controlsIn>[0] => ({
    components: {
      schemas: {
        other: { 'x-kubernetes-group-version-kind': [{ kind: 'Crew' }] },
        suite: { 'x-kubernetes-group-version-kind': [{ kind: 'CrewFitnessSuite' }], properties: { spec: { properties: spec } } },
      },
    },
  });

  it('reads suspend and cancel from the CRD schema, once per client', async () => {
    expect(controlsIn(openapi({ suspend: {}, cancel: {} }))).toEqual({ suspend: true, cancel: true });
    expect(controlsIn(openapi({ iterations: {} }))).toEqual({ suspend: false, cancel: false });
    expect(controlsIn({})).toEqual({ suspend: false, cancel: false });
    const cluster = new FakeCluster();
    let reads = 0;
    const client = { request: async (_m: string, p: string) => (reads++, p === OPENAPI_PATH ? JSON.stringify(openapi({ cancel: {} })) : '{}'), stream: cluster.stream };
    const reader = new ControlsReader();
    expect(await reader.read(client)).toEqual({ suspend: false, cancel: true });
    await reader.read(client);
    expect(reads).toBe(1);
    let tries = 0;
    const flaky = { request: async () => (tries++, Promise.reject(new Error('down'))), stream: cluster.stream };
    const again = new ControlsReader();
    expect(await again.read(flaky)).toEqual({ suspend: false, cancel: false });
    await again.read(flaky);
    expect(tries).toBe(2);
  });

  it('shows Pausing and Stopping until the operator settles, and offers only the controls that apply', () => {
    expect(shownPhase(suite({ suspend: true }))).toBe('Pausing');
    expect(shownPhase(suite({ suspend: true, phase: 'Paused' }))).toBe('Paused');
    expect(shownPhase(suite({ cancel: true }))).toBe('Stopping');
    expect(shownPhase(single({ phase: '' }))).toBe('Pending');
    const both = { suspend: true, cancel: true };
    expect(runControls(suite(), both)).toEqual({ pause: true, resume: false, stop: true });
    expect(runControls(suite({ suspend: true, phase: 'Paused' }), both)).toEqual({ pause: false, resume: true, stop: true });
    expect(runControls(suite({ cancel: true }), both)).toEqual({ pause: true, resume: false, stop: false });
    expect(runControls(suite(), { suspend: false, cancel: false })).toEqual({ pause: false, resume: false, stop: false });
    expect(runControls(suite({ phase: 'Completed' }), both)).toEqual({ pause: false, resume: false, stop: false });
    expect(runControls(single({ single: true }), both)).toEqual({ pause: false, resume: false, stop: true });
    expect(runControls(single(), both)).toEqual({ pause: false, resume: false, stop: false });
  });

  it('pauses, resumes, and stops through the run\'s own object', async () => {
    const cluster = new FakeCluster().add(fitnessObject('CrewFitness', 'f1', { crewRef: 'demo' }));
    const controls = new RunControls(() => cluster, discoverKinds);
    await controls.pause(suite());
    await controls.resume(suite());
    recorded.warningAnswers.push('Stop', undefined, 'Stop', 'Stop', 'Stop');
    await controls.stop(suite());
    await controls.stop(suite());
    await controls.stop(single());
    await controls.stop(single());
    expect(cluster.calls.filter((c) => c.method !== 'GET').map((c) => [c.method, c.path, c.body])).toEqual([
      ['PATCH', '/apis/kubemoot.ai/v1alpha1/namespaces/ns/crewfitnesssuites/s1', { spec: { suspend: true } }],
      ['PATCH', '/apis/kubemoot.ai/v1alpha1/namespaces/ns/crewfitnesssuites/s1', { spec: { suspend: false } }],
      ['PATCH', '/apis/kubemoot.ai/v1alpha1/namespaces/ns/crewfitnesssuites/s1', { spec: { cancel: true } }],
      ['DELETE', '/apis/kubemoot.ai/v1alpha1/namespaces/ns/crewfitnesses/f1', undefined],
      ['DELETE', '/apis/kubemoot.ai/v1alpha1/namespaces/ns/crewfitnesses/f1', undefined],
    ]);
    expect(recorded.warnings).toEqual(['Stop s1?', 'Stop s1?', 'Stop f1?', 'Stop f1?']);
    cluster.failures.set('/apis/kubemoot.ai/v1alpha1/namespaces/ns/crewfitnesses/f1', new KubeError('forbidden', 403));
    await expect(controls.stop(single())).rejects.toThrow('forbidden');
    await expect(new RunControls(() => cluster, async () => new Map()).pause(suite())).rejects.toThrow('does not serve CrewFitnessSuite');
  });
});

describe('FitnessActivity', () => {
  it('tracks which crews have a run going, and tells the views when that changes', () => {
    const activity = new FitnessActivity();
    let changes = 0;
    activity.onDidChange(() => changes++);
    activity.record('ns', 'demo', [suite({ phase: 'Completed' })]);
    expect(changes).toBe(0);
    activity.started('ns', 'demo', 'run-1');
    expect(activity.isBusy('ns', 'demo')).toBe(true);
    activity.record('ns', 'demo', [suite({ name: 'run-1', phase: 'Pending' })]);
    expect(changes).toBe(1);
    activity.started('ns', 'demo', 'run-2');
    expect(changes).toBe(2);
    activity.record('ns', 'demo', []);
    expect(activity.isBusy('ns', 'demo')).toBe(false);
    expect(changes).toBe(3);
  });
});

describe('renderFitnessPage', () => {
  const view = (over: Partial<FitnessView> = {}): FitnessView => ({ crew: 'demo', title: 'demo', namespace: 'ns', runs: [], iterations: [], controls: { suspend: true, cancel: true }, ...over });

  it('lists runs and shows the selected suite with its progress, controls, scenarios, and judge', () => {
    const running = suite({ iterationsTotal: 4, iterationsCompleted: 1, startedAt: '2026-09-30T10:00:00Z' });
    const html = renderFitnessPage(
      view({
        runs: [running, single({ phase: 'Passed', createdAt: 'T' })],
        selected: running,
        iterations: [toRun('CrewFitness', fitnessObject('CrewFitness', 'it', { testRef: 'a' }, { phase: 'Passed', durationMs: 42000 }) as never)],
      }),
    );
    expect(html).toMatch(/<h1[^>]*>Fitness: demo<\/h1>/);
    expect(html).toContain('data-action="select" data-arg="s1"');
    expect(html).toContain('1 of 4 iterations');
    expect(html).toMatch(/<progress max="4" value="1"[^>]*><\/progress>/);
    expect(html).toMatch(/data-action="run"[^>]*aria-describedby="why-run" disabled>[^<]*<\/button><span class="reason" id="why-run">A fitness run for this crew is in progress\.<\/span>/);
    expect(html).toContain('data-action="pause" data-arg="s1"');
    expect(html).toContain('data-action="stop" data-arg="s1"');
    expect(html).not.toContain('data-action="resume"');
    expect(html).toContain('<td>a</td><td>1</td><td>1</td><td>0</td><td>0</td><td>42 s</td>');
    expect(html).toContain('From the iterations in the cluster.');
    expect(html).toContain('Judge: waits for the suite to finish');
  });

  it('shows a finished suite from its status, with the judge scores, the XLSX, and the dashboard link when the URL is set', () => {
    const judge = { phase: 'Complete', judged: 2, total: 2, mean: 43, zeros: 1, completedAt: '2026-09-30T10:09:00Z', scores: [{ scenario: 'a', score: 85, reason: 'names <both> nodes' }, { scenario: 'gone', score: 0 }] };
    const scenarios = [{ name: 'a', iterations: 1, passed: 1, failed: 0, errored: 0, meanDurationMs: 1000 }, { name: 'b', iterations: 1, passed: 1, failed: 0, errored: 0 }];
    const done = suite({ phase: 'Completed', passed: 2, failed: 0, errored: 0, artifact: { bucket: 'b', objectKey: 'ns/s1/r.xlsx' }, completedAt: '2026-09-30T10:05:00Z', startedAt: '2026-09-30T10:00:00Z', judge, scenarios });
    const html = renderFitnessPage(view({ runs: [done], selected: done, xlsxUrl: 'http://dash/x', dashboardRunUrl: 'http://dash/fitness' }));
    expect(html).toContain('<td>a</td><td>1</td><td>1</td><td>0</td><td>0</td><td>1 s</td><td>85</td><td>names &lt;both&gt; nodes</td>');
    expect(html).toContain('<td>b</td><td>1</td><td>1</td><td>0</td><td>0</td><td></td><td></td><td></td>');
    expect(html).toContain('<td>gone</td><td>0</td><td>0</td><td>0</td><td>0</td><td></td><td>0</td><td></td>');
    expect(html).toContain('but not the answers. Download the report to read each answer, or open the run in the Kubemoot dashboard.');
    expect(html).toMatch(/data-action="report" data-arg="s1" title="Save the run/);
    expect(html).toContain('Judge: done, 2 scenarios scored, mean 43');
    expect(html).toMatch(/data-action="xlsx" data-arg="s1" title="Download/);
    expect(html).toMatch(/data-action="openDashboard" data-arg="s1" title="Open the Kubemoot dashboard/);
    expect(html).toContain('2 gates passed, 0 failed, 0 errored · judge score 43');
    const noUrl = renderFitnessPage(view({ runs: [done], selected: done }));
    expect(noUrl).not.toContain('data-action="xlsx"');
    expect(noUrl).not.toContain('data-action="openDashboard"');
    expect(noUrl).toContain('Download the report to read each answer.');
    expect(noUrl).not.toContain('Kubemoot dashboard');
    expect(noUrl).toContain('data-action="report"');
    expect(noUrl).not.toContain('crewforge.dashboardUrl');
    const older = suite({ phase: 'Completed' });
    expect(renderFitnessPage(view({ runs: [older], selected: older }))).toContain('records no per-scenario results.');
    const started = suite({ phase: 'Running' });
    expect(renderFitnessPage(view({ runs: [started], selected: started }))).toContain('The suite has not finished an iteration yet.');
  });

  it('shows a single run\'s assertions, the Resume and Stop it may have, and errors as text', () => {
    const paused = suite({ phase: 'Paused', suspend: true });
    expect(renderFitnessPage(view({ runs: [paused], selected: paused }))).toContain('data-action="resume"');
    const f = single({ phase: 'Failed', single: true, durationMs: 3000, error: '<judge down>', assertions: [{ raw: 'a', passed: true, message: 'ok' }, { raw: 'b', passed: false, message: 'no' }] });
    const html = renderFitnessPage(view({ runs: [f], selected: f, error: 'partial <read>', cannotRun: 'No source.' }));
    expect(html).toContain('&lt;judge down&gt;');
    expect(html).toContain('partial &lt;read&gt;');
    expect(html).toMatch(/badge bad"[^>]*>fail/);
    expect(html).toContain('3 s');
    expect(html).toMatch(/data-action="run"[^>]*aria-describedby="why-run" disabled>[^<]*<\/button><span class="reason" id="why-run">No source\.<\/span>/);
    const going = single({ single: true });
    const goingHtml = renderFitnessPage(view({ runs: [going], selected: going }));
    expect(goingHtml).toContain('Running...');
    expect(goingHtml).toContain('data-action="stop"');
    expect(renderFitnessPage(view())).toContain('No fitness runs yet.');
    expect(renderFitnessPage(view({ runs: [single({ phase: 'Passed' })], selected: single({ phase: 'Passed' }) }))).toContain('No assertions reported.');
  });

  it('says where the judge stands, from the suite status', () => {
    const judged = (judge: Partial<NonNullable<FitnessRun['judge']>>) => suite({ phase: 'Completed', judge: { phase: 'Judging', judged: 0, total: 0, zeros: 0, scores: [], ...judge } });
    expect(judgeText(suite({ phase: 'Cancelled' }))).toBe('skipped, since the suite was cancelled');
    expect(judgeText(judged({ phase: 'Skipped' }))).toBe('skipped, since the suite was cancelled');
    expect(judgeText(suite({ phase: 'Running' }))).toBe('waits for the suite to finish');
    expect(judgeText(judged({ phase: 'Pending' }))).toBe('not judged: the suite finished without the judge starting');
    expect(judgeText(suite({ phase: 'Completed' }))).toBe("not recorded in the suite's status");
    expect(judgeText(judged({ judged: 1, total: 3, mean: 70 }))).toBe('judging, 1 of 3 scenarios scored, mean 70');
    expect(judgeText(judged({ judged: 1 }))).toBe('judging, 1 of 2 scenarios scored');
    expect(judgeText({ ...judged({}), scripts: undefined })).toBe('judging, 0 of 0 scenarios scored');
    expect(judgeText(judged({ phase: 'Complete', judged: 2, mean: 0 }))).toBe('done, 2 scenarios scored, mean 0');
  });
});

describe('gates and judge score on the fitness page', () => {
  const view = (run: FitnessRun): FitnessView => ({ crew: 'demo', title: 'demo', namespace: 'ns', runs: [run], selected: run, iterations: [], controls: { suspend: true, cancel: true } });
  const failing = suite({ phase: 'Completed', passed: 1, failed: 1, errored: 0, scenarios: [{ name: 'a', iterations: 2, passed: 1, failed: 1, errored: 0, failureReason: 'FORBID "unable to" <x>' }], judge: { phase: 'Complete', judged: 1, total: 1, mean: 92, zeros: 0, scores: [{ scenario: 'a', score: 92 }] } });

  it('labels the gate and judge columns, with a legend that opens on click', () => {
    const html = renderFitnessPage(view(failing));
    for (const label of ['Gates passed', 'Gates failed', 'Judge score', 'Judge reason', 'Failure reason']) expect(html).toContain(`>${label}</th>`);
    expect(html).toContain('<details class="legend"><summary title="About gates and judge score" aria-label="About gates and judge score">i</summary>');
    expect(html).toContain('The two are independent');
    expect(html).toContain('1 gates passed, 1 failed, 0 errored · judge score 92');
  });

  it('shows each failed scenario its failureReason, escaped', () => {
    expect(renderFitnessPage(view(failing))).toContain('<td>FORBID &quot;unable to&quot; &lt;x&gt;</td>');
  });

  it('tones a Completed suite with failed gates warn, and a clean one good', () => {
    expect(renderFitnessPage(view(failing))).toMatch(/class="badge warn"[^>]*>Completed</);
    const clean = suite({ phase: 'Completed', passed: 2, failed: 0, errored: 0 });
    expect(renderFitnessPage(view(clean))).toMatch(/class="badge good"[^>]*>Completed</);
    expect(renderFitnessPage(view({ ...clean, errored: 1 }))).toMatch(/class="badge warn"[^>]*>Completed</);
  });

  it('gives an Error suite a Failure line and a ToolSmokeFailed suite the condition message', () => {
    const error = renderFitnessPage(view(suite({ phase: 'Error', error: 'spec.scripts[1] not found' })));
    expect(error).toContain('<p class="error">Failure: spec.scripts[1] not found</p>');
    expect(error).not.toContain('<dt>Error</dt>');
    const smoke = renderFitnessPage(view(suite({ phase: 'ToolSmokeFailed', conditions: [{ type: 'ToolSmoke', status: 'False', message: '2 tool(s) failed the smoke' }] })));
    expect(smoke).toContain('Failure: 2 tool(s) failed the smoke');
    expect(renderFitnessPage(view(failing))).not.toContain('Failure:');
  });
});

describe('the judge outcome from the cluster alone', () => {
  const run = (judge: object) => ({ kind: 'CrewFitnessSuite', name: 's1', crew: 'demo', phase: 'Completed', createdAt: '2026-09-30T10:00:00Z', assertions: [], scripts: ['a'], scenarios: [{ name: 'a', iterations: 1, passed: 1, failed: 0, errored: 0 }], judge }) as never;
  const view = (r: never) => ({ crew: 'demo', title: 'demo', namespace: 'ns', runs: [r], selected: r, controls: {} as never, iterations: [] });

  it('explains why zero scenarios were scored, from the unjudged list or from the rule', () => {
    const none = renderFitnessPage(view(run({ phase: 'Complete', judged: 0, total: 0, zeros: 0, scores: [] })));
    expect(none).toContain('Judge: done, 0 scenarios scored. No scenario has a judged answer');
    const why = renderFitnessPage(view(run({ phase: 'Complete', judged: 0, total: 1, zeros: 0, scores: [], unjudged: [{ scenario: 'a', reason: 'too long' }, { scenario: 'b' }] })));
    expect(why).toContain('It could not score: a (too long); b');
  });

  it('shows how many answers were scored, gated and flagged next to the reason', () => {
    const html = renderFitnessPage(view(run({ phase: 'Complete', judged: 1, total: 1, mean: 50, zeros: 0, scores: [{ scenario: 'a', score: 50, reason: 'thin', answers: 3, gated: 1, fabrications: 2 }] })));
    expect(html).toContain('thin (3 answers scored, 1 gated to 0, 2 flagged as fabricated)');
  });
});
