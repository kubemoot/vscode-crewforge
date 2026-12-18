import { changesWords } from '../fitness/deployed';
import * as vscode from 'vscode';
import { agentLine, agentTooltip, lines, missingPromptTooltip, promptLine, promptTooltip, usersText } from '../crew/describe';
import type { AgentInfo, CrewDetails, McpServerInfo, PromptModuleInfo, SkillInfo, ToolInfo } from '../crew/details';
import { shortName } from '../crew/displayName';
import { emptyLine, hasRows, GROUPS, LIVE_ORDER, SHARED, sharedLine, type Group } from '../crew/groups';
import { catalogModels, factsOf, readyOf } from '../crew/kindFacts';
import { CATALOG_REASON, type Related } from '../crew/related';
import { parameters, toolOrigin, type ToolCatalog } from '../crew/toolCatalog';
import type { CrewSummary } from '../k8s/crews';
import type { DeployedScenario } from '../fitness/deployed';
import { runControls } from '../fitness/controls';
import { toRun, type FitnessRun } from '../fitness/fitness';
import { rowTip, shortLine } from './treeModel';
import { provenanceFacts, provenanceOf, type ProvenanceFact } from '../source/provenance';

/** A live object whose YAML can be opened: a Kubemoot object, or the Flux object that applies a crew. An empty namespace is a cluster-scoped object. */
export interface ObjectRef {
  kind: string;
  name: string;
  namespace: string;
}

export type Section = Group;

/** One leaf under a crew section. */
export interface MemberView {
  label: string;
  description?: string;
  /** The short status the row shows (Ready, Not ready, Missing, Shared); the rest of `description` and `tooltip` is the account on the object's page. */
  status?: string;
  tooltip: string;
  icon: string;
  color?: string;
  /** Set when the leaf is a live object; clicking it opens the object's YAML. */
  ref?: ObjectRef;
  /** Set on a tool; clicking it opens the tool's details. */
  tool?: { info: ToolInfo; catalog?: ToolCatalog };
  /** Set when the object is not the crew's own. */
  shared?: boolean;
  /** Set on a listed object the cluster does not have; its page says it is missing. */
  missing?: ObjectRef;
  /** Set on a deployed fitness scenario; it can be run. */
  scenario?: DeployedScenario;
  /** The object this row is read from when its name alone does not say (the ModelServer a catalog model comes from), part of its id. */
  from?: string;
  /** Set on a model the catalog offers: a leaf with no object of the crew's own, described as a model. */
  available?: boolean;
  /** Set on every catalog model row, whether or not a ready server has it. */
  catalogModel?: boolean;
  /** Set on a fitness run; it can be paused, resumed, or stopped while it runs. */
  run?: FitnessRun;
}

export type DetailNode =
  | { kind: 'section'; crew: CrewSummary; section: Section; details: CrewDetails; catalog?: ToolCatalog }
  | { kind: 'member'; crew: CrewSummary; view: MemberView; /** Where the row sits under its crew (a group, or a server's tools), so its id is unique. */ scope?: string }
  /** An MCP server under Tools; it expands to the MCP tools the crew's agents use from it. */
  | { kind: 'toolServer'; crew: CrewSummary; details: CrewDetails; server: McpServerInfo }
  /** The tools no MCP server of the crew lists, found out lazily from the gateway's catalog. */
  | { kind: 'toolBucket'; crew: CrewSummary; details: CrewDetails };

/** The groups under a crew, in order; a group with nothing in it is left out (the crew's page says how many each holds), unless its empty line says something, as Models does for the cluster's catalog. */
export function sectionsOf(crew: CrewSummary, details: CrewDetails): DetailNode[] {
  return LIVE_ORDER.filter((section) => hasRows(section, details) || GROUPS[section].empty !== undefined).map((section): DetailNode => ({ kind: 'section', crew, section, details }));
}

/** The Moot a crew runs in comes before the crew's own deployment facts: order follows containment. */
const isMoot = (r: { kind: string }): boolean => r.kind === 'Moot';

