import { listMoots } from '../k8s/moot';
import { IDENTITY_DOCS, IDENTITY_DOCS_TITLE } from '../identity/docs';
import { openTokenSetting } from '../settingsLink';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as vscode from 'vscode';
import { dashboardUrl, streamTimeoutMs, type Connection } from '../connection';
import { unreachable, type CrewAvailability } from '../discussion/availability';
import { DEFAULT_TIMING } from '../discussion/client';
import { ConversationEvents, type ConversationNews } from '../discussion/events';
import { listMootConversations } from '../discussion/mootConversations';
import { isActive, readConversationStates, waitingTurn, type ConversationStatus, type RemoteState } from '../discussion/remoteState';
import { ChatSession, type SessionView } from '../discussion/session';
import type { IdentityView } from '../identity/crewIdentity';
import { KubeError, type KubeTransport } from '../k8s/request';
import { titleOf } from '../crew/displayName';
import type { CrewSummary } from '../k8s/crews';
import { newConversation, questionFor, type Conversation, type ConversationMeta } from '../store/conversation';
import type { ConversationStore } from '../store/conversations';
import { exportAsMarkdown, exportFileName } from '../store/export';
import { crewAbout } from '../views/treeModel';
import type { HostMessage, WebviewMessage } from '../webview/protocol';
import { CHAT, CHAT_TEXT } from '../definitions';
import { escapeHtml, htmlAttribute, iconAttrs, iconButton, iconTitle, icons, tipAttrs } from '../webview/render';
import { ConversationActions, isConversationAction, type ConversationTarget } from './conversationActions';
import { messageText, type PanelState } from './panelState';
import { tabIcon } from './tabIcon';
import type { Located } from '../source/locate';
import { errorText } from '../views/errors';
import { showError } from '../views/notify';
import { trimEnd } from '../text';
import { said } from '../views/said';

/** How often a conversation in flight on the crew is read again, and how often the listed ones are, and how many listed ones are read. */
const STATE_READ_MS = 4000;
const STATE_REFRESH_MS = 15_000;
const STATE_READS = 20;

/** What a chat can link to in the workspace. */
export interface ChatLinks {
  /**
   * Where each of the crew's agents is defined: its Agent, then the PromptModules it
   * composes. Empty when no workspace source renders the crew.
   */
  agentSources(crew: CrewSummary): Promise<Map<string, Located[]>>;
  /** Whether the crew can take a question now, read from the cluster; the page blocks sending when it cannot. */
  availability?(crew: CrewSummary): Promise<CrewAvailability>;
  /** The crew as the cluster describes it now, so the page's agent count follows an Add Agent or a redeploy; undefined when it cannot be read. */
  crewNow?(crew: CrewSummary): Promise<CrewSummary | undefined>;
}

/** How often an open, visible chat reads its crew's availability again. */
export const AVAILABILITY_MS = 15_000;

/** A chat with one crew. One panel per context, namespace and crew. */
export class ChatPanel {
  private static readonly panels = new Map<string, ChatPanel>();
  private static activePanel?: ChatPanel;

  private readonly session: ChatSession;

  static show(extensionUri: vscode.Uri, connection: Connection, crew: CrewSummary, store: ConversationStore, conversation?: Conversation, links?: ChatLinks): ChatPanel {
    const existing = ChatPanel.find(connection.context, crew);
    if (existing) {
      existing.panel.reveal();
      if (conversation) existing.session.load(conversation);
      return existing;
    }
    const key = panelKey(connection.context, crew);
    const panel = new ChatPanel(extensionUri, connection, crew, store, conversation, key);
    if (links) panel.follow(links);
    ChatPanel.panels.set(key, panel);
    return panel;
  }

  /** The open chat with a crew in a context, if there is one. */
  /** After a rename: every open Ask tab takes the name `titleFor` gives its crew, in its tab and its page. */
  static retitleAll(titleFor: (crew: CrewSummary) => string): void {
    for (const p of ChatPanel.panels.values()) p.retitle(titleFor(p.crew));
  }

  private shownTitle?: string;

  private retitle(title: string): void {
    this.shownTitle = title;
    this.panel.title = `Ask ${title}`;
    void this.post(this.session.view);
  }

  static find(context: string, crew: Pick<CrewSummary, 'namespace' | 'name'>): ChatPanel | undefined {
    return ChatPanel.panels.get(panelKey(context, crew));
  }

