import { canAnswer, capacityLine, retentionLines } from '../k8s/crewState';
import type { CrewSummary } from '../k8s/crews';
import { GROUPS } from '../crew/groups';
import { CREW_ACTIONS, enabledOn, mergedActions, SOURCE_ACTIONS, type ActionDef, type ObjectActions } from '../actionModel';
import { crewContext } from '../views/crewTree';
import { sourceContext } from '../views/sourceTree';
import { ACTIONS, HEADINGS, TERMS } from '../definitions';
import { chartVersionBanner } from '../source/normalize';
import { META_SEPARATOR } from '../webview/render';
import { tabBar, type CrewTab } from './crewTabs';
import { charsText, tokensText, type AgentContext, type CrewContext, type ModelTokens } from '../crew/contextCost';
import { agentsByRole, type CrewVitals } from './crewVitals';
import { actionBar, badge, banner, crewPhaseBadge, escape, facts, heading, moment, note, section, SELECT_CONTEXT_BUTTON, table, readyTone, type ButtonSpec, type Shown } from './html';

/** The crew dashboard's page body: the header, the buttons, the tabs, and the shown tab (the overview unless `body` is given). */
export function renderCrewPage(v: CrewVitals, tab: CrewTab = 'overview', body?: string): string {
  const shown = body ?? [sourceSection(v), deploymentSection(v), contentsSection(v), agentsSection(v), contextSection(v), statusSection(v), conversationsSection(v)].join('');
  return [header(v), actionBar(crewButtons(v)), tabBar(tab), shown].join('');
}

function header(v: CrewVitals): string {
  const state = v.deployment ? crewPhaseBadge(v.deployment.crew) : badge('not deployed', 'plain', 'No deployment of this crew was found in the Moots CrewForge reads.');
  const place = v.deployment ? `${v.deployment.namespace} in ${v.context}` : `not deployed in ${v.context}`;
  const where = v.title === v.name ? place : `${v.name} · ${place}`;
  const description = v.description ? `<p>${escape(v.description)}</p>` : '';
  const version = chartVersionBanner(v.source?.chart?.version, v.provenance?.chartVersion);
  const title = heading('h1', `${escape(v.title)} ${state}`, TERMS.crew);
  return `${title}<p class="muted">${escape(where)}</p>${description}${version ? banner(version) : ''}`;
}

/** The first reason that blocks a button, if any. */
const blocked = (...reasons: (string | undefined)[]) => reasons.find((r) => r !== undefined);

/** Why each kind of action does not apply to this crew now; undefined where it does. */
function reasons(v: CrewVitals): { noSource?: string; notDeployed?: string; flux?: string; notFlux?: string; running?: string } {
  return {
    noSource: v.source?.crewName ? undefined : 'No workspace source renders this crew; add it with Add Crew...',
    notDeployed: v.deployment ? undefined : `${v.title} is not deployed in ${v.context}.`,
    flux: v.deployment?.channel === 'flux' ? 'Flux manages this crew; change it through git.' : undefined,
    notFlux: v.deployment?.channel === 'flux' ? undefined : 'Flux does not manage this crew.',
    running: v.fitnessRunning ? 'A fitness run for this crew is in progress.' : undefined,
  };
}

/** The order a crew page lists its actions in, after the primary buttons: the names are those of the action model. */
const MORE_ORDER = ['redeploy', 'revision', 'follow', 'fitness', 'fitnessDashboard', 'memory', 'exportMemory', 'importMemory', 'lint', 'addAgent', 'rename', 'undeploy', 'removeFromList', 'deleteFiles'];

/**
 * Whether the table lets an action run on this crew: the Crew Sources set is judged on the context value the
 * source row would have, the deployed crew's set on the context value its row would have, so a page and the
 * tree menus cannot differ. An action is available when either object offers it.
 */
export function pageEnabled(v: CrewVitals, page: string): boolean {
  const running = v.fitnessRunning;
  const sourceCtx = v.source ? sourceContext(v.source.source.kind, { text: '', changed: (v.drift ?? []).length > 0, deployed: v.deployment !== undefined }, running) : undefined;
  const busy = running ? '-running' : '';
  const crewCtx = v.deployment ? crewContext(v.deployment.crew) + busy : undefined;
  const offers = (set: ObjectActions, ctx?: string) => ctx !== undefined && set.actions.some((a) => a.page === page && enabledOn(a, ctx));
  return offers(SOURCE_ACTIONS, sourceCtx) || offers(CREW_ACTIONS, crewCtx);
}

