import type { KubeTransport } from '../k8s/request';
import { conversationsPath } from './gatewayPath';

/** One conversation of a person with the Moot, as its door lists it. A conversation may span crews. */
export interface MootConversation {
  conversationId: string;
  question?: string;
  startedAt: string;
  lastTurnAt: string;
  turns: number;
  /** The crews whose discussions answered it, in the order they first did. */
  crews: string[];
}

function isConversation(c: unknown): c is Record<string, unknown> & { conversationId: string } {
  return typeof c === 'object' && c !== null && typeof (c as { conversationId?: unknown }).conversationId === 'string' && (c as { conversationId: string }).conversationId !== '';
}

const text = (v: unknown): string => (typeof v === 'string' ? v : '');

/** Reads the door's answer into conversations, leaving out what is not one. */
export function parseMootConversations(body: string): MootConversation[] {
  const list = (JSON.parse(body) as { conversations?: unknown }).conversations;
  if (!Array.isArray(list)) return [];
  return list.filter(isConversation).map((c) => ({
    conversationId: c.conversationId,
    ...(typeof c.question === 'string' && c.question ? { question: c.question } : {}),
    startedAt: text(c.startedAt),
    lastTurnAt: text(c.lastTurnAt),
    turns: typeof c.turns === 'number' ? c.turns : 0,
    crews: Array.isArray(c.crews) ? c.crews.filter((n): n is string => typeof n === 'string' && n !== '') : [],
  }));
}

/**
 * The caller's conversations with the Moot's crews, from its door. Undefined when the door cannot
 * say (a door of one crew, which has no such list, a door that is away, a refusal): the chat then
 * goes by its own saved conversations.
 */
export async function listMootConversations(client: KubeTransport, limit?: number): Promise<MootConversation[] | undefined> {
  try {
    return parseMootConversations(await client.request('GET', conversationsPath(limit)));
  } catch {
    return undefined;
  }
}