  /** The question of the turn running now in the chat with a crew, if one is. */
  static activeTurn(context: string, crew: Pick<CrewSummary, 'namespace' | 'name'>): string | undefined {
    const panel = ChatPanel.find(context, crew);
    if (!panel?.session.busy) return undefined;
    const messages = panel.session.view.conversation.messages;
    return questionFor(messages, messages.length - 1);
  }

  /** Every open chat and what its page shows. */
  static states(): PanelState[] {
    return [...ChatPanel.panels.values()].map((p) => ({ title: p.panel.title, ready: p.pageReady, shown: p.shownText, errors: [...p.pageErrors] }));
  }

  static get active(): ChatPanel | undefined {
    return ChatPanel.activePanel;
  }

  private readonly panel: vscode.WebviewPanel;
  private readonly gateway: KubeTransport & { close?: () => Promise<void> };
  private shownText?: string;
  private readonly pageErrors: string[] = [];
  private readonly actions: ConversationActions;
  private events?: ConversationEvents;
  /** The gateway's ids of the conversations the crew said have something new, until they are opened or asked in. */
  private readonly fresh = new Set<string>();
  /** Where each conversation stands on the crew, as its gateway's state read last said. */
  private readonly states = new Map<string, RemoteState>();
  /** How many questions are ahead of each conversation's waiting question, as the state read last said. */
  private readonly queued = new Map<string, number>();
  private statesReadAt = 0;
  private statesTimer?: ReturnType<typeof setTimeout>;