/** The Crew itself, a row like any other kind's: it opens the object page, with its YAML in the Source, Live and Diff tabs. */
const crewView = (crew: CrewSummary, d: CrewDetails): MemberView => relatedView({ kind: 'Crew', name: crew.name, namespace: crew.namespace, object: d.crew, sharedBy: undefined, reason: 'the crew itself' });

const MEMBERS: Record<Section, (crew: CrewSummary, d: CrewDetails, catalog?: ToolCatalog) => MemberView[]> = {
  agents: (crew, d) => d.agents.map((a) => agentView(crew, a)),
  prompts: (crew, d) => d.promptModules.map((m) => promptView(crew, m)),
  skills: (crew, d) => d.skills.map((s) => skillView(crew, s)),
  models: (crew, d) => [...d.related.models.map((r) => relatedView(r, crew.name)), ...availableModels(d.related.models)],
  rag: (crew, d) => d.related.rag.map((r) => relatedView(r, crew.name)),
  mcp: (crew, d) => [...d.mcpServers.map((s) => serverView(crew, s)), ...d.related.mcp.map((r) => relatedView(r, crew.name))],
  tools: () => [],
  policies: (crew, d) => d.related.policies.map((r) => relatedView(r, crew.name)),
  archetypes: (crew, d) => d.related.archetypes.map((r) => relatedView(r, crew.name)),
  notifications: (crew, d) => d.related.notifications.map((r) => relatedView(r, crew.name)),
  recruitments: (crew, d) => d.related.recruitments.map((r) => relatedView(r, crew.name)),
  fitness: (_crew, d) => [...(d.scenarios ?? []).map(scenarioView), ...d.related.fitness.map(fitnessRunView)],
  deployment: (crew, d) => [...d.related.operator.filter(isMoot).map((r) => relatedView(r)), crewView(crew, d), ...provenanceFacts(provenanceOf(crew)).map((f) => factView(crew, f)), ...d.related.mcp.map((r) => relatedView(r, crew.name)), ...d.related.operator.filter((r) => !isMoot(r)).map((r) => relatedView(r))],
};

/**
 * The models the cluster's catalog offers a crew with no Models of its own: one row per model, however many ModelServers
 * serve it. A model is Available when a ready server has it downloaded; otherwise the row says no ready server has it.
 */
export function availableModels(related: Related[]): MemberView[] {
  const byName = new Map<string, { line: string; servers: { name: string; usable: boolean }[] }>();
  const servers = related.filter((r) => r.kind === 'ModelServer' && r.reason === CATALOG_REASON && r.object);
  for (const r of servers) {
    const ready = readyOf(r.object as never) === true;
    for (const m of catalogModels(r.object as never)) {
      const seen = byName.get(m.name) ?? { line: m.line, servers: [] };
      seen.servers.push({ name: r.name, usable: ready && m.present });
      byName.set(m.name, seen);
    }
  }
  return [...byName.entries()].map(([name, { line, servers: serving }]): MemberView => {
    const rest = line.split(' · ').slice(1);
    const usable = serving.filter((s) => s.usable).map((s) => s.name);
    const status = usable.length ? 'Available' : 'No ready server has it';
    const where = usable.length ? `ready on ${usable.join(', ')}` : `listed by ${serving.map((s) => s.name).join(', ')}, none ready with it downloaded`;
    return { label: name, description: rest.join(' · ') || undefined, status, available: usable.length > 0, catalogModel: true, from: serving[0].name, tooltip: shortLine(`Model ${name}: ${where}. The scheduler binds this crew's agents only to a ready server that has it`), icon: 'chip' };
  });
}

export function membersOf(node: Extract<DetailNode, { kind: 'section' }>): DetailNode[] {
  if (node.section === 'tools') return toolGroupNodes(node);
  return MEMBERS[node.section](node.crew, node.details, node.catalog).map((view): DetailNode => ({ kind: 'member', crew: node.crew, view, scope: node.section }));
}

