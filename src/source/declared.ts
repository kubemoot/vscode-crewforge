import { agentLine, agentTooltip, byName, lines, missingPromptTooltip, promptLine, promptTooltip, text, usersText } from '../crew/describe';
import { promptModulesOf, serverRefs, toAgent, toolsOf, toPromptModule, toSkill, type AgentInfo, type PromptModuleInfo } from '../crew/details';
import { sharedLine } from '../crew/groups';
import { factsOf } from '../crew/kindFacts';
import { strings } from '../crew/values';
import { relatedOf, type Obj as RelatedObj, type Related } from '../crew/related';
import { fitnessScenarioName, isFitness, suiteScriptRefs } from '../fitness/fitness';
import { scenarioLine, type Located } from './locate';
import { scriptForm, scriptName } from './scripts';
import { crewOf, isKubemoot, type Manifest } from './manifests';

/** The groups a crew source's declarations appear in, in tree order. */
export type DeclaredSection = 'agents' | 'prompts' | 'skills' | 'models' | 'rag' | 'tools' | 'policies' | 'archetypes' | 'notifications' | 'fitness';

/** One thing a source declares, ready to show, and where it starts in its file. */
export interface DeclaredItem {
  label: string;
  description?: string;
  /** The short status the tree row shows (Missing, Shared); the rest of the account is on the object's page. */
  status?: string;
  tooltip: string;
  icon: string;
  /** A warning color for something named but not declared. */
  warn?: boolean;
  file?: string;
  line: number;
  /** For a fitness scenario: what kind it is, so it can be run, renamed, or deleted. */
  scenario?: ScenarioRef;
  /** For an object the source declares: its kind and name, so it can be removed from the source. */
  object?: { kind: string; name: string };
}

/**
 * A fitness scenario and where it lives: a script of a CrewFitnessSuite, a CrewFitness of
 * its own, or a loose `.adl` or `.md` script in a fitness folder.
 */
export interface ScenarioRef {
  kind: 'suite-script' | 'fitness' | 'script-file';
  /** The scenario's name: its testRef, or the script file's name without extension. */
  name: string;
  /** The suite (or CrewFitness) that holds it. */
  owner?: string;
  file: string;
}

export interface Declarations {
  crew?: DeclaredItem;
  sections: { section: DeclaredSection; items: DeclaredItem[] }[];
}

type Obj = Manifest & { spec?: Record<string, unknown> };


/**
 * What a crew source declares, read from its rendered objects: the Crew, its Agents
 * (role, capabilities), the PromptModules they compose (ADL or prose), Skills, MCP
 * servers (listed under Tools with the tools the agents enable), and fitness scenarios. `fitness` holds the fitness definitions found beside
 * the chart as well as the rendered ones; `readText` finds each scenario's line.
 */
export async function declarationsOf(located: Located[], fitness: Located[], readText: (file: string) => Promise<string>, scripts: string[] = []): Promise<Declarations> {
  const where = new Map(located.map((l) => [l.manifest, l]));
  const at = (m?: Manifest): Pick<DeclaredItem, 'file' | 'line'> => {
    const l = m && where.get(m);
    return { file: l?.file, line: l?.line ?? 0 };
  };
  const declared = (m: Manifest) => ({ ...at(m), object: { kind: m.kind, name: m.metadata.name } });
  const ofKind = (kind: string) => locatedOfKind(located, kind).map((l) => l.manifest as Obj);
  const crew = crewOf(located.map((l) => l.manifest));
  const agents = ofKind('Agent').map(toAgent).sort(byName);
  const skills = ofKind('Skill').map(toSkill).sort((a, b) => a.order - b.order || byName(a, b));
  const related = sourceRelated(located, crew, agents.map((a) => a.object as Obj), skills.map((s) => s.object as Obj));
  const relatedItems = (r: Related[]) => r.map((x) => relatedItem(x, declared));
  const withRest = (group: Related[], kinds: string[]) => [...group, ...declaredButUnnamed(located, kinds, group)];
  return {
    crew: crew && { label: crew.metadata.name, description: 'Crew', tooltip: lines(`Crew ${crew.metadata.name}`, text((crew as Obj).spec?.description)), icon: 'organization', ...at(crew) },
    sections: [
      { section: 'agents', items: agents.map((a) => ({ ...agentItem(a), ...declared(a.object) })) },
      { section: 'prompts', items: promptsOf(agents, ofKind('PromptModule')).map((m) => ({ ...promptItem(m), ...(m.object ? declared(m.object) : at()) })) },
      { section: 'skills', items: skills.map((s) => ({ label: s.name, description: `order ${s.order}`, tooltip: lines(`Skill ${s.name}`, `Order: ${s.order}`, s.description), icon: 'mortar-board', ...declared(s.object) })) },
      { section: 'models', items: relatedItems(withRest(related.models, ['ModelServer'])) },
      { section: 'rag', items: relatedItems(related.rag) },
      { section: 'tools', items: [...serversOf([...agents.map((a) => a.object as Obj), ...skills.map((s) => s.object as Obj)], ofKind('MCPServer'), declared), ...relatedItems(related.mcp), ...toolItems(agents, at)] },
      { section: 'policies', items: relatedItems(withRest(related.policies, ['CrewSchedulingPolicy'])) },
      { section: 'archetypes', items: relatedItems(withRest(related.archetypes, ['MootArchetype', 'CrewArchetype'])) },
      { section: 'notifications', items: relatedItems(related.notifications) },
      { section: 'fitness', items: [...(await scenariosOf(fitness, readText)), ...scripts.map(scriptItem)] },
    ],
  };
}