  private constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly connection: Connection,
    private crew: CrewSummary,
    private readonly store: ConversationStore,
    conversation: Conversation | undefined,
    private readonly key: string,
  ) {
    this.panel = vscode.window.createWebviewPanel('crewforge.chat', `Ask ${titleOf(crew)}`, vscode.ViewColumn.Active, {
      enableScripts: true,
      retainContextWhenHidden: true,
      localResourceRoots: [vscode.Uri.joinPath(extensionUri, 'dist'), vscode.Uri.joinPath(extensionUri, 'media')],
    });
    this.panel.iconPath = tabIcon(extensionUri);
    const timing = { ...DEFAULT_TIMING, maxMs: streamTimeoutMs() };
    // The discussion goes to the gateway over a port-forward, so it carries the caller's token.
    this.gateway = connection.gateway?.(crew.namespace, crew.name) ?? connection.client;
    this.session = new ChatSession(
      this.gateway,
      conversation ?? newConversation(connection.context, crew.namespace, crew.name),
      (c) => store.save(c),
      (view) => void this.post(view),
      timing,
      crew.name,
    );
    this.actions = new ConversationActions(this.gateway, crew.namespace, crew.name, (id) => this.crewsFor(id));
    // Only a gateway reached over a port-forward has the event stream; the API server's service proxy does not carry it.
    if (connection.gateway) this.followEvents();
    this.panel.webview.html = this.html();
    this.panel.webview.onDidReceiveMessage((m: WebviewMessage) => this.onMessage(m));
    this.panel.onDidChangeViewState(() => {
      if (this.panel.active) ChatPanel.activePanel = this;
      if (this.panel.visible) void this.readAvailability?.();
    });
    this.panel.onDidDispose(() => this.dispose());
    ChatPanel.activePanel = this;
  }

  /** Starts what the panel reads through its links: where each agent is defined, and the crew's availability. */
  private follow(links: ChatLinks): void {
    void this.loadSources(links);
    if (links.availability) this.followAvailability(links.availability.bind(links), links.crewNow?.bind(links));
  }

  /**
   * Reads the crew's availability now, then again while the panel is visible, when it
   * becomes visible, and after each turn. A read already under way is not started again.
   */
  private followAvailability(read: (crew: CrewSummary) => Promise<CrewAvailability>, crewNow?: (crew: CrewSummary) => Promise<CrewSummary | undefined>): void {
    let reading = false;
    this.readAvailability = async () => {
      if (reading) return;
      reading = true;
      try {
        this.availability = await read(this.crew);
      } catch (err) {
        this.availability = unreachable(err);
      } finally {
        reading = false;
      }
      this.crew = (await crewNow?.(this.crew).catch(() => undefined)) ?? this.crew;
      await this.post(this.session.view);
    };
    void this.readAvailability();
    this.availabilityTimer = setInterval(() => {
      if (this.panel.visible) void this.readAvailability?.();
    }, AVAILABILITY_MS);
  }

  /** Where each agent is defined, read once when the panel opens; the page links the agents found. */
  private async loadSources(links: ChatLinks): Promise<void> {
    try {
      this.agentSources = await links.agentSources(this.crew);
    } catch {
      this.agentSources = new Map();
    }
    await this.post(this.session.view);
  }

  /**
   * Asks the conversation's last question again, as a new turn, after a redeploy.
   * Reports false when there is none to ask, or a turn is running.
   */
  async reaskLast(): Promise<boolean> {
    const messages = this.session.view.conversation.messages;
    const question = questionFor(messages, messages.length - 1);
    if (!question || this.session.busy) return false;
    this.panel.reveal();
    await this.session.send(question);
    return true;
  }

  /** Saves the shown conversation as Markdown where the person chooses. */
  async export(): Promise<void> {
    const c = this.session.view.conversation;
    const target = await vscode.window.showSaveDialog({
      defaultUri: vscode.Uri.file(exportFileName(c)),
      filters: { Markdown: ['md'] },
    });
    if (!target) return;
    await fs.writeFile(target.fsPath, exportAsMarkdown(c), 'utf8');
    said(`Saved ${target.fsPath}`);
  }

  private async onMessage(m: WebviewMessage): Promise<void> {
    try {
      await this.handle(m);
    } catch (err) {
      void showError(err);
    }
  }

  /** Opens Edit Moot for the Moot that owns the crew's space, so the person who owns it can allow asking for a try-out; says so when there is none. */
  private async editMoot(): Promise<void> {
    const [moot] = await listMoots(this.connection.client, [this.crew.namespace]);
    if (!moot) {
      void vscode.window.showInformationMessage(`No Moot owns the space ${this.crew.namespace} on this cluster, so there is no Moot to edit.`);
      return;
    }
    await vscode.commands.executeCommand('crewforge.editMoot', { kind: 'namespace', group: { namespace: this.crew.namespace, moot: { name: moot.name } } });
  }

  private handle(m: WebviewMessage): Promise<unknown> {
    // The page is not trusted: a message of a type this panel does not know is ignored.
    const handler = this.handlers[m.type] as ((message: WebviewMessage) => unknown) | undefined;
    return Promise.resolve(handler?.(m));
  }

  /** What each message from the page does, by type. */
  private readonly handlers: { [K in WebviewMessage['type']]: (m: Extract<WebviewMessage, { type: K }>) => unknown } = {
    ready: () => this.onReady(),
    signIn: () => this.signIn(),
    openTokenSetting: () => openTokenSetting(),
    editMoot: () => this.editMoot(),
    openIdentityDocs: () => vscode.env.openExternal(vscode.Uri.parse(IDENTITY_DOCS)),
    shown: (m) => {
      this.shownText = messageText(m.text);
    },
    error: (m) => {
      this.pageErrors.push(messageText(m.message));
    },
    send: (m) => this.send(m.text),
    stop: () => this.session.stop(),
    new: () => this.session.load(newConversation(this.connection.context, this.crew.namespace, this.crew.name)),
    conversationAction: (m) => this.conversationAction(m.action, m.id),
    open: (m) => this.open(m.id),
    copy: () => vscode.env.clipboard.writeText(exportAsMarkdown(this.session.view.conversation)),
    copyMessage: (m) => this.copyMessage(m.index),
    reask: (m) => this.reask(m.index),
    export: () => this.export(),
    rename: () => this.rename(),
    delete: () => this.deleteConversation(),
    openAgentSource: (m) => this.openAgentSource(m.agent),
    openTurnInDashboard: (m) => this.openTurnInDashboard(m.index),
  };

  /** Opens the file where an agent is defined, or one of its PromptModules the developer picks. */
  private async openAgentSource(agent: unknown): Promise<void> {
    const places = typeof agent === 'string' ? this.agentSources.get(agent) : undefined;
    if (!places?.length) return;
    const choice = places.length === 1 ? places[0] : await pickPlace(String(agent), places);
    if (choice?.file) await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(choice.file), { selection: new vscode.Range(choice.line, 0, choice.line, 0) });
  }

  /** Opens the Moot of the turn message `index` ends, in the dashboard. */
  private async openTurnInDashboard(index: unknown): Promise<void> {
    const message = typeof index === 'number' ? this.session.view.conversation.messages[index] : undefined;
    const url = dashboardUrl();
    if (!url || typeof message?.threadId !== 'string') return;
    await vscode.env.openExternal(vscode.Uri.parse(dashboardThreadUrl(url, this.crew, message.threadId)));
  }

  /**
   * Puts text in the chat input for the person to finish and send. A page still loading
   * gets it once it says it is ready.
   */
  prefill(text: string): void {
    this.pendingPrefill = text;
    if (this.pageReady) void this.sendPrefill();
  }

  /** Reads whether the crew signs people in and whether this person has; a failed read leaves the page as it was. */
  private async readIdentity(): Promise<void> {
    const identity = this.connection.identity;
    if (!identity || this.disposed) return;
    try {
      this.identityView = await identity.view(this.crew.namespace, this.crew.name);
    } catch {
      return;
    }
    await this.post(this.session.view);
  }

  /** Signs the person in at the crew's identity provider, then shows that the question can be asked. */
  private async signIn(): Promise<void> {
    try {
      const identity = this.connection.identity;
      if (identity) {
        await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `Signing in for ${this.crew.name}: finish in your browser`, cancellable: true }, (_progress, token) => {
          const stop = new AbortController();
          token.onCancellationRequested(() => stop.abort());
          return identity.signIn(this.crew.namespace, this.crew.name, stop.signal);
        });
      }
    } finally {
      await this.readIdentity();
    }
  }

  private identityWatch?: { dispose(): unknown };

  private async onReady(): Promise<void> {
    this.identityWatch ??= this.connection.identity?.onDidChange(() => void this.readIdentity());
    void this.readIdentity();
    void this.readMootConversations();
    await this.post(this.session.view);
    this.pageReady = true;
    await this.sendPrefill();
  }

  private async sendPrefill(): Promise<void> {
    const text = this.pendingPrefill;
    if (text === undefined || this.disposed) return;
    this.pendingPrefill = undefined;
    const message: HostMessage = { type: 'prefill', text };
    await this.panel.webview.postMessage(message);
  }

  private async open(id: string): Promise<void> {
    await this.knownConversation(id);
    const c = await this.store.load({ context: this.connection.context, namespace: this.crew.namespace, crewName: this.crewOf(id), id });
    this.markSeen(c.conversationId);
    this.session.load(c);
  }

  /** Asks a question, which also clears the mark that the conversation has something new. */
  private async send(text: string): Promise<void> {
    this.markSeen(this.session.view.conversation.conversationId);
    await this.session.send(text);
  }

  private markSeen(conversationId: string | undefined): void {
    if (conversationId) this.fresh.delete(conversationId);
  }

  /**
   * Stops, pauses, resumes or deletes a conversation on the crew: the one shown, or the saved
   * conversation the list names. The page is not trusted, so an unknown action is ignored.
   */
  private async conversationAction(action: unknown, id: unknown): Promise<void> {
    if (!isConversationAction(action)) return;
    const target = await this.targetOf(typeof id === 'string' ? id : undefined);
    if (!target) {
      void vscode.window.showInformationMessage('This conversation has not reached the crew yet. Ask the crew something first.');
      return;
    }
    const acted = await this.actions.run(action, target);
    this.markSeen(target.conversationId);
    if (acted) await this.readStates([target.conversationId]);
    await this.post(this.session.view);
  }

  /**
   * Reads where conversations stand from the crew's gateway, so the menus offer what the crew
   * says: Stop and Pause for a conversation running elsewhere, Cancel for a question still in
   * the queue. A conversation it cannot read keeps no state, and the page goes by its own turn.
   */
  private async readStates(ids: string[]): Promise<void> {
    this.statesReadAt = Date.now();
    const read = await Promise.all(ids.map(async (id) => [id, await readConversationStates(this.gateway, this.crew.namespace, this.crewsFor(id), id)] as const));
    if (this.disposed) return;
    let changed = false;
    for (const [id, status] of read) changed = this.record(id, status) || changed;
    if (changed) void this.post(this.session.view);
    this.keepReading();
  }

  /** Remembers what a read said about one conversation. True when that differs from before. */
  private record(id: string, status: ConversationStatus | undefined): boolean {
    const before = `${this.states.get(id) ?? ''}|${this.queued.get(id) ?? ''}`;
    if (status) this.states.set(id, status.state);
    else this.states.delete(id);
    const waiting = waitingTurn(status);
    if (waiting) this.queued.set(id, Math.max((waiting.queuePosition ?? 1) - 1, 0));
    else this.queued.delete(id);
    return before !== `${this.states.get(id) ?? ''}|${this.queued.get(id) ?? ''}`;
  }

  /** The conversations to read now: the one shown and each listed one the crew last said was in flight, else every listed one once in a while. */
  private idsToRead(everything: boolean): string[] {
    const ids = new Set<string>();
    const shown = this.session.view.conversation.conversationId;
    if (shown) ids.add(shown);
    for (const h of this.history.slice(0, STATE_READS)) {
      if (h.conversationId && (everything || isActive(this.states.get(h.conversationId)))) ids.add(h.conversationId);
    }
    return [...ids];
  }

  /** Reads the crew's state when a post finds it stale: every listed conversation between turns, and the shown one while its question has not been picked up, since it may wait in the crew's queue. */
  private readStatesFor(view: SessionView): void {
    const age = Date.now() - this.statesReadAt;
    if (!view.busy && age > STATE_REFRESH_MS) void this.readStates(this.idsToRead(true));
    const waiting = view.busy && view.turn && !view.turn.threadId ? view.conversation.conversationId : undefined;
    if (waiting && age > STATE_READ_MS) void this.readStates([waiting]);
  }

  /** Reads again in a few seconds while anything is queued, running or paused, and stops when nothing is. */
  private keepReading(): void {
    clearTimeout(this.statesTimer);
    if (this.disposed || ![...this.states.values()].some((s) => isActive(s))) return;
    this.statesTimer = setTimeout(() => void this.readStates(this.idsToRead(false)), STATE_READ_MS);
  }

  /** The gateway's conversation behind the one shown, or behind the saved conversation `id`. */
  private async targetOf(id: string | undefined): Promise<ConversationTarget | undefined> {
    const shown = this.session.view.conversation;
    if (id) await this.knownConversation(id);
    const c = id && id !== shown.id ? await this.store.load({ context: this.connection.context, namespace: this.crew.namespace, crewName: this.crewOf(id), id }) : shown;
    return c.conversationId ? { conversationId: c.conversationId, title: c.title } : undefined;
  }

  /** Listens for the crew's conversation events for as long as the panel is open. */
  private followEvents(): void {
    this.events = new ConversationEvents(
      this.gateway,
      this.crew.namespace,
      this.crew.name,
      (news) => void this.onNews(news),
      (err) => this.eventsEnded(err),
    );
    void this.events.start();
  }

  /**
   * The crew says a conversation has something new: marks it in the list and, when it is the
   * one shown and no turn runs, reads it again from the store. News of the conversation a
   * running turn is streaming is that turn's own answer and is not marked.
   */
  private async onNews(news: ConversationNews): Promise<void> {
    if (this.disposed) return;
    const shown = this.session.view.conversation;
    const own = shown.conversationId === news.conversationId;
    if (own && this.session.busy) return;
    this.fresh.add(news.conversationId);
    if (own) await this.reloadShown(shown.id);
    await this.post(this.session.view);
    void this.readMootConversations();
  }

  private async reloadShown(id: string): Promise<void> {
    try {
      this.session.load(await this.store.load({ context: this.connection.context, namespace: this.crew.namespace, crewName: this.crewOf(id), id }));
    } catch {
      // Not saved yet: what is on screen is all there is.
    }
  }

  /** The event stream ended for good. A gateway without it (404) is an older one and stays quiet; anything else is said once. */
  private eventsEnded(err: unknown): void {
    if (err instanceof KubeError && err.status === 404) return;
    this.stoppedListening = errorText(err);
    void this.post(this.session.view);
  }

  private async copyMessage(index: number): Promise<void> {
    const message = this.session.view.conversation.messages[index];
    if (message) await vscode.env.clipboard.writeText(message.content);
  }

  private async reask(index: number): Promise<void> {
    const question = questionFor(this.session.view.conversation.messages, index);
    if (question) await this.session.send(question);
  }

  /** Asks for a new name for the conversation; its first question stays the name until then. */
  private async rename(): Promise<void> {
    const title = await vscode.window.showInputBox({
      title: 'Rename conversation',
      value: this.session.view.conversation.title,
      validateInput: (value) => (value.trim() ? undefined : 'Enter a name.'),
    });
    if (title) await this.session.rename(title);
  }

  /**
   * Deletes the conversation from this computer after asking; the tab stays and shows the
   * next conversation. Not while a turn runs: stopping it saves the conversation again. A
   * failed delete leaves the conversation shown and is reported like any other failed action.
   */
  private async deleteConversation(): Promise<void> {
    const choice = await vscode.window.showWarningMessage(
      'Delete this conversation?',
      { modal: true, detail: `"${this.session.view.conversation.title}" is removed from this computer. The crew is not changed.` },
      DELETE,
    );
    if (choice !== DELETE) return;
    if (await this.session.remove((c) => this.store.remove(c))) await this.showAfterDelete();
    else void vscode.window.showInformationMessage('Stop the turn before deleting the conversation.');
  }

  /** After a conversation is deleted from this computer, only its view goes: the newest one left is shown, or the empty ask page when none is. */
  private async showAfterDelete(): Promise<void> {
    const left = await this.savedConversations();
    // The store lists newest first; the order is stated here too, since which one comes next depends on it.
    const newest = [...left].sort((a, b) => b.startedAt.localeCompare(a.startedAt))[0];
    if (newest) await this.open(newest.id);
    else this.session.load(newConversation(this.connection.context, this.crew.namespace, this.crew.name));
  }

  /** How the crew's door knows who is asking, once read; undefined when there is no way to read it. */
  private identityView?: IdentityView;
  private history: ConversationMeta[] = [];
  /** Whose conversations the list holds: this crew's, or, behind a Moot's door, every crew of the namespace. */
  private scope: 'crew' | 'moot' = 'crew';
  /** The crews the Moot's door says answered each conversation, by the gateway's id. */
  private crewsOf = new Map<string, string[]>();
  /** The crew's availability, once read; undefined when there is no way to read it. */
  private availability?: CrewAvailability;
  /** Why the event stream ended for good, said in the page instead of a notification. */
  private stoppedListening?: string;
  private readAvailability?: () => Promise<void>;
  private availabilityTimer?: ReturnType<typeof setInterval>;
  /** Whether the last posted view had a turn running, to read the availability again when it ends. */
  private wasBusy = false;
  /** Where each agent is defined, once read; empty until then or when no source is open. */
  private agentSources = new Map<string, Located[]>();
  /** The page has said it is ready for messages. */
  private pageReady = false;
  /** Text for the input, waiting for the page to be ready. */
  private pendingPrefill?: string;
  private disposed = false;

  /** The saved conversations the list shows: this crew's, or every crew's in the namespace behind a Moot's door. */
  private savedConversations(): Promise<ConversationMeta[]> {
    const { context } = this.connection;
    return this.scope === 'moot' ? this.store.listNamespace(context, this.crew.namespace) : this.store.list(context, this.crew.namespace, this.crew.name);
  }

  /** The crews each saved conversation was answered by, as the Moot's door last said. */
  private withCrews(metas: ConversationMeta[]): ConversationMeta[] {
    return metas.map((m) => {
      const crews = m.conversationId ? this.crewsOf.get(m.conversationId) : undefined;
      return crews?.length ? { ...m, crews } : m;
    });
  }

  /** The crew a saved conversation of the list was begun with; this panel's when the list does not know it. */
  private crewOf(id: string): string {
    return this.history.find((h) => h.id === id)?.crewName ?? this.crew.name;
  }

  /**
   * The crews that hold a conversation at the door, which keeps each crew's discussions apart: the
   * crews the Moot says answered it, the crew it began with and this panel's crew, which asked its
   * later turns. A state read or an action covers each.
   */
  private crewsFor(conversationId: string): string[] {
    const shown = this.session.view.conversation;
    const began = shown.conversationId === conversationId ? shown.crewName : this.history.find((h) => h.conversationId === conversationId)?.crewName;
    return [...new Set([...(this.crewsOf.get(conversationId) ?? []), ...(began ? [began] : []), this.crew.name])];
  }

  /** Reads the saved list again when a conversation asked for is not in it: the list was read for another scope. */
  private async knownConversation(id: string): Promise<void> {
    if (this.history.some((h) => h.id === id)) return;
    this.history = this.withCrews(await this.savedConversations());
  }

  /**
   * Behind the namespace's Moot door, reads the caller's conversations with the whole namespace, so
   * the list shows every crew's and says which crews answered each. A door that has no such list (an
   * older one) leaves the chat on its own crew's saved conversations, and so does a Moot that is not
   * there yet.
   */
  private async readMootConversations(): Promise<void> {
    const doors = this.connection.doors;
    if (!doors || this.disposed) return;
    try {
      await doors.service(this.crew.namespace, this.crew.name);
    } catch {
      return;
    }
    const list = await listMootConversations(this.gateway);
    if (!list || this.disposed) return;
    this.crewsOf = new Map(list.map((c) => [c.conversationId, c.crews]));
    this.scope = 'moot';
    if (!this.session.busy) await this.post(this.session.view);
  }

  /** Posts the session's current view; the history list is re-read only between turns. */
  private async post(view: SessionView): Promise<void> {
    if (this.disposed) return;
    const turnEnded = this.wasBusy && !view.busy;
    this.wasBusy = view.busy;
    if (turnEnded) {
      void this.readIdentity();
      void this.readAvailability?.();
      const shown = this.session.view.conversation.conversationId;
      if (shown) void this.readStates([shown]);
      void this.readMootConversations();
    }
    if (!view.busy) {
      const scope = this.scope;
      const saved = this.withCrews(await this.savedConversations());
      // The list was read for a scope that has since changed: the change posts again, with the right list.
      if (scope !== this.scope) return;
      this.history = saved;
    }
    if (this.disposed) return;
    this.readStatesFor(view);
    const links = { agents: [...this.agentSources.keys()], dashboard: dashboardUrl() !== '' };
    const message: HostMessage = {
      type: 'state',
      view: this.session.view,
      crewTitle: this.shownTitle ?? titleOf(this.crew),
      history: this.history,
      scope: this.scope,
      about: crewAbout(this.crew),
      links,
      availability: this.availability,
      identity: this.identityView,
      stoppedListening: this.stoppedListening,
      fresh: [...this.fresh],
      states: Object.fromEntries(this.states),
      queued: Object.fromEntries(this.queued),
    };
    await this.panel.webview.postMessage(message);
  }

  private dispose(): void {
    this.disposed = true;
    this.identityWatch?.dispose();
    clearTimeout(this.statesTimer);
    if (this.availabilityTimer) clearInterval(this.availabilityTimer);
    this.session.stop();
    this.events?.stop();
    void this.gateway.close?.();
    ChatPanel.panels.delete(this.key);
    if (ChatPanel.activePanel === this) ChatPanel.activePanel = undefined;
  }

  private html(): string {
    const webview = this.panel.webview;
    const nonce = crypto.randomBytes(16).toString('base64');
    const script = webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, 'dist', 'webview.js'));
    const style = webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, 'media', 'chat.css'));
    const status = webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, 'media', 'status.css'));
    const csp = [`default-src 'none'`, `style-src ${webview.cspSource}`, `img-src ${webview.cspSource} data:`, `script-src 'nonce-${nonce}'`].join('; ');
    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<link rel="stylesheet" href="${status}">
