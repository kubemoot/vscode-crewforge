import * as vscode from 'vscode';
import {
  CONTROLLER_ROLE,
  controlConversation,
  ControlError,
  reportControl,
  eraseConversation,
  type EraseOptions,
  erasureLines,
  erasureSummary,
  MAX_REASON,
  reasonProblem,
  type ConversationErasure,
} from '../discussion/controls';
import type { ControlAction } from '../discussion/gatewayPath';
import type { KubeTransport } from '../k8s/request';
import { confirmModal } from '../views/confirm';
import { showWarningText } from '../views/notify';

/** What a person can do to a conversation on the crew, beyond what they ask in it. */
export type ConversationActionId = ControlAction | 'erase';

const ACTIONS: ReadonlySet<string> = new Set(['stop', 'pause', 'resume', 'erase']);

/** Whether a value from the page names an action; the page is not trusted. */
export function isConversationAction(value: unknown): value is ConversationActionId {
  return typeof value === 'string' && ACTIONS.has(value);
}

/** The conversation an action is for: the gateway's id, and the name a person knows it by. */
export interface ConversationTarget {
  conversationId: string;
  title: string;
}

/** The crews a conversation has discussions with: one, unless a Moot's conversation went on with others. */
export type CrewsOf = (conversationId: string) => string[];

/**
 * Stops, pauses, resumes or deletes a conversation on the crews that hold it, through the door. The
 * gateway lets the owner act without a reason; anyone else needs the
 * `kubemoot-conversation-controller` role and says why. CrewForge cannot tell who owns a
 * conversation, so it asks without a reason first, and asks the person for one only when
 * the gateway says one is needed.
 */
export class ConversationActions {
  constructor(
    private readonly client: KubeTransport,
    private readonly namespace: string,
    private readonly crew: string,
    /** The crews that hold a conversation: the door keeps each crew's discussions apart, so a conversation that went on with other crews is acted on at each. */
    private readonly crewsOf: CrewsOf = () => [crew],
  ) {}

  private crewsFor(target: ConversationTarget): string[] {
    const crews = this.crewsOf(target.conversationId);
    return crews.length > 0 ? crews : [this.crew];
  }

  /** Runs `action` on the conversation; a failure is thrown for the caller to show. True when the crew took it, false when the person declined. */
  async run(action: ConversationActionId, target: ConversationTarget): Promise<boolean> {
    return action === 'erase' ? this.erase(target) : this.control(action, target);
  }

  private async control(action: ControlAction, target: ConversationTarget): Promise<boolean> {
    const reason: { value?: string } = {};
    return this.eachCrew(target, `${action} "${target.title}"`, (crew, outcome) => this.controlAt(crew, action, target, reason, outcome));
  }

  /**
   * Runs an action at each crew that holds the conversation. A crew that declines to go on ends it
   * (false); otherwise the action stands when any crew took it, and a failure at another crew is said.
   */
  private async eachCrew(target: ConversationTarget, what: string, at: (crew: string, outcome: Outcome) => Promise<boolean>): Promise<boolean> {
    const crews = this.crewsFor(target);
    const outcome = new Outcome(crews.length, what);
    for (const crew of crews) {
      if (!(await at(crew, outcome))) return false;
    }
    return outcome.settle();
  }

  /** Sends the control to one crew, asking for a reason once if the door wants one. False when the person declines to give it. */
  private async controlAt(crew: string, action: ControlAction, target: ConversationTarget, reason: { value?: string }, outcome: Outcome): Promise<boolean> {
    for (;;) {
      try {
        const sent = await controlConversation(this.client, this.namespace, crew, target.conversationId, action, reason.value);
        const report = reportControl(action, target.title, sent);
        void (report.warn ? showWarningText(report.text) : vscode.window.showInformationMessage(report.text));
        outcome.took();
        return true;
      } catch (err) {
        if (!needsReason(err) || reason.value !== undefined) return outcome.failed(err);
        reason.value = await askReason(`${action} "${target.title}"`);
        if (reason.value === undefined) return false;
      }
    }
  }