/** Kinds that are cluster infrastructure: a source names them but Kubemoot or the cluster's owner installs them. */
const INSTALLED_ELSEWHERE = new Set(['ModelServer', 'MootArchetype', 'CrewArchetype', 'KubemootConfig']);

/** The objects a source relates to its crew, found among what it renders; everything it renders is its own. */
function sourceRelated(located: Located[], crew: Manifest | undefined, agents: Obj[], skills: Obj[]) {
  const pool = new Map<string, RelatedObj[]>();
  for (const l of located.filter((x) => isKubemoot(x.manifest))) pool.set(l.manifest.kind, [...(pool.get(l.manifest.kind) ?? []), l.manifest as RelatedObj]);
  const name = crew?.metadata.name ?? '';
  // A render places every object in the namespace it renders for, the Crew too.
  const namespace = crew?.metadata.namespace ?? '';
  const servers = (pool.get('MCPServer') ?? []).map((m) => m.metadata.name);
  const missing = (kind: string) => (INSTALLED_ELSEWHERE.has(kind) ? 'installed outside this source' : 'not in this source');
  return relatedOf({ crew: name, crewObject: crew as RelatedObj | undefined, namespace, agents, skills, servers, pool, own: () => true, missing });
}

/**
 * The objects of these kinds a source declares that nothing in it names: a scheduling policy no Crew names (a policy names no
 * crew, so any number of crews share one), an archetype or a ModelServer no object refers to. A source lists everything it
 * declares, so each can be opened and read, with its YAML.
 */
function declaredButUnnamed(located: Located[], kinds: string[], listed: Related[]): Related[] {
  const have = new Set(listed.map((r) => `${r.kind}/${r.name}`));
  return kinds
    .flatMap((kind) => locatedOfKind(located, kind))
    .filter((l) => !have.has(`${l.manifest.kind}/${l.manifest.metadata.name}`))
    .map((l) => ({ kind: l.manifest.kind, name: l.manifest.metadata.name, namespace: l.manifest.metadata.namespace, object: l.manifest as RelatedObj, reason: 'declared in this source; no object of the crew names it' }));
}

/** A related object as the source tree shows it: declared here (opens at its line), or named and installed elsewhere. */
function relatedItem(r: Related, declared: (m: Manifest) => Pick<DeclaredItem, 'file' | 'line' | 'object'>): DeclaredItem {
  const facts = factsOf(r);
  const head = `${r.kind} ${r.name}`;
  if (!r.object) {
    const shared = r.sharedBy !== undefined;
    return {
      label: r.name,
      description: `${r.kind} · ${shared ? 'shared, installed elsewhere' : 'not in this source'}`,
      tooltip: lines(head, `Why it is listed: ${r.reason}`, shared && sharedLine(r.sharedBy as string)),
      icon: shared ? 'globe' : 'warning',
      warn: !shared,
      status: shared ? 'Shared' : 'Missing',
      line: 0,
    };
  }
  return { label: r.name, description: [r.kind, facts.description].filter(Boolean).join(' · '), tooltip: lines(head, `Why it is listed: ${r.reason}`, ...facts.lines), icon: facts.icon, ...declared(r.object) };
}

/** The tools the agents enable, each opening the first agent that enables it. */
function toolItems(agents: AgentInfo[], at: (m?: Manifest) => Pick<DeclaredItem, 'file' | 'line'>): DeclaredItem[] {
  return toolsOf(agents.map((a) => a.object as Obj)).map((t) => ({
    label: t.name,
    description: t.agents.join(', '),
    tooltip: lines(`Tool ${t.name}`, `Enabled by: ${t.agents.join(', ')}`, 'Which MCP server offers it shows once the crew is deployed, under Tools in Moots.'),
    icon: 'wrench',
    ...at(agents.find((a) => a.name === t.agents[0])?.object),
  }));
}

function agentItem(a: AgentInfo): Omit<DeclaredItem, 'line'> {
  return {
    label: a.name,
    description: agentLine(a),
    tooltip: agentTooltip(a),
    icon: 'person',
  };
}

/** The PromptModules the agents compose, in composition order, then any the source declares that no agent composes. */
function promptsOf(agents: AgentInfo[], modules: Obj[]): PromptModuleInfo[] {
  const composed = promptModulesOf(agents, modules);
  const named = new Set(composed.map((m) => m.name));
  const unused = modules.filter((m) => !named.has(m.metadata.name)).map((m) => toPromptModule(m.metadata.name, [], m));
  return [...composed, ...unused];
}