<link rel="stylesheet" href="${style}">
<title>Ask ${escapeHtml(this.shownTitle ?? titleOf(this.crew))}</title>
</head>
<body>
<div class="chat-layout">
  <aside class="discussion-sidebar" id="sidebar">
    <div class="sidebar-header"><h2${tipAttrs(CHAT_TEXT.conversationsHeading)}>Conversations</h2>${iconButton('new-chat-btn', 'new', CHAT.newConversation, '+')}</div>
    <div class="discussion-list" id="history"></div>

  </aside>
  <div class="sidebar-resizer" id="resizer" role="separator" aria-orientation="vertical" tabindex="0"${iconAttrs(CHAT.resizer)}></div>
  <div class="chat-container">
    <header class="chat-header">
      <div class="header-left">
        ${iconButton('toggle-sidebar-btn', 'toggle', CHAT.toggleList, '&#9776;')}
        <h1 id="title"${tipAttrs(CHAT_TEXT.crewName)}></h1><span class="crew-where" id="where"${tipAttrs(CHAT_TEXT.where)}></span>
      </div>
      <details class="menu" id="menu" hidden>
        <summary class="export-btn"${iconAttrs(CHAT.menu)}>${icons.more}</summary>
        <div class="menu-list" role="menu">
          <button type="button" class="menu-item" id="conv-stop" role="menuitem"${iconTitle(CHAT.stop)} hidden>Stop</button>
          <button type="button" class="menu-item" id="conv-pause" role="menuitem"${iconTitle(CHAT.pause)} hidden>Pause</button>
          <button type="button" class="menu-item" id="conv-resume" role="menuitem"${iconTitle(CHAT.resume)} hidden>Resume</button>
          <button type="button" class="menu-item" id="rename" role="menuitem"${iconTitle(CHAT.rename)} hidden>Rename...</button>
          <button type="button" class="menu-item" id="copy" role="menuitem"${iconTitle(CHAT.copy)} hidden>Copy as Markdown</button>
          <button type="button" class="menu-item" id="export" role="menuitem"${iconTitle(CHAT.export)} hidden>Save as Markdown...</button>
          <button type="button" class="menu-item" id="delete" role="menuitem"${iconTitle(CHAT.delete)} hidden>Delete from this computer...</button>
          <button type="button" class="menu-item danger" id="conv-erase" role="menuitem"${iconTitle(CHAT.erase)} hidden>Delete from the crew...</button>
        </div>
      </details>
    </header>
    <div class="messages" id="messages"></div>
    <p class="identity-line" id="identity-line" role="status" hidden></p>
    <div class="sign-in-bar" id="signin" hidden><button type="button" class="primary" id="signin-btn"${iconAttrs(CHAT.signIn)}>Sign in</button><button type="button" class="help-btn" id="signin-help"${iconAttrs(CHAT.signInHelp)}>i</button></div>
    <div class="sign-in-bar" id="noid" hidden><button type="button" class="primary" id="noid-setting"${iconAttrs(CHAT.openTokenSetting)}>Open Settings</button><button type="button" id="noid-edit-moot"${iconAttrs(CHAT.editMoot)}>Edit Moot</button><button type="button" class="link-btn" id="noid-docs"${iconAttrs(CHAT.openIdentityDocs)}>${IDENTITY_DOCS_TITLE}</button></div>
    <p class="input-note" id="note" role="status" hidden></p>
    <form class="input-area" id="form">
      <textarea id="input" rows="1" placeholder="Ask the crew a question..."${tipAttrs(CHAT_TEXT.input)}${htmlAttribute('aria-label', CHAT.question.label)}></textarea>
      <button type="submit" class="send-btn" id="send"${iconAttrs(CHAT.send)} hidden></button>
    </form>
  </div>