/** The words for why an action is not available now: the first thing that blocks it, in the page's own terms. */
function whyNot(r: ReturnType<typeof reasons>, page: string): string {
  const byPage: Record<string, (string | undefined)[]> = {
    deploy: [r.noSource],
    ask: [r.notDeployed],
    redeploy: [r.noSource, r.notDeployed, r.flux],
    revision: [r.notDeployed, r.flux],
    follow: [r.notDeployed, r.notFlux],
    fitness: [r.notDeployed, r.noSource, r.running],
    fitnessDashboard: [r.notDeployed],
    memory: [r.notDeployed],
    exportMemory: [r.notDeployed],
    importMemory: [r.notDeployed],
    lint: [r.noSource],
    addAgent: [r.noSource],
    rename: [r.noSource],
    undeploy: [r.notDeployed, r.flux],
    removeFromList: [r.noSource],
    deleteFiles: [r.noSource],
  };
  return blocked(...(byPage[page] ?? [])) ?? 'Not available for this crew now.';
}

/**
 * The crew page's buttons: the crew's one action set (the Crew Sources actions and the deployed crew's actions, each
 * under its one name), the primary ones as buttons and the rest in More. An action the table does not enable here stays,
 * greyed, with the reason as text beside it.
 */
export function crewButtons(v: CrewVitals): ButtonSpec[] {
  const r = reasons(v);
  const actions = mergedActions(SOURCE_ACTIONS, CREW_ACTIONS);
  // Follow Rollout is about Flux: for a crew Flux does not manage it is left out, not greyed.
  const ordered = [...actions.filter((a) => a.primary), ...MORE_ORDER.map((id) => actions.find((a) => a.page === id)).filter((a): a is ActionDef => a !== undefined)].filter((a) => a.page !== 'follow' || r.notFlux === undefined);
  const disabled = (a: ActionDef) => (a.page && !pageEnabled(v, a.page) ? whyNot(r, a.page) : undefined);
  return [
    ...ordered.map((a): ButtonSpec => ({ action: a.page ?? a.command, label: a.label, title: pageTitle(a.page), disabled: disabled(a), primary: a.primary })),
    { action: 'refresh', label: 'Refresh', title: ACTIONS.refreshPage },
    ...(v.deploymentError ? [SELECT_CONTEXT_BUTTON] : []),
  ];
}

/** The tooltip of a page action, from the definitions. */
function pageTitle(page?: string): string {
  const titles: Record<string, string> = ACTIONS;
  return (page && titles[page]) || '';
}

function sourceSection(v: CrewVitals): string {
  if (!v.source) return section('Source', note('No workspace source renders this crew. Open the folder that holds its chart or bundle.'));
  const { source, chart, error } = v.source;
  const rows: [string, Shown][] = [
    ['Path', source.root],
    ['Kind', source.kind === 'helm' ? 'Helm chart' : 'bundle of manifests'],
    ['Chart', chart?.name],
    ['Chart version', chart?.version],
    ['App version', chart?.appVersion],
    ['Render error', error],
  ];
  return section('Source', facts(rows));
}

function deploymentSection(v: CrewVitals): string {
  if (!v.deployment) {
    const why = v.deploymentError ? `Cannot tell where it is deployed: ${v.deploymentError}` : `Not deployed in ${v.context}.`;
    return section('Deployment', note(why));
  }
  return section('Deployment', facts([...whereRows(v), ...whenRows(v)])) + fluxSection(v);
}

const FLUX_WORDS: Record<string, string> = { True: 'ready', False: 'failed' };

/** One word for how Flux stands: suspended, ready, failed, or reconciling. */
const fluxWord = (f: NonNullable<CrewVitals['flux']>): string => (f.suspended ? 'suspended' : (FLUX_WORDS[f.ready] ?? 'reconciling'));

/** What the comparison with the source says, in a phrase. */
function driftWords(drift: CrewVitals['drift'], differing: number): string {
  if (!drift) return 'not compared';
  return differing ? `${differing} of ${drift.length} objects differ from the source` : 'none, the deployment matches its source';
}