/** The nodes under Tools: each of the crew's MCP servers, then the bucket of tools no server of the crew lists. */
function toolGroupNodes(node: Extract<DetailNode, { kind: 'section' }>): DetailNode[] {
  const servers = node.details.mcpServers.map((server): DetailNode => ({ kind: 'toolServer', crew: node.crew, details: node.details, server }));
  const bucket: DetailNode[] = node.details.tools.some((t) => !t.server) ? [{ kind: 'toolBucket', crew: node.crew, details: node.details }] : [];
  return [...servers, ...bucket];
}

/** The tools the crew's agents use from one MCP server, known from the server's own status, so nothing is read to show them. */
export function toolsOfServer(node: Extract<DetailNode, { kind: 'toolServer' }>): DetailNode[] {
  return node.details.tools.filter((t) => t.server === node.server.name).map((t): DetailNode => ({ kind: 'member', crew: node.crew, view: toolView(t), scope: `server:${node.server.name}` }));
}

/** The tools no server of the crew lists, with where the gateway's catalog says each comes from; a catalog that cannot be read is said. */
export function bucketTools(node: Extract<DetailNode, { kind: 'toolBucket' }>, catalog: ToolCatalog): DetailNode[] {
  const tools = node.details.tools.filter((t) => !t.server).map((t): DetailNode => ({ kind: 'member', crew: node.crew, view: toolView(t, catalog), scope: 'other-tools' }));
  if (!catalog.unreadable) return tools;
  return [{ kind: 'member', crew: node.crew, view: { label: 'Tool catalog unavailable', description: undefined, tooltip: shortLine(catalog.unreadable), icon: 'info' } }, ...tools];
}

/** How many tools a server has among the crew's agents, for deciding whether it expands. */
const toolCount = (node: Extract<DetailNode, { kind: 'toolServer' }>): number => node.details.tools.filter((t) => t.server === node.server.name).length;

/** How an MCP server stands in a word or two: Ready, Not ready, or Missing when an agent names one that does not exist. */
export function serverWords(s: McpServerInfo): string {
  if (!s.object) return 'Missing';
  return s.ready ? 'Ready' : 'Not ready';
}

/** An MCP server under Tools: its name and whether it is ready; it expands to its tools, and a click opens its page. */
export function toolServerItem(node: Extract<DetailNode, { kind: 'toolServer' }>): vscode.TreeItem {
  const view = serverView(node.crew, node.server);
  const item = new vscode.TreeItem(view.label, toolCount(node) ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None);
  item.id = `toolServer:${node.crew.namespace}/${node.crew.name}:${node.server.name}`;
  item.description = serverWords(node.server);
  item.tooltip = shortLine(`${view.label}: ${item.description}`);
  item.iconPath = new vscode.ThemeIcon(view.icon, view.color ? new vscode.ThemeColor(view.color) : undefined);
  item.contextValue = memberContext(view);
  if (view.ref ?? view.missing) item.command = { command: 'crewforge.openObjectPage', title: 'Open', arguments: [{ kind: 'member', crew: node.crew, view }] };
  return item;
}

/** The tools no server of the crew lists: it expands after one bounded read of the gateway's catalog. */
export function toolBucketItem(node: Extract<DetailNode, { kind: 'toolBucket' }>): vscode.TreeItem {
  const item = new vscode.TreeItem('Other tools', vscode.TreeItemCollapsibleState.Collapsed);
  item.id = `toolBucket:${node.crew.namespace}/${node.crew.name}`;
  item.description = 'no server of this crew';
  item.tooltip = 'Tools the agents enable that no MCP server of this crew lists';
  item.iconPath = new vscode.ThemeIcon('warning', new vscode.ThemeColor('list.warningForeground'));
  return item;
}

/** What changed in the deployed crew's fitness scenarios, in a few words. */
function changedWords(d: CrewDetails): string {
  return d.scenarioChanges ? changesWords(d.scenarioChanges) : 'scenarios differ';
}

/** A group row's status in a word or two; a count is left to the group's page and its children. */
function sectionSummary(section: Section, d: CrewDetails): string | undefined {
  if (section === 'agents') return d.agents.every((a) => a.ready) ? 'Ready' : 'Not all ready';
  if (section === 'fitness') return d.scenariosChanged ? `Changed since deploy: ${changedWords(d)}` : undefined;
  return undefined;
}