function promptItem(m: PromptModuleInfo): Omit<DeclaredItem, 'line'> {
  if (!m.object) {
    return { label: m.name, description: `not in this source · ${usersText(m)}`, tooltip: missingPromptTooltip(m, 'this source does not declare it'), icon: 'warning', status: 'Missing', warn: true };
  }
  return { label: m.name, description: promptLine(m), tooltip: promptTooltip(m), icon: m.form === 'ADL' ? 'symbol-structure' : 'symbol-text' };
}

/** The MCPServers the source declares, then those its agents or skills name that it does not. */
function serversOf(members: Obj[], servers: Obj[], at: (m: Manifest) => Pick<DeclaredItem, 'file' | 'line' | 'object'>): DeclaredItem[] {
  const named = new Set(members.flatMap(serverRefs));
  const declared = servers.map((s): DeclaredItem => {
    const reason = named.has(s.metadata.name) ? 'declared here, named by an agent or skill' : 'declared here';
    return { label: s.metadata.name, description: reason, tooltip: `MCPServer ${s.metadata.name}: ${reason}`, icon: 'server-process', ...at(s) };
  });
  const have = new Set(servers.map((s) => s.metadata.name));
  const elsewhere = [...named].filter((n) => !have.has(n)).map((n): DeclaredItem => ({ label: n, description: 'named, installed elsewhere', tooltip: `MCPServer ${n} is named by an agent or skill; this source does not install it.`, icon: 'server-process', status: 'Installed elsewhere', line: 0 }));
  return [...declared, ...elsewhere].sort((a, b) => a.label.localeCompare(b.label));
}

/** Each scenario of each fitness definition: a suite's scripts by testRef, or a CrewFitness itself. */
async function scenariosOf(fitness: Located[], readText: (file: string) => Promise<string>): Promise<DeclaredItem[]> {
  const items = await Promise.all(fitness.filter((l) => isFitness(l.manifest)).map((l) => scenariosIn(l, readText)));
  return items.flat();
}

async function scenariosIn(l: Located, readText: (file: string) => Promise<string>): Promise<DeclaredItem[]> {
  const m = l.manifest as Obj;
  const refs = suiteScriptRefs(m);
  if (m.kind !== 'CrewFitnessSuite' || refs.length === 0) {
    const scenario: ScenarioRef | undefined = l.file ? { kind: 'fitness', name: fitnessScenarioName(m), owner: m.metadata.name, file: l.file } : undefined;
    return [{ label: m.metadata.name, description: m.kind, tooltip: `${m.kind} ${m.metadata.name}`, icon: 'beaker', file: l.file, line: l.line, scenario }];
  }
  const body = l.file ? await readText(l.file).catch(() => '') : '';
  return refs.map((ref) => ({
    label: ref,
    description: `suite ${m.metadata.name}`,
    tooltip: lines(`Scenario ${ref} of CrewFitnessSuite ${m.metadata.name}`, text(m.spec?.description)),
    icon: 'beaker',
    file: l.file,
    line: scenarioLine(body, l.line, ref),
    scenario: l.file ? { kind: 'suite-script', name: ref, owner: m.metadata.name, file: l.file } : undefined,
  }));
}

/** A loose fitness script, `<name>.adl` (ADL) or `<name>.md` (prose), in a fitness folder. */
function scriptItem(file: string): DeclaredItem {
  const name = scriptName(file);
  const form = scriptForm(file);
  return { label: name, description: `${form} script`, tooltip: `Fitness script ${file}`, icon: 'beaker', file, line: 0, scenario: { kind: 'script-file', name, file } };
}

/** The Kubemoot objects of one kind among located ones. */
function locatedOfKind(located: Located[], kind: string): Located[] {
  return located.filter((l) => l.manifest.kind === kind && isKubemoot(l.manifest));
}

/** Where an agent is defined, then the PromptModules it composes in the order the operator composes them, for jumping from a chat to its source. */
export function agentPrompts(located: Located[], agent: string): Located[] {
  const agentObject = locatedOfKind(located, 'Agent').find((l) => l.manifest.metadata.name === agent);
  if (!agentObject) return [];
  const refs = strings((agentObject.manifest as Obj).spec?.promptRefs);
  const modules = locatedOfKind(located, 'PromptModule').filter((l) => refs.includes(l.manifest.metadata.name));
  return [agentObject, ...modules.sort((a, b) => orderOf(a) - orderOf(b) || a.manifest.metadata.name.localeCompare(b.manifest.metadata.name))];
}

const orderOf = (l: Located): number => toPromptModule(l.manifest.metadata.name, [], l.manifest as Obj).order;

/** Each agent a source declares, with where it and its PromptModules are defined. */
export function agentSourceMap(located: Located[]): Map<string, Located[]> {
  const agents = locatedOfKind(located, 'Agent').map((l) => l.manifest.metadata.name);
  return new Map(agents.map((name) => [name, agentPrompts(located, name)]));
}
