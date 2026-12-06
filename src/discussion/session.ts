import type { KubeTransport } from '../k8s/request';
import { titleFrom, type ChatMessage, type ChatSignal, type Conversation } from '../store/conversation';
import { agentProblems, cardText } from './cardText';
import { ask, DEFAULT_TIMING, streamTurn, type TurnEnd, type TurnTiming } from './client';
import { initialTurn, reduce, type TurnState } from './reducer';
import { acceleratorOf, type DiscussionEvent } from './types';
import { STOPPED_NOTICE } from './stopped';

/** What a chat panel renders. */
export interface SessionView {
  conversation: Conversation;
  turn?: TurnState;
  busy: boolean;
}

/**
 * One conversation with one crew: sends each question, folds the stream into the turn,
 * appends the answer, and saves after every turn. Knows nothing about VS Code.
 */
export class ChatSession {
  private turn?: TurnState;
  private controller?: AbortController;
  /** The conversation was deleted: nothing more is asked, renamed, or saved. */
  private removed = false;

  constructor(
    private readonly client: KubeTransport,
    private conversation: Conversation,
    private readonly save: (c: Conversation) => Promise<void>,
    private readonly onChange: (view: SessionView) => void,
    private readonly timing: TurnTiming = DEFAULT_TIMING,
    /** The crew each question goes to. Left out, a conversation goes on with the crew it began with; a Moot's conversation may go on with another. */
    private readonly crew?: string,
  ) {}

  get view(): SessionView {
    return { conversation: this.conversation, turn: this.turn, busy: this.controller !== undefined };
  }

  get busy(): boolean {
    return this.controller !== undefined;
  }

  /** Replaces the conversation shown, when no turn is running. */
  load(conversation: Conversation): void {
    if (this.busy) return;
    this.conversation = conversation;
    this.removed = false;
    this.emit();
  }

  /**
   * Names the conversation and saves it. Not while a turn runs, since the turn saves the
   * conversation too; a blank name is ignored.
   */
  async rename(title: string): Promise<void> {
    const name = title.trim();
    if (!name || this.busy || this.removed) return;
    this.conversation.title = name;
    await this.save(this.conversation);
    this.emit();
  }

  /**
   * Deletes the conversation with `remove`, when no turn runs, and ends the session:
   * later questions and renames do nothing, so nothing saves the conversation again.
   * Reports false when a turn is running; a failed `remove` leaves the session as it was.
   */
  async remove(remove: (c: Conversation) => Promise<void>): Promise<boolean> {
    if (this.busy) return false;
    this.removed = true;
    try {
      await remove(this.conversation);
    } catch (err) {
      this.removed = false;
      throw err;
    }
    return true;
  }

  /** Stops the running turn; what arrived so far is kept and saved. */
  stop(): void {
    this.controller?.abort();
  }

  async send(text: string): Promise<void> {
    const question = text.trim();
    if (!question || this.busy || this.removed) return;
    const c = this.conversation;
    if (c.messages.length === 0) c.title = titleFrom(question);
    c.messages.push({ role: 'user', content: question, timestamp: now() });
    const startedAt = Date.now();
    this.turn = initialTurn(startedAt);
    this.controller = new AbortController();
    this.emit();

    const { end, reached } = await this.runTurn(question, this.controller.signal);
    // A question the crew never took (refused at the door, no connection) leaves nothing to keep: a conversation with no answer is not saved.
    await this.finish(end, startedAt, reached || keepsConversation(c));
  }

  /** Asks the crew and follows its answer; how the turn ended, and whether the crew took the question. */
  private async runTurn(question: string, signal: AbortSignal): Promise<{ end: TurnEnd; reached: boolean }> {
    const c = this.conversation;
    let reached = false;
    try {
      const crew = this.crew ?? c.crewName;
      const queued = await ask(this.client, c.namespace, crew, question, c.conversationId ?? '', signal);
      reached = true;
      c.conversationId = queued.conversationId;
      return { end: await streamTurn(this.client, c.namespace, crew, queued, (e) => this.onEvent(e), signal, this.timing), reached };
    } catch (err) {
      return { end: signal.aborted ? { kind: 'aborted' } : { kind: 'error', message: err instanceof Error ? err.message : String(err) }, reached };
    }
  }