export function sectionItem(node: Extract<DetailNode, { kind: 'section' }>): vscode.TreeItem {
  const info = GROUPS[node.section];
  const { label, icon, rule } = info;
  const empty = !hasRows(node.section, node.details);
  const item = new vscode.TreeItem(label, empty ? vscode.TreeItemCollapsibleState.None : vscode.TreeItemCollapsibleState.Collapsed);
  item.id = `section:${node.crew.namespace}/${node.crew.name}:${node.section}`;
  item.description = empty ? emptyLine(info) : sectionSummary(node.section, node.details);
  item.tooltip = rowTip(rule);
  item.iconPath = new vscode.ThemeIcon(icon);
  item.contextValue = `crewSection-${node.section}`;
  return item;
}

/** A deployed fitness scenario, which runs as deployed. */
export function scenarioView(s: DeployedScenario): MemberView {
  return {
    label: s.name,
    description: 'scenario',
    status: 'scenario',
    tooltip: rowTip(`Scenario ${s.name}: runs use this deployed script, not the workspace source.`),
    icon: 'beaker',
    scenario: s,
  };
}

/** A fitness suite or run, which can be paused, resumed, or stopped while it runs. */
export function fitnessRunView(r: Related): MemberView {
  const view = relatedView(r);
  const kind = r.kind === 'CrewFitnessSuite' ? 'CrewFitnessSuite' : 'CrewFitness';
  return r.object ? { ...view, run: toRun(kind, r.object) } : view;
}

/** The suffix of a run's context value: the controls that apply to it now. */
function runContext(run: FitnessRun): string {
  const can = runControls(run, { suspend: true, cancel: true });
  return `-run${can.pause ? '-pause' : ''}${can.resume ? '-resume' : ''}${can.stop ? '-stop' : ''}`;
}

/** The context value of a leaf: a live object, a shared one, a fitness run, a scenario, or a tool; none for a fact without an object. */
export function memberContext(view: MemberView): string | undefined {
  if (view.tool) return 'tool';
  if (view.scenario) return 'liveScenario';
  if (view.run) return `liveObject${runContext(view.run)}`;
  if (view.missing) return `liveObject-missing:${view.missing.kind}`;
  if (!view.ref) return undefined;
  return `${view.shared ? 'liveObject-shared' : 'liveObject'}:${view.ref.kind}`;
}

/** What a leaf without an object is: a tool, a scenario, an available model, or a fact. */
export function leafKind(view: MemberView): string {
  if (view.tool) return 'tool';
  if (view.available || view.catalogModel) return 'model';
  return view.scenario ? 'scenario' : 'fact';
}

/** A leaf's id: its crew, where it sits, what it is, and its name, so VS Code keeps the tree's expansion and selection across a refresh. */
export function memberId(node: Extract<DetailNode, { kind: 'member' }>): string {
  const { view, crew, scope } = node;
  const what = view.ref?.kind ?? leafKind(view);
  const space = view.ref?.namespace ?? view.missing?.namespace ?? '';
  return `member:${crew.namespace}/${crew.name}:${scope ?? ''}:${what}:${space}:${view.from ?? ''}:${view.label}`;
}

export function memberItem(node: Extract<DetailNode, { kind: 'member' }>): vscode.TreeItem {
  const { view } = node;
  const item = new vscode.TreeItem(view.label, vscode.TreeItemCollapsibleState.None);
  item.id = memberId(node);
  item.description = view.status;
  item.tooltip = rowTip(view.tooltip);
  item.iconPath = new vscode.ThemeIcon(view.icon, view.color ? new vscode.ThemeColor(view.color) : undefined);
  item.contextValue = memberContext(view);
  if (view.tool) item.command = { command: 'crewforge.showToolDetails', title: 'Show Tool Details', arguments: [node] };
  else if (view.scenario) item.command = { command: 'crewforge.showDeployedScenario', title: 'Show Scenario', arguments: [node] };
  else if (view.ref ?? view.missing) item.command = { command: 'crewforge.openObjectPage', title: 'Open', arguments: [node] };
  return item;
}