  /**
   * Deletes the conversation from the crew after asking, then shows what was removed and
   * what cannot be. A conversation that is still running is deleted only when the person
   * chooses Stop and delete.
   */
  private async erase(target: ConversationTarget): Promise<boolean> {
    const sure = await confirmModal(
      `Delete "${target.title}" from the crew?`,
      'Delete from crew',
      "This removes the conversation from every place the crew keeps it: its history, the agents' messages, workspace, scheduled reminders and learned memory facts. The copy on this computer stays. This cannot be undone.",
    );
    if (!sure) return false;
    const asked: EraseOptions = {};
    return this.eachCrew(target, `delete "${target.title}"`, (crew, outcome) => this.eraseAt(crew, asked, target, outcome));
  }

  /** Deletes the conversation at one crew, settling what stands in the way by asking. False when the person declines. */
  private async eraseAt(crew: string, asked: EraseOptions, target: ConversationTarget, outcome: Outcome): Promise<boolean> {
    for (;;) {
      try {
        showErasure(await eraseConversation(this.client, this.namespace, crew, target.conversationId, asked));
        outcome.took();
        return true;
      } catch (err) {
        if (isOtherCrewsAnswer(err)) return outcome.failed(err);
        let go: boolean;
        try {
          go = await this.resolve(err, asked, target);
        } catch (error_) {
          return outcome.failed(error_);
        }
        if (!go) return false;
      }
    }
  }

  /**
   * Settles what stands in the way of a delete by asking: a reason, then whether to stop a
   * running discussion. False when the person declines or the failure is something else to throw.
   */
  private async resolve(err: unknown, asked: EraseOptions, target: ConversationTarget): Promise<boolean> {
    if (needsReason(err) && asked.reason === undefined) {
      asked.reason = await askReason(`delete "${target.title}"`);
      return asked.reason !== undefined;
    }
    if (err instanceof ControlError && err.running && !asked.force) {
      asked.force = await confirmModal(`"${target.title}" is still running.`, 'Stop and delete', 'The crew stops it first, then the conversation is deleted.');
      return asked.force;
    }
    throw err;
  }
}

/**
 * What came of an action on each crew that holds the conversation. A crew that has none of it (404)
 * or nothing running to act on (409, other than a delete that needs a stop) is passed over while another took the action; when none did, the first
 * failure that is not such an answer, else the first one, is thrown.
 */
class Outcome {
  private taken = 0;
  private first?: unknown;
  private firstReal?: unknown;

  constructor(
    private readonly crews: number,
    /** What was asked, for the line that says a crew failed it: `stop "Which routes?"`. */
    private readonly what: string,
  ) {}

  took(): void {
    this.taken += 1;
  }

  /** Remembers a failure; true, so the caller goes on to the next crew. */
  failed(err: unknown): boolean {
    this.first ??= err;
    if (!isOtherCrewsAnswer(err)) this.firstReal ??= err;
    return true;
  }

  /**
   * True when a crew took the action, after saying so when another crew failed it for a reason that
   * is not "it has none of it"; throws when none did. A single crew's answer is thrown as it came.
   */
  settle(): boolean {
    if (this.taken > 0) {
      if (this.firstReal !== undefined) void showWarningText(`The ${this.what} did not finish at every crew: ${errorMessage(this.firstReal)}`);
      return true;
    }
    throw (this.crews === 1 ? this.first : (this.firstReal ?? this.first)) ?? new Error('No crew took the action.');
  }
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** A crew's answer that it has no such conversation or nothing running to act on: not a failure while another crew took the action. */
function isOtherCrewsAnswer(err: unknown): boolean {
  return err instanceof ControlError && (err.status === 404 || (err.status === 409 && !err.running));
}

function needsReason(err: unknown): boolean {
  return err instanceof ControlError && err.needsReason;
}

/** Asks why the person acts on another caller's conversation; undefined when they cancel. The gateway audits it. */
export async function askReason(what: string): Promise<string | undefined> {
  const reason = await vscode.window.showInputBox({
    title: `Reason to ${what}`,
    prompt: `This is another caller's conversation, and acting on it needs the ${CONTROLLER_ROLE} role and a reason (1 to ${MAX_REASON} characters). The crew records the reason in its audit log.`,
    validateInput: reasonProblem,
  });
  return reason?.trim() || undefined;
}

/** Tells the person what a delete removed, store by store, and what it cannot remove. */
function showErasure(report: ConversationErasure): void {
  void vscode.window.showInformationMessage(erasureSummary(report), { modal: true, detail: erasureLines(report).join('\n') });
}
