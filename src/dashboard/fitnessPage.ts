import { runControls, shownPhase, type SuiteControls } from '../fitness/controls';
import { META_SEPARATOR } from '../webview/render';
import { failureOf, gateCounts, hasFailedGates, isRunning, runSummary, scenarioResults, scenarioResultsFromStatus, type FitnessRun, type JudgeScore, type ScenarioResult, type SuiteJudge } from '../fitness/fitness';
import { ACTIONS, GATES_LEGEND, HEADINGS, TERMS } from '../definitions';
import { FITNESS_ACTIONS, pageOrder } from '../actionModel';
import { actionBar, actionSpec, badge, between, buttons, heading, duration, escape, facts, moment, note, section, SELECT_CONTEXT_BUTTON, table, type ButtonSpec, type Shown } from './html';

/** What the fitness dashboard reads for one deployment. */
export interface FitnessView {
  /** The crew's technical name. */
  crew: string;
  /** The name people read: the crew's display name, else its technical name. */
  title: string;
  namespace: string;
  runs: FitnessRun[];
  /** The run shown in detail: the one asked for, else the newest. */
  selected?: FitnessRun;
  controls: SuiteControls;
  /** The selected suite's iterations still in the cluster. */
  iterations: FitnessRun[];
  /** The XLSX download address, when the Kubemoot dashboard URL is set. */
  xlsxUrl?: string;
  /** The Kubemoot dashboard's Fitness page, for a person to read the transcripts; set when its URL is. */
  dashboardRunUrl?: string;
  /** Why fitness cannot run from here, if it cannot (no source, no definitions). */
  cannotRun?: string;
  error?: string;
}

const TONE: Record<string, 'good' | 'warn' | 'bad'> = { Passed: 'good', Completed: 'good', Failed: 'bad', Error: 'bad', Timeout: 'bad', Cancelled: 'warn', Paused: 'warn', Pausing: 'warn', Stopping: 'warn' };

/** The buttons of the page: the fitness action set, then what a failed read calls for. */
export function fitnessButtons(v: Pick<FitnessView, 'cannotRun' | 'error'>, busy = false): ButtonSpec[] {
  const why = busy ? 'A fitness run for this crew is in progress.' : v.cannotRun;
  const specs = pageOrder(FITNESS_ACTIONS.actions).map((a) => {
    const spec = actionSpec(a, a.page === 'refresh' ? undefined : why);
    return a.page === 'refresh' ? { ...spec, title: ACTIONS.refreshRuns } : spec;
  });
  return [...specs, ...(v.error ? [SELECT_CONTEXT_BUTTON] : [])];
}

export function renderFitnessPage(v: FitnessView): string {
  const busy = v.runs.some(isRunning);
  const top = fitnessButtons(v, busy);
  const error = v.error ? `<p class="error">${escape(v.error)}</p>` : '';
  const where = v.title === v.crew ? v.namespace : `${v.crew} · ${v.namespace}`;
  const title = heading('h1', `Fitness: ${escape(v.title)}`, TERMS.fitness);
  return `${title}<p class="muted">${escape(where)}</p>${error}${actionBar(top)}${runsSection(v)}${v.selected ? runSection(v, v.selected) : ''}`;
}

function runsSection(v: FitnessView): string {
  const rows = v.runs.map((r) => [
    `<button type="button" class="link" data-action="select" data-arg="${escape(r.name)}" title="${escape(ACTIONS.showRun)}">${escape(r.name)}</button>`,
    escape(r.kind === 'CrewFitnessSuite' ? 'suite' : 'single'),
    phaseBadge(r),
    escape(progressText(r)),
    escape(moment(r.startedAt ?? r.createdAt)),
    escape(between(r.startedAt ?? r.createdAt, r.completedAt) ?? ''),
  ]);
  return section('Runs', table(['Run', 'Kind', 'Phase', 'Progress', 'Started', 'Duration'], rows, 'No fitness runs yet.'));
}

/** A suite that Completed with a failed or errored gate is not clean, so it reads warn, not good. */
function toneOf(r: FitnessRun, phase: string): 'good' | 'warn' | 'bad' | 'plain' {
  if (phase === 'Completed' && hasFailedGates(r)) return 'warn';
  return TONE[phase] ?? 'plain';
}

function phaseBadge(r: FitnessRun): string {
  const phase = shownPhase(r);
  const unclean = phase === 'Completed' && hasFailedGates(r) ? ' It finished, but a gate failed or errored.' : '';
  return badge(phase, toneOf(r, phase), `Where the run is: ${phase}.${unclean}`);
}