/** How Flux stands with a Flux-managed crew: ready, revision, the last attempt, and drift from the source. */
function fluxSection(v: CrewVitals): string {
  if (v.deployment?.channel !== 'flux') return '';
  if (v.fluxError) return section('Flux', note(`Cannot read the HelmRelease: ${v.fluxError}`));
  if (!v.flux) return section('Flux', note('No HelmRelease is named on this crew.'));
  const f = v.flux;
  const differing = (v.drift ?? []).filter((d) => d.state !== 'in-sync').length;
  const drift = driftWords(v.drift, differing);
  return section('Flux', facts([
    ['HelmRelease', `${f.ref.namespace}/${f.ref.name}`],
    ['State', fluxWord(f)],
    ['Revision', f.revision],
    ['Last attempt', f.current ? 'applied the latest spec' : 'has not acted on the latest spec yet'],
    ['Message', f.message || undefined],
    ['Drift', drift],
  ]));
}

function whereRows(v: CrewVitals): [string, Shown][] {
  const d = v.deployment;
  return [
    ['Moot', d?.namespace],
    ['Context', v.context],
    ['Channel', d?.channel],
    ['Helm release', d?.release],
    ['Chart version', v.provenance?.chartVersion],
    ['App version', v.provenance?.appVersion],
  ];
}

/** When it was deployed: the Helm release's first install and last upgrade, else the Crew's creation and CrewForge's stamp. */
function whenRows(v: CrewVitals): [string, Shown][] {
  const p = v.provenance;
  const helm = v.helm ?? {};
  return [
    ['First deployed', moment(helm.firstDeployed ?? v.deployment?.crew.created)],
    ['Last redeploy', moment(helm.lastDeployed ?? p?.deployedAt)],
    ['Helm revision', helm.revision],
    ['Deployed by', p?.owner],
    ['Source revision', p?.revision],
  ];
}

function agentsSection(v: CrewVitals): string {
  const from = { live: 'From the cluster.', source: 'Declared in the source; not deployed.', none: 'No agents found.' }[v.agentsFrom];
  const roles = agentsByRole(v.agents).map(([role, n]) => `${n} ${role}`).join(', ');
  const rows = v.agents.map((a) => [
    escape(a.name),
    escape(a.role ?? ''),
    escape(a.capabilities.join(', ') || 'none declared'),
    v.agentsFrom === 'live' ? agentState(a) : '',
  ]);
  const models = v.models.length ? `<p class="muted">Models the source declares: ${escape(v.models.map(modelLabel).join(', '))}</p>` : '';
  const error = v.agentsError ? note(`Cannot read the live agents: ${v.agentsError}`) : '';
  const summary = note(roles ? `${from} ${roles}.` : from);
  return section(`Agents (${v.agents.length})`, [summary, error, table(['Agent', 'Role', 'Capabilities', 'State'], rows, 'No agents.'), models].join(''));
}

function agentState(a: { ready?: boolean; phase?: string }): string {
  return badge(a.ready ? 'ready' : (a.phase ?? 'starting'), readyTone(a.ready), a.ready ? 'The agent is running and can take part in a moot.' : 'The agent is not ready to take part in a moot yet.');
}

function modelLabel(m: { name: string; model?: string }): string {
  return m.model ? `${m.name} (${m.model})` : m.name;
}

/** Every group of the crew with how many objects it holds, on one line; a group's name selects it in the tree. */
function contentsSection(v: CrewVitals): string {
  if (v.contentsFrom === 'none') return '';
  const from = v.contentsFrom === 'live' ? 'From the cluster' : 'Declared in the source';
  const links = v.contents.map(({ group, count }) => {
    const label = GROUPS[group].label;
    const shown = group === 'deployment' && v.contentsFrom === 'live' ? label : `${label} ${count}`;
    if (count === 0 && v.contentsFrom === 'live' && GROUPS[group].empty === undefined) return escape(shown);
    return `<button type="button" class="link" data-action="group" data-arg="${group}" title="Show the ${escape(label)} group in the tree">${escape(shown)}</button>`;
  });
  return section('Contents', `<p title="${escape(from)}; a group opens it in the tree">${links.join(META_SEPARATOR)}</p>`);
}

