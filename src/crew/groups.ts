import type { CrewDetails } from './details';

/** The groups a crew's objects are shown in, in both trees and on the crew dashboard, in this order. */
export const GROUP_ORDER = ['agents', 'prompts', 'skills', 'models', 'rag', 'mcp', 'tools', 'policies', 'archetypes', 'notifications', 'recruitments', 'fitness', 'deployment'] as const;

export type Group = (typeof GROUP_ORDER)[number];

/**
 * The groups of a crew in either tree: the MCP Servers group is not one of them, since MCP servers are one kind of
 * tool and are listed in Tools, in a crew source (where they are added) as in a live crew.
 */
export const LIVE_ORDER: readonly Group[] = GROUP_ORDER.filter((g) => g !== 'mcp');

export interface GroupInfo {
  label: string;
  icon: string;
  /** What the group holds and how an object comes to be in it, for the group's tooltip. */
  rule: string;
  /** The group's line when it holds nothing, where that means more than "none". */
  empty?: string;
}

/** A group's line when it holds nothing. */
export function emptyLine(info: GroupInfo): string {
  return info.empty ?? 'none';
}

export const GROUPS: Record<Group, GroupInfo> = {
  agents: { label: 'Agents', icon: 'organization', rule: 'Agents labeled kubemoot.ai/crew with this crew.' },
  prompts: { label: 'Prompts', icon: 'note', rule: "PromptModules the agents name in spec.promptRefs, in the order the operator composes them." },
  skills: { label: 'Skills', icon: 'mortar-board', rule: 'Skills labeled kubemoot.ai/crew with this crew.' },
  models: {
    label: 'Models',
    icon: 'chip',
    rule: "Models in the crew's Moot, which the scheduler binds its agents to instead of the cluster's model catalog, then the ModelServers they run on (the crew's Moot, then kubemoot). A crew with no Models of its own, as kubectl kmoot create scaffolds it, selects from the catalog by the needs its CrewSchedulingPolicy states (Edit Scheduling Needs in Crew Sources): the ModelServers in the crew's Moot and kubemoot are listed, each with the models it offers.",
    empty: "the cluster's model catalog",
  },
  rag: { label: 'RAG Sources', icon: 'book', rule: "RAGSources the agents or skills name (or were matched to by keyword) and the crew's own, then the EmbeddingModels they embed with." },
  mcp: {
    label: 'MCP Servers',
    icon: 'server-process',
    rule: "MCPServers the agents or skills name, installed with the crew, or registered with its gateway; then the Moot's MCPGateways and the quality policies, catalogs, and reports they use.",
  },
  tools: { label: 'Tools', icon: 'tools', rule: "What the crew's agents can use. MCP servers are one kind of tool; each lists the MCP tools the agents use from it." },
  policies: { label: 'Policies', icon: 'law', rule: "The CrewSchedulingPolicy the crew names in spec.schedulingPolicyRef, with the crews that share it. A crew that names none uses its CrewArchetype's scheduling, else the install's default." },
  archetypes: {
    label: 'Archetypes',
    icon: 'workflow',
    rule: "The MootArchetype its Moot runs on, then the CrewArchetype the crew runs on (its roles, phases and signals), as the operator resolved them (status.archetype), else as the Crew and the Moot name them (spec.archetype).",
  },
  notifications: { label: 'Notifications', icon: 'bell', rule: "NotificationSinks in the crew's Moot that fire for its agents." },
  recruitments: {
    label: 'Recruitments',
    icon: 'live-share',
    rule: 'The Recruitments of the crew: each request for help it made (a seat at its table, or a sub-crew), with the phase the operator reached and whether its conversation ended. The operator makes them; CrewForge only shows them.',
  },
  fitness: {
    label: 'Fitness',
    icon: 'beaker',
    rule: 'The fitness scenarios deployed with the crew (its ConfigMaps labeled kubemoot.ai/fitness-kind=scenarios), which runs from here always use, then the CrewFitnessSuites and CrewFitness runs whose crewRef names the crew.',
  },
  deployment: { label: 'Deployment', icon: 'package', rule: "How the crew was deployed, and the operator's defaults it runs with." },
};

/**
 * The group each Kubemoot kind is shown in, in the crew tree and the crew dashboard. Every kind has one: a kind added to Kubemoot
 * without a group fails the test that reads the CRD fixture. A Moot and the Crew itself are in Deployment: the Moot the crew runs in
 * and the Crew whose labels say how it was deployed.
 */
export const KIND_GROUP: Record<string, Group> = {
  Agent: 'agents',
  PromptModule: 'prompts',
  Skill: 'skills',
  Model: 'models',
  ModelServer: 'models',
  EmbeddingModel: 'rag',
  RerankModel: 'rag',
  RAGSource: 'rag',
  MCPServer: 'mcp',
  MCPGateway: 'mcp',
  MCPQualityPolicy: 'mcp',
  MCPCatalog: 'mcp',
  MCPServerReport: 'mcp',
  CrewSchedulingPolicy: 'policies',
  MootArchetype: 'archetypes',
  CrewArchetype: 'archetypes',
  NotificationSink: 'notifications',
  Recruitment: 'recruitments',
  CrewFitness: 'fitness',
  CrewFitnessSuite: 'fitness',
  Moot: 'deployment',
  Crew: 'deployment',
  BusAccess: 'deployment',
  KubemootConfig: 'deployment',
};

/** Objects that are not the crew's own are marked so; a tooltip says who owns them. */
export const SHARED = 'shared';

/** The tooltip line of a shared object: who owns it, and that CrewForge only shows it. */
export function sharedLine(owner: string): string {
  return `Shared: owned by ${owner}. CrewForge shows it read-only.`;
}

/** How many objects a live crew has in each group; the deployment group always has its channel. */
export const COUNTS: Record<Group, (d: CrewDetails) => number> = {
  agents: (d) => d.agents.length,
  prompts: (d) => d.promptModules.length,
  skills: (d) => d.skills.length,
  models: (d) => d.related.models.length,
  rag: (d) => d.related.rag.length,
  mcp: (d) => d.mcpServers.length + d.related.mcp.length,
  tools: (d) => d.tools.length,
  policies: (d) => d.related.policies.length,
  archetypes: (d) => d.related.archetypes.length,
  notifications: (d) => d.related.notifications.length,
  recruitments: (d) => d.related.recruitments.length,
  fitness: (d) => (d.scenarios?.length ?? 0) + d.related.fitness.length,
  deployment: () => 1,
};

/** Whether the tree has rows to show under a group: its count, and for Tools also the MCP servers it expands into. The page shows the count alone. */
export function hasRows(group: Group, d: CrewDetails): boolean {
  return COUNTS[group](d) > 0 || (group === 'tools' && d.mcpServers.length > 0);
}

/** One group and how many objects it holds, as the crew dashboard lists them. */
export interface GroupCount {
  group: Group;
  count: number;
}

/** Every group of a live crew with its count, in order. */
export function liveCounts(d: CrewDetails): GroupCount[] {
  return LIVE_ORDER.map((group) => ({ group, count: COUNTS[group](d) }));
}

/** True for the name of a group. */
export function isGroup(value: unknown): value is Group {
  return typeof value === 'string' && (GROUP_ORDER as readonly string[]).includes(value);
}
