/**
 * A conversation with one crew, saved as CrewForge's DiscussionJournal plus where the
 * crew lives and the gateway's ids, so a saved conversation can be continued.
 */
export interface Conversation {
  id: string;
  crewName: string;
  title: string;
  startedAt: string;
  messages: ChatMessage[];
  signals: ChatSignal[];
  context: string;
  namespace: string;
  /** The gateway's conversation id, sent with every later message. */
  conversationId?: string;
  /** The discussion thread behind each turn, in order. */
  threadIds: string[];
}

export interface ChatMessage {
  role: 'user' | 'assistant' | 'system';
  content: string;
  timestamp: string;
  agentName?: string;
  /**
   * On the message that ends a turn: milliseconds from the question to it. Conversations
   * saved before durations were kept have none.
   */
  durationMs?: number;
  /**
   * On the message that ends a turn: what went wrong in it, one plain line each, such as
   * an agent that failed or a turn that was stopped. Absent when nothing did.
   */
  problems?: string[];
  /** On the message that ends a turn: the discussion thread behind it, for the dashboard. */
  threadId?: string;
  /** On the message that ends a turn: each agent that took part and what its card said last. */
  agents?: AgentNote[];
}

/** One agent's part in a turn, as its card said when the turn ended. */
export interface AgentNote {
  agent: string;
  text: string;
  /** The agent failed or could not run. */
  problem: boolean;
}

export interface ChatSignal {
  type: string;
  agentName: string;
  timestamp: string;
  data?: Record<string, unknown>;
}

/** What a list of saved conversations shows. */
export interface ConversationMeta {
  id: string;
  title: string;
  startedAt: string;
  crewName: string;
  namespace: string;
  context: string;
  /** The gateway's id for the conversation, once a question has reached it. */
  conversationId?: string;
  /** The crews the Moot's door says answered it, when it was asked; a conversation may span crews. Never saved. */
  crews?: string[];
}

export function newConversation(context: string, namespace: string, crewName: string, now = new Date()): Conversation {
  return {
    id: now.toISOString().replaceAll(/[:.]/g, '-'),
    crewName,
    title: 'New conversation',
    startedAt: now.toISOString(),
    messages: [],
    signals: [],
    context,
    namespace,
    threadIds: [],
  };
}

/** A conversation's title is its first question, cut to a line's length. */
export function titleFrom(question: string): string {
  const oneLine = question.replaceAll(/\s+/g, ' ').trim();
  return oneLine.length > 80 ? `${oneLine.slice(0, 79)}...` : oneLine || 'Untitled';
}

/**
 * The question behind message `index`: the message itself when it is a question, else
 * the nearest question before it. Undefined when there is none.
 */
export function questionFor(messages: ChatMessage[], index: number): string | undefined {
  for (let i = Math.min(index, messages.length - 1); i >= 0; i--) {
    if (messages[i].role === 'user') return messages[i].content;
  }
  return undefined;
}

/** A message's agent notes, as far as a saved file holds well-formed ones: never anything else. */
export function agentsOf(m: ChatMessage): AgentNote[] {
  if (!Array.isArray(m.agents)) return [];
  return m.agents.filter((a): a is AgentNote => typeof a?.agent === 'string' && typeof a.text === 'string').map((a) => ({ agent: a.agent, text: a.text, problem: a.problem === true }));
}

/** A message's problems, as far as a saved file holds a list of lines: never anything else. */
export function problemsOf(m: ChatMessage): string[] {
  return Array.isArray(m.problems) ? m.problems.filter((p): p is string => typeof p === 'string') : [];
}

export function metaOf(c: Conversation): ConversationMeta {
  return { id: c.id, title: c.title, startedAt: c.startedAt, crewName: c.crewName, namespace: c.namespace, context: c.context, ...(c.conversationId ? { conversationId: c.conversationId } : {}) };
}