/** What each agent's prompt and tool definitions cost, from the Crew status; CrewForge computes nothing. */
function contextSection(v: CrewVitals): string {
  if (!v.deployment) return '';
  const context = v.deployment.crew.context;
  const intro = note('Reported by the agents in the Crew status. Characters measure the text sent with every call; tokens are what the model server counted.');
  if (!context) return section('Context cost', intro + note('No report yet.'));
  const rows = context.agents.flatMap(contextRows);
  const total = facts([
    ['Prompt size', charsText(context.promptChars)],
    ['Tool definitions size', charsText(context.toolChars)],
    ['Agents reporting', reportingText(context.reportingAgents, v.deployment.crew.agents)],
  ]);
  return section('Context cost', intro + total + table(['Agent', 'Prompt', 'Tool definitions', 'Tools', 'Model', 'Last prompt tokens', 'Average prompt tokens'], rows, 'No agent has reported yet.') + silentAgents(v, context));
}

/** One row per model of an agent, the agent's sizes on the first; an agent with no model data keeps one row. */
function contextRows(a: AgentContext): string[][] {
  const sizes = [a.agent, charsText(a.promptChars), charsText(a.toolChars), a.tools === undefined ? 'no report yet' : String(a.tools)];
  const models = a.models.length > 0 ? a.models : [undefined];
  return models.map((m, i) => [...(i === 0 ? sizes : ['', '', '', '']), ...modelCells(m)].map(escape));
}

/** "2 of 3 agents reporting" from the operator's count; nothing when the operator sent none. */
function reportingText(reporting: number | undefined, agents: number | undefined): string | undefined {
  if (reporting === undefined) return undefined;
  return agents === undefined ? `${reporting} agents reporting` : `${reporting} of ${agents} agents reporting`;
}

function modelCells(m: ModelTokens | undefined): string[] {
  if (!m) return ['no model report yet', tokensText(undefined), tokensText(undefined)];
  const unit = m.samples === 1 ? 'call' : 'calls';
  const calls = m.samples === undefined ? '' : ` over ${m.samples} ${unit}`;
  return [m.name, tokensText(m.lastPromptTokens), tokensText(m.avgPromptTokens) + calls];
}

/** The agents of the crew that sent no report, named so that their absence is not read as zero. */
function silentAgents(v: CrewVitals, context: CrewContext): string {
  const reported = new Set(context.agents.map((a) => a.agent));
  const silent = v.agents.filter((a) => !reported.has(a.name)).map((a) => a.name);
  return silent.length > 0 ? note(`No report yet from ${silent.join(', ')}.`) : '';
}

function statusSection(v: CrewVitals): string {
  if (!v.deployment) return '';
  const crew = v.deployment.crew;
  const conditions = (crew.conditions ?? []).map((c) => [escape(c.type), badge(c.status, c.status === 'True' ? 'good' : 'warn', c.status === 'True' ? 'This condition holds.' : 'This condition does not hold.'), escape(c.reason ?? ''), escape(c.message ?? '')]);
  const head = facts([
    ['Phase', crew.phase],
    ['Reconciled', crew.ready ? 'yes' : 'no'],
    ['Can answer', answerText(crew)],
    ['Capacity', capacityLine(crew)?.replace('Capacity: ', '')],
    ['Generation observed', crew.observedGeneration === undefined ? undefined : `${crew.observedGeneration} of ${crew.generation ?? crew.observedGeneration}`],
    ...retentionLines(crew).map((l): [string, string] => [l.slice(0, l.indexOf(':')), l.slice(l.indexOf(':') + 2)]),
    ['Agents the operator counts', crew.agents],
    ['Coordinator', crew.coordinator],
    ['Message', crew.message],
  ]);
  return section('Live status', head + table(['Condition', 'Status', 'Reason', 'Message'], conditions, 'No conditions reported.'));
}

function answerText(crew: CrewSummary): string {
  const answer = canAnswer(crew);
  return answer.ok ? 'yes' : `no, ${answer.reason}`;
}

function conversationsSection(v: CrewVitals): string {
  if (!v.deployment) return '';
  const c = v.conversations;
  const counts = facts([
    ['Conversations', c.total],
    ['Turns', c.turns],
    ['Answering now', c.active],
  ]);
  const errors = table(['When', 'Problem'], c.errors.map((e) => [escape(moment(e.at)), escape(e.text)]), 'No failed turns or agent failures saved.');
  return section('Conversations', `${note('Saved by CrewForge on this computer.')}${counts}${heading('h3', 'Recent problems', HEADINGS['Recent problems'])}${errors}`);
}
