import { objectOf, text } from './values';

/** What one model server counted for an agent's prompts: tokens come only from the server's own usage report. */
export interface ModelTokens {
  name: string;
  lastPromptTokens?: number;
  avgPromptTokens?: number;
  samples?: number;
}

/** The size of what one agent sends with every call, as the agent reported it in the Crew status. */
export interface AgentContext {
  agent: string;
  promptChars?: number;
  toolChars?: number;
  tools?: number;
  models: ModelTokens[];
}

/** The crew's context cost: the totals and each agent that reported; an agent without a report is absent from `agents`. */
export interface CrewContext {
  promptChars?: number;
  toolChars?: number;
  /** status.context.reportingAgents: how many agents the sums cover. */
  reportingAgents?: number;
  agents: AgentContext[];
}

const count = (value: unknown): number | undefined => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined);

function toModel(value: unknown): ModelTokens | undefined {
  const m = objectOf(value);
  const name = text(m.name);
  return name ? { name, lastPromptTokens: count(m.lastPromptTokens), avgPromptTokens: count(m.avgPromptTokens), samples: count(m.samples) } : undefined;
}

function toAgentContext(value: unknown): AgentContext | undefined {
  const agent = objectOf(value);
  const name = text(agent.name);
  if (!name || typeof agent.context !== 'object' || agent.context === null) return undefined;
  const c = objectOf(agent.context);
  const models = Array.isArray(c.models) ? c.models.map(toModel).filter((m): m is ModelTokens => m !== undefined) : [];
  return { agent: name, promptChars: count(c.promptChars), toolChars: count(c.toolChars), tools: count(c.tools), models };
}

/**
 * Reads status.context and status.agents[].context of a Crew. Nothing when no agent
 * reported and the status carries no total: the operator then has no figures to show.
 */
export function contextOf(status: { context?: unknown; agents?: unknown } | undefined): CrewContext | undefined {
  const total = objectOf(status?.context);
  const agents = Array.isArray(status?.agents) ? status.agents.map(toAgentContext).filter((a): a is AgentContext => a !== undefined) : [];
  const promptChars = count(total.promptChars);
  const toolChars = count(total.toolChars);
  const reportingAgents = count(total.reportingAgents);
  if (agents.length === 0 && promptChars === undefined && toolChars === undefined && reportingAgents === undefined) return undefined;
  return { promptChars, toolChars, reportingAgents, agents };
}

const NUMBER = new Intl.NumberFormat('en-US');

/** "12,345 chars", or "no report yet" for a figure the agent did not report. */
export function charsText(value: number | undefined): string {
  return value === undefined ? 'no report yet' : `${NUMBER.format(value)} chars`;
}

/** "1,200", or "no report yet" for a figure the model server did not count. */
export function tokensText(value: number | undefined): string {
  return value === undefined ? 'no report yet' : NUMBER.format(value);
}