function progressText(r: FitnessRun): string {
  if (r.iterationsTotal) return `${r.iterationsCompleted ?? 0} of ${r.iterationsTotal} iterations`;
  return runSummary(r);
}

function runSection(v: FitnessView, r: FitnessRun): string {
  const progress = r.iterationsTotal && isRunning(r) ? `<progress max="${r.iterationsTotal}" value="${r.iterationsCompleted ?? 0}" title="${escape(ACTIONS.showProgress)}" aria-label="${escape(ACTIONS.showProgress)}"></progress>` : '';
  const body = [result(r), failureLine(r), progress, buttons(runButtons(v, r)), r.kind === 'CrewFitnessSuite' ? suiteDetail(v, r) : singleDetail(r), facts(runFacts(r))].join('');
  return section(r.name, body, `${TERMS.fitnessRun} This is ${r.name}.`);
}

function runButtons(v: FitnessView, r: FitnessRun): ButtonSpec[] {
  return [...controlButtons(v, r), ...resultButtons(v, r)];
}

function controlButtons(v: FitnessView, r: FitnessRun): ButtonSpec[] {
  const controls = runControls(r, v.controls);
  const specs: ButtonSpec[] = [];
  if (controls.pause) specs.push({ action: 'pause', arg: r.name, label: 'Pause', title: ACTIONS.pause });
  if (controls.resume) specs.push({ action: 'resume', arg: r.name, label: 'Resume', title: ACTIONS.resume });
  if (controls.stop) specs.push({ action: 'stop', arg: r.name, label: 'Stop', title: r.kind === 'CrewFitnessSuite' ? ACTIONS.stopSuite : ACTIONS.stopSingle });
  return specs;
}

/** Where a finished run's results can be read: the report through the cluster's API, and the dashboard's own links when its address is set (left out without one, since the results above come from the cluster itself). */
function resultButtons(v: FitnessView, r: FitnessRun): ButtonSpec[] {
  const specs: ButtonSpec[] = [];
  const suite = r.kind === 'CrewFitnessSuite';
  if (suite && !isRunning(r) && (r.scenarios || r.artifact)) specs.push({ action: 'report', arg: r.name, label: 'Download Report', title: ACTIONS.report });
  if (r.artifact && v.xlsxUrl) specs.push({ action: 'xlsx', arg: r.name, label: 'Open XLSX', title: ACTIONS.xlsx });
  if (suite && v.dashboardRunUrl) specs.push({ action: 'openDashboard', arg: r.name, label: 'Open in Kubemoot dashboard', title: ACTIONS.openRunInDashboard });
  return specs;
}

/** The result of a run on one line, the first thing the section shows: its phase, the gate counts, the judge's score, and how long it took. */
function result(r: FitnessRun): string {
  const counts = r.passed === undefined ? '' : gateCounts(r);
  const score = r.judge?.mean === undefined ? '' : `judge score ${r.judge.mean}`;
  const took = duration(r.durationMs) ?? between(r.startedAt, r.completedAt);
  const line = [counts, score, isRunning(r) ? progressText(r) : '', took].filter(Boolean).join(META_SEPARATOR);
  return `<p class="summary">${phaseBadge(r)} ${escape(line)}</p>`;
}

/** Why an Error or ToolSmokeFailed run did not execute, as its own line under the result. */
function failureLine(r: FitnessRun): string {
  const why = failureOf(r);
  return why ? `<p class="error">Failure: ${escape(why)}</p>` : '';
}

/** What the result line leaves out: when the run started and finished, and why it failed. */
function runFacts(r: FitnessRun): [string, Shown][] {
  return [
    ['Started', moment(r.startedAt ?? r.createdAt)],
    ['Completed', moment(r.completedAt)],
    ['Error', r.error === failureOf(r) ? undefined : r.error],
  ];
}

function suiteDetail(v: FitnessView, r: FitnessRun): string {
  const live = v.iterations.map((i) => ({ scenario: i.testRef ?? i.name, status: i.phase, durationMs: i.durationMs }));
  const results = live.length ? scenarioResults(r.scripts ?? [], live) : scenarioResultsFromStatus(r.scripts ?? [], r.scenarios ?? []);
  const scores = new Map((r.judge?.scores ?? []).map((s) => [s.scenario, s]));
  const reasons = new Map((r.scenarios ?? []).map((s) => [s.name, s.failureReason]));
  const rows = withScoredOnly(results, scores).map((s) => scenarioRow(s, scores.get(s.scenario), s.failureReason ?? reasons.get(s.scenario)));
  const where = live.length ? 'From the iterations in the cluster.' : statusNote(v, r);
  const judge = `Judge: ${judgeText(r)}`;
  return `${heading('h3', 'Scenarios', HEADINGS.Scenarios)}${legend()}${table(['Scenario', 'Done', 'Gates passed', 'Gates failed', 'Errored', 'Mean duration', 'Judge score', 'Judge reason', 'Failure reason'], rows, 'No iterations yet.')}${note(where)}<p>${escape(judge)}</p>`;
}