  private onEvent(e: DiscussionEvent): void {
    if (!this.turn) return;
    this.turn = reduce(this.turn, e);
    if (e.type === 'thread_found' && e.threadId) this.conversation.threadIds.push(e.threadId);
    const signal = toSignal(e);
    if (signal) this.conversation.signals.push(signal);
    this.emit();
  }

  private async finish(end: TurnEnd, startedAt: number, keep = true): Promise<void> {
    const c = this.conversation;
    const { synthesis, notice, ended } = endOfTurn(this.turn, end, startedAt);
    if (synthesis) c.messages.push({ role: 'assistant', content: synthesis, agentName: 'Crew', ...ended });
    if (notice) c.messages.push({ role: 'system', content: notice, ...ended });
    // Saved before the turn ends on screen, so the refreshed conversation list includes it.
    try {
      if (keep) await this.save(c);
    } catch {
      // A failed save must not lose the answer on screen; the next turn saves again.
    }
    this.turn = undefined;
    this.controller = undefined;
    this.emit();
  }

  private emit(): void {
    this.onChange(this.view);
  }
}

/** What a finished turn adds to the conversation: its answer, the notice that stands where there is none, and what ends the turn. */
function endOfTurn(turn: TurnState | undefined, end: TurnEnd, startedAt: number) {
  // A turn the person stopped has no answer, and nothing went wrong in it: the agents were told to abandon the work.
  const stopped = turn?.stopped === true;
  const synthesis = stopped ? undefined : turn?.synthesis;
  const answered = Boolean(synthesis);
  const problems = stopped ? [] : [...agentProblems(turn?.cards ?? []), ...endProblems(end, answered)];
  const ended = { timestamp: now(), durationMs: Date.now() - startedAt, ...(problems.length > 0 ? { problems } : {}), ...turnRecord(turn, !stopped) };
  return { synthesis, notice: stopped ? STOPPED_NOTICE : noticeFor(end, answered, problems), ended };
}

/** Whether a conversation is worth saving though this turn never reached the crew: it already has an id or an answer. */
function keepsConversation(c: Conversation): boolean {
  return Boolean(c.conversationId) || c.messages.some((m) => m.role === 'assistant');
}

/** A notice with what the crew reported, when it reported anything. */
function withReported(notice: string, problems: string[]): string {
  return problems.length ? `${notice} What the crew reported: ${problems.join('; ')}.` : notice;
}

/** The line shown when a turn ends without a normal answer, or undefined when it has one. */
export function noticeFor(end: TurnEnd, answered: boolean, problems: string[] = []): string | undefined {
  switch (end.kind) {
    case 'done':
      return answered ? undefined : withReported('The crew finished without an answer.', problems);
    case 'aborted':
      return answered ? undefined : 'Stopped.';
    default:
      return answered ? undefined : end.message;
  }
}

/**
 * How a turn that has an answer ended short, when it did: stopped, timed out, or ended by
 * an error. A turn without an answer says so in its notice instead.
 */
export function endProblems(end: TurnEnd, answered: boolean): string[] {
  if (!answered || end.kind === 'done') return [];
  return [end.kind === 'aborted' ? 'You stopped the turn, so the answer may be incomplete.' : end.message];
}

/** What the message ending a turn keeps of it: its thread, and each agent's last card. */
export function turnRecord(turn?: TurnState, withAgents = true): Pick<ChatMessage, 'threadId' | 'agents'> {
  const agents = (withAgents ? (turn?.cards ?? []) : []).map((card) => {
    const { text, problem } = cardText(card);
    return { agent: card.agent, text, problem };
  });
  return { ...(turn?.threadId ? { threadId: turn.threadId } : {}), ...(agents.length ? { agents } : {}) };
}

function toSignal(e: DiscussionEvent): ChatSignal | undefined {
  if (e.type === 'phase') {
    return { type: e.status || 'phase', agentName: e.agent || '', timestamp: now(), data: compact({ accelerator: acceleratorOf(e), signal: e.signal, stoodAside: e.stood_aside }) };
  }
  if (e.type === 'finding') {
    return { type: e.signal || 'finding', agentName: e.agent || '', timestamp: now(), data: compact({ summary: e.summary }) };
  }
  return undefined;
}

function compact(data: Record<string, unknown>): Record<string, unknown> | undefined {
  const entries = Object.entries(data).filter(([, v]) => v !== undefined);
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

function now(): string {
  return new Date().toISOString();
}