/** The short status of a related object: Missing, Shared, or whether it is ready when that is known. */
function relatedStatus(r: Related, ready: boolean | undefined, shared: boolean): string | undefined {
  if (!r.object) return 'Missing';
  if (shared) return 'Shared';
  if (ready === undefined) return undefined;
  return ready ? 'Ready' : 'Not ready';
}

/** A word with its first letter capitalized. */
const sentenceCase = (word: string): string => word.charAt(0).toUpperCase() + word.slice(1);

/** The name a related object shows: the crew's own drop the "<crew>-" prefix; a shared one keeps the name others know it by. */
function relatedLabel(r: Related, crew?: string): string {
  return crew && r.sharedBy === undefined ? shortName(crew, r.name, r.object?.metadata.annotations) : r.name;
}

/** A related object: its facts, marked shared with its owner when it is not the crew's own; a missing one warns. */
export function relatedView(r: Related, crew?: string): MemberView {
  const facts = factsOf(r);
  const shared = r.sharedBy !== undefined;
  const state = facts.ready === undefined ? {} : readyIcon(facts.ready);
  const icon = r.object ? { icon: facts.icon, ...state } : { icon: 'warning', color: 'list.warningForeground' };
  return {
    label: relatedLabel(r, crew),
    description: [...new Set([shared ? `${r.kind} · ${SHARED}` : r.kind, facts.description])].filter(Boolean).join(' · '),
    status: relatedStatus(r, facts.ready, shared),
    tooltip: lines(`${r.kind} ${r.namespace ? r.namespace + '/' : ''}${r.name}`, `Why it is listed: ${r.reason}`, ...facts.lines, shared && sharedLine(r.sharedBy as string)),
    ...icon,
    ref: r.object ? { kind: r.kind, name: r.name, namespace: r.namespace ?? '' } : undefined,
    missing: r.object ? undefined : { kind: r.kind, name: r.name, namespace: r.namespace ?? '' },
    shared,
  };
}

const ref = (crew: CrewSummary, kind: string, name: string): ObjectRef => ({ kind, name, namespace: crew.namespace });
/** The mark of a ready thing, and of one that is not ready yet: crews, agents, MCP servers. */
export const readyIcon = (ready?: boolean): Pick<MemberView, 'icon' | 'color'> =>
  ready ? { icon: 'pass-filled', color: 'testing.iconPassed' } : { icon: 'circle-large-outline', color: 'list.warningForeground' };

/** The short name a per-crew object shows under its crew. */
function shortOf(crew: CrewSummary, name: string, object?: { metadata?: { annotations?: Record<string, string> } }): string {
  return shortName(crew.name, name, object?.metadata?.annotations);
}

/** A tooltip that names the object by its full Kubernetes name when the row shows a shorter one. */
function withFullName(tooltip: string, crew: CrewSummary, name: string, object?: { metadata?: { annotations?: Record<string, string> } }): string {
  return shortOf(crew, name, object) === name ? tooltip : `${tooltip}\nKubernetes name: ${name}`;
}

export function agentView(crew: CrewSummary, a: AgentInfo): MemberView {
  const state = a.ready ? 'ready' : (a.phase ?? 'not ready');
  const shownState = a.ready ? '' : ` · ${state}`;
  return {
    label: shortOf(crew, a.name, a.object),
    description: `${agentLine(a)}${shownState}`,
    status: a.ready ? 'Ready' : sentenceCase(state),
    tooltip: withFullName(agentTooltip(a, state), crew, a.name, a.object),
    ...readyIcon(a.ready),
    ref: ref(crew, 'Agent', a.name),
  };
}