/** Adds a row for each judged scenario the results do not list, so no score goes unshown. */
function withScoredOnly(results: ScenarioResult[], scores: Map<string, JudgeScore>): ScenarioResult[] {
  const listed = new Set(results.map((s) => s.scenario));
  const extra = [...scores.keys()].filter((name) => !listed.has(name)).map((scenario) => ({ scenario, done: 0, passed: 0, failed: 0, errored: 0, running: 0 }));
  return [...results, ...extra];
}

function scenarioRow(s: ScenarioResult, score?: JudgeScore, failure?: string): string[] {
  const running = s.running ? ` (+${s.running} running)` : '';
  return [escape(s.scenario), escape(`${s.done}${running}`), escape(s.passed), escape(s.failed), escape(s.errored), escape(duration(s.meanMs) ?? ''), escape(score?.score ?? ''), escape(judgeReason(score)), escape(failure ?? '')];
}

/** The judge's reason with how many answers it scored, gated and flagged, all from the suite's status. */
function judgeReason(score?: JudgeScore): string {
  if (!score) return '';
  const counts = [score.answers === undefined ? '' : `${score.answers} answers scored`, score.gated ? `${score.gated} gated to 0` : '', score.fabrications ? `${score.fabrications} flagged as fabricated` : ''].filter(Boolean).join(', ');
  return [score.reason ?? '', counts ? `(${counts})` : ''].filter(Boolean).join(' ');
}

/** An (i) that opens, on click, what the gate and judge score columns mean. */
function legend(): string {
  const label = 'About gates and judge score';
  const lines = GATES_LEGEND.map((line) => '<p>' + escape(line) + '</p>').join('');
  return `<details class="legend"><summary title="${escape(label)}" aria-label="${escape(label)}">i</summary>${lines}</details>`;
}

function statusNote(v: FitnessView, r: FitnessRun): string {
  if (isRunning(r)) return 'The suite has not finished an iteration yet.';
  if (r.scenarios) {
    const dashboard = v.dashboardRunUrl ? ', or open the run in the Kubemoot dashboard' : '';
    return `From the suite's status, which records the gates, the scores and the judge's reasons but not the answers. Download the report to read each answer${dashboard}.`;
  }
  return "The cluster no longer holds the iterations, and the suite's status records no per-scenario results.";
}

/** Where the deferred judge stands for a suite run, from the suite's status.judge. */
export function judgeText(r: FitnessRun): string {
  const j = r.judge;
  if (r.phase === 'Cancelled' || j?.phase === 'Skipped') return 'skipped, since the suite was cancelled';
  if (isRunning(r)) return 'waits for the suite to finish';
  if (j?.phase === 'Pending') return 'not judged: the suite finished without the judge starting';
  return j ? judgeProgress(j, r.scripts?.length ?? 0) : "not recorded in the suite's status";
}

/** Why a finished judge scored nothing, from what the suite's status records. */
function noneScored(j: SuiteJudge): string {
  const why = (j.unjudged ?? []).map((u) => (u.reason ? `${u.scenario} (${u.reason})` : u.scenario));
  if (why.length) return `It could not score: ${why.join('; ')}`;
  return 'No scenario has a judged answer: a scenario is scored only when it has a DEFER assertion and the run kept a transcript of its answer';
}

/** A finished run's judge: done, or how far it has got. */
function judgeProgress(j: SuiteJudge, scripts: number): string {
  const mean = j.mean === undefined ? '' : `, mean ${j.mean}`;
  const why = j.judged === 0 ? `. ${noneScored(j)}` : '';
  if (j.phase === 'Complete') return `done, ${j.judged} scenarios scored${mean}${why}`;
  return `judging, ${j.judged} of ${j.total || scripts} scenarios scored${mean}`;
}

function singleDetail(r: FitnessRun): string {
  const rows = r.assertions.map((a) => [a.passed ? badge('pass', 'good', 'The answer met this assertion.') : badge('fail', 'bad', 'The answer did not meet this assertion.'), escape(a.raw), escape(a.message)]);
  return `${heading('h3', 'Assertions', HEADINGS.Assertions)}${table(['', 'Assertion', 'Result'], rows, isRunning(r) ? 'Running...' : 'No assertions reported.')}`;
}