</div>
<script nonce="${nonce}" src="${script}"></script>
</body>
</html>`;
  }
}

const DELETE = 'Delete';


/** Asks which of an agent's definitions to open: the Agent, then its PromptModules in composition order. */
async function pickPlace(agent: string, places: Located[]): Promise<Located | undefined> {
  const choice = await vscode.window.showQuickPick(
    places.map((l) => ({ label: `${l.manifest.kind} ${l.manifest.metadata.name}`, description: l.file ? `${vscode.workspace.asRelativePath(l.file)}:${l.line + 1}` : undefined, place: l })),
    { placeHolder: `Open which part of ${agent}? Its PromptModules follow in the order it composes them.` },
  );
  return choice?.place;
}

function panelKey(context: string, crew: Pick<CrewSummary, 'namespace' | 'name'>): string {
  return `${context}/${crew.namespace}/${crew.name}`;
}

/**
 * The dashboard's Moot page for one thread: the base URL from the setting, then `/discussions`
 * with the thread, namespace, and crew as query parameters. The dashboard that renamed the
 * page to /moot redirects /discussions there and keeps the query; an older one serves it, so
 * the link works with both.
 */
export function dashboardThreadUrl(base: string, crew: Pick<CrewSummary, 'namespace' | 'name'>, threadId: string): string {
  const query = new URLSearchParams({ thread: threadId, namespace: crew.namespace, crew: crew.name });
  return `${trimEnd(base, '/')}/discussions?${query.toString()}`;
}