export function promptView(crew: CrewSummary, m: PromptModuleInfo): MemberView {
  const users = usersText(m);
  if (!m.object) {
    return { label: m.name, status: 'Missing', description: `missing · ${users}`, tooltip: missingPromptTooltip(m, 'does not exist'), icon: 'warning', color: 'list.warningForeground', missing: ref(crew, 'PromptModule', m.name) };
  }
  return {
    label: shortOf(crew, m.name, m.object),
    description: promptLine(m),
    tooltip: withFullName(promptTooltip(m, m.shared && 'Agents outside this crew compose it too.'), crew, m.name, m.object),
    icon: m.form === 'ADL' ? 'symbol-structure' : 'symbol-text',
    ref: ref(crew, 'PromptModule', m.name),
  };
}

export function skillView(crew: CrewSummary, s: SkillInfo): MemberView {
  return {
    label: shortName(crew.name, s.name),
    description: `order ${s.order}${s.ready === false ? ' · not ready' : ''}`,
    status: s.ready === false ? 'Not ready' : undefined,
    tooltip: lines(`Skill ${s.name}`, `Order: ${s.order}`, s.description),
    icon: s.ready === false ? 'warning' : 'mortar-board',
    ref: ref(crew, 'Skill', s.name),
  };
}

/** "ready" or "not ready"; undefined when readiness is not known. */
function readyWord(ready: boolean | undefined): string | undefined {
  if (ready === undefined) return undefined;
  return ready ? 'ready' : 'not ready';
}

export function serverView(crew: CrewSummary, s: McpServerInfo): MemberView {
  if (!s.object) return { label: shortName(crew.name, s.name), status: 'Missing', description: 'missing', tooltip: `MCPServer ${s.name}: ${s.reason}.`, icon: 'warning', color: 'list.warningForeground', missing: ref(crew, 'MCPServer', s.name) };
  const tools = s.toolCount === undefined ? undefined : `${s.toolCount} tools`;
  const state = readyWord(s.ready);
  return {
    label: shortOf(crew, s.name, s.object),
    description: [state, tools].filter(Boolean).join(' · ') || undefined,
    status: s.ready === undefined ? undefined : serverWords(s),
    tooltip: lines(`MCPServer ${s.name}`, `Why it is listed: ${s.reason}`, state && `State: ${state}`, tools),
    ...readyIcon(s.ready),
    ref: ref(crew, 'MCPServer', s.name),
  };
}

/** A tool: the server it comes from, what it does, who enables it, and its inputs; a catalog that cannot be read is said on the item. */
export function toolView(t: ToolInfo, catalog?: ToolCatalog): MemberView {
  const { server } = toolOrigin(t, catalog);
  const from = server ? `from ${server}` : 'no server offers it';
  const unreadable = catalog?.unreadable ? 'catalog unreadable' : undefined;
  const warn = server ? {} : { color: 'list.warningForeground' };
  return {
    label: t.name,
    description: [from, t.agents.join(', '), unreadable].filter(Boolean).join(' · '),
    status: server ? undefined : 'No server',
    tooltip: toolTooltip(t, catalog),
    icon: server ? 'wrench' : 'warning',
    ...warn,
    tool: { info: t, catalog },
  };
}

function toolTooltip(t: ToolInfo, catalog?: ToolCatalog): string {
  const { server, description, schema } = toolOrigin(t, catalog);
  return lines(
    `Tool ${t.name}`,
    server ? `From: MCPServer ${server}` : 'No MCP server of this crew lists it.',
    description,
    `Enabled by: ${t.agents.join(', ')}`,
    schema && `Inputs: ${parameters(schema) || 'none'}`,
    catalog?.unreadable && `Cannot read the gateway's tool catalog: ${catalog.unreadable}`,
  );
}

/** A deployment fact; a Flux fact opens the Flux object, every other fact the Crew whose labels it came from. */
export function factView(crew: CrewSummary, f: ProvenanceFact): MemberView {
  const target = f.flux ? { kind: f.flux.kind, name: f.flux.name, namespace: f.flux.namespace } : ref(crew, 'Crew', crew.name);
  return { label: f.label, description: f.value, status: f.value, tooltip: lines(`${f.label}: ${f.value}`, 'A fact about how the crew was deployed, read from the labels and annotations CrewForge, Helm, and Flux put on it.'), icon: f.flux ? 'git-merge' : 'tag', ref: target };
}
