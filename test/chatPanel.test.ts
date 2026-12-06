import { mootBeingCreated } from '../src/k8s/moot';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Connection } from '../src/connection';
import type { KubeClient } from '../src/k8s/request';
import { ChatPanel, dashboardThreadUrl, type ChatLinks } from '../src/panels/chatPanel';
import type { Located } from '../src/source/locate';
import { obj } from './fakeCluster';
import { newConversation } from '../src/store/conversation';
import { ConversationStore } from '../src/store/conversations';
import type { StateMessage } from '../src/webview/protocol';
import { FakeTransport, fixture } from './fakes';
import { recorded, resetFake, Uri, type FakePanel } from './vscodeFake';

const crew = { name: 'lab-ops', namespace: 'team-a', ready: true, phase: 'Ready', agents: 2, coordinator: 'lab-ops-coordinator' };
let store: ConversationStore;
let transport: FakeTransport;
let connection: Connection;

function lastState(panel: FakePanel): StateMessage {
  return panel.webview.posted.at(-1) as StateMessage;
}

/** Waits until the turn's event stream is open, so the turn is under way. */
const streamOpen = () => vi.waitFor(() => expect(transport.calls.some((call) => call.method === 'GET')).toBe(true));

function open(conversation?: Parameters<typeof ChatPanel.show>[4]): FakePanel {
  ChatPanel.show(Uri.file('/ext') as never, connection, crew, store, conversation);
  return recorded.panels.at(-1)!;
}

beforeEach(() => {
  resetFake();
  store = new ConversationStore(fs.mkdtempSync(path.join(os.tmpdir(), 'crewforge-panel-')));
  transport = new FakeTransport();
  connection = { source: 'test', context: 'ctx', client: transport as unknown as KubeClient };
});

afterEach(() => {
  for (const p of recorded.panels) p.dispose();
});

describe('ChatPanel sign-in', () => {
  const view = { mode: 'oidc', issuerURL: 'https://idp.test/dex', signedIn: false } as const;

  /** What the page's stub of the crew identity was asked: the listener it was given, the signal of a sign-in, and whether its watch was disposed. */
  const seen: { listener?: () => unknown; signal?: AbortSignal; disposed: boolean; reads: number } = { disposed: false, reads: 0 };

  function withIdentity(signIn: (signal?: AbortSignal) => Promise<void> = () => Promise.resolve()) {
    let signedIn = false;
    seen.listener = undefined;
    seen.signal = undefined;
    seen.disposed = false;
    seen.reads = 0;
    connection = {
      ...connection,
      identity: {
        onDidChange: (listener: () => unknown) => ((seen.listener = listener), { dispose: () => (seen.disposed = true) }),
        view: () => ((seen.reads += 1), Promise.resolve({ ...view, signedIn })),
        signIn: (_ns: string, _crew: string, signal?: AbortSignal) => ((seen.signal = signal), signIn(signal).then(() => void (signedIn = true))),
      } as never,
    };
    return signIn;
  }

  it('reads where the sign-in stands when the page is ready, and posts it', async () => {
    withIdentity();
    const panel = open();
    panel.webview.receive({ type: 'ready' });
    await vi.waitFor(() => expect(lastState(panel).identity).toEqual(view));
  });

  it('opens the token setting and the identity doc on the page messages', async () => {
    withIdentity();
    const panel = open();
    panel.webview.receive({ type: 'openTokenSetting' });
    panel.webview.receive({ type: 'openIdentityDocs' });
    await vi.waitFor(() => expect(recorded.executed.some((e) => e.id === 'workbench.action.openSettings' && e.args[0] === '@id:crewforge.tokenServiceAccount')).toBe(true));
    expect(recorded.opened.at(-1)).toContain('who-is-asking');
  });

  it('opens Edit Moot for the Moot that owns the crew space, or says there is none', async () => {
    withIdentity();
    const panel = open();
    transport.responses.push(JSON.stringify({ items: [] }));
    panel.webview.receive({ type: 'editMoot' });
    await vi.waitFor(() => expect(recorded.info.at(-1)).toContain('No Moot owns the space team-a'));
    transport.responses.push(JSON.stringify({ items: [{ apiVersion: 'kubemoot.ai/v1alpha1', kind: 'Moot', metadata: { name: 'team' }, spec: {}, status: { namespace: 'team-a' } }] }));
    panel.webview.receive({ type: 'editMoot' });
    await vi.waitFor(() => expect(recorded.executed.some((e) => e.id === 'crewforge.editMoot' && JSON.stringify(e.args[0]).includes('"name":"team"'))).toBe(true));
  });

  it('signs in on the page message, then shows the person as signed in', async () => {
    const signIn = vi.fn(() => Promise.resolve());
    withIdentity(signIn);
    const panel = open();
    panel.webview.receive({ type: 'ready' });
    await vi.waitFor(() => expect(lastState(panel).identity).toEqual(view));
    panel.webview.receive({ type: 'signIn' });
    await vi.waitFor(() => expect(lastState(panel).identity).toMatchObject({ signedIn: true }));
    expect(signIn).toHaveBeenCalledOnce();
  });

  it('stops the sign-in when the person cancels the progress notification', async () => {
    withIdentity((signal) => new Promise<void>((_, reject) => signal?.addEventListener('abort', () => reject(new Error('cancelled')))));
    const panel = open();
    panel.webview.receive({ type: 'ready' });
    await vi.waitFor(() => expect(lastState(panel).identity).toEqual(view));
    panel.webview.receive({ type: 'signIn' });
    await vi.waitFor(() => expect(seen.signal).toBeDefined());
    expect(seen.signal!.aborted).toBe(false);
    recorded.cancel!();
    expect(seen.signal!.aborted).toBe(true);
    await vi.waitFor(() => expect(recorded.errors.length).toBeGreaterThan(0));
  });

  it('reads the sign-in again when it changes elsewhere, such as a sign-out in the Accounts menu, and stops watching with the panel', async () => {
    withIdentity();
    const panel = open();
    panel.webview.receive({ type: 'ready' });
    await vi.waitFor(() => expect(seen.reads).toBe(1));
    seen.listener!();
    await vi.waitFor(() => expect(seen.reads).toBe(2));
    panel.dispose();
    expect(seen.disposed).toBe(true);
  });

  it('leaves the page as it was when the sign-in cannot be read', async () => {
    connection = { ...connection, identity: { onDidChange: () => ({ dispose: () => undefined }), view: () => Promise.reject(new Error('down')) } as never };
    const panel = open();
    panel.webview.receive({ type: 'ready' });
    await vi.waitFor(() => expect(panel.webview.posted.length).toBeGreaterThan(0));
    expect(lastState(panel).identity).toBeUndefined();
  });
});

describe('ChatPanel', () => {
  it('takes the new name of a renamed crew in its tab and its page', async () => {
    const panel = open();
    panel.webview.receive({ type: 'ready' });
    await vi.waitFor(() => expect(panel.webview.posted.length).toBeGreaterThan(0));
    ChatPanel.retitleAll((crew) => `${crew.name} renamed`);
    expect(panel.title).toBe('Ask lab-ops renamed');
    await vi.waitFor(() => expect(lastState(panel).crewTitle).toBe('lab-ops renamed'));
  });

  it('opens one panel per crew with a nonce-guarded page', () => {
    const panel = open();
    expect(panel.title).toBe('Ask lab-ops');
    const nonce = /nonce-([^']+)'/.exec(panel.webview.html)?.[1];
    expect(nonce).toBeTruthy();
    expect(panel.webview.html).toContain(`<script nonce="${nonce}"`);
    expect(panel.webview.html).toContain("default-src 'none'");
    open();
    expect(recorded.panels).toHaveLength(1);
    expect(panel.revealed).toBe(1);
  });

  it('reveals the crew\'s one chat tab when it is opened again from a row that holds a different summary of the same crew', () => {
    const panel = open();
    ChatPanel.show(Uri.file('/ext') as never, connection, { ...crew, phase: 'Unknown', ready: false }, store);
    expect(recorded.panels).toHaveLength(1);
    expect(panel.revealed).toBe(1);
  });

  it('answers ready with the state, and runs a turn on send, saving it', async () => {
    const panel = open();
    expect(ChatPanel.states()).toEqual([{ title: 'Ask lab-ops', ready: false, shown: undefined, errors: [] }]);
    await panel.webview.receive({ type: 'ready' });
    expect(lastState(panel)).toMatchObject({ type: 'state', about: '2 agents, coordinator lab-ops-coordinator', view: { busy: false } });
    await panel.webview.receive({ type: 'shown', text: 'lab-ops team-a' });
    await panel.webview.receive({ type: 'shown', text: 7 });
    await panel.webview.receive({ type: 'error', message: 'boom' });
    expect(ChatPanel.states()[0]).toEqual({ title: 'Ask lab-ops', ready: true, shown: '', errors: ['boom'] });
    await panel.webview.receive({ type: 'shown', text: 'lab-ops team-a' });
    expect(ChatPanel.states()[0].shown).toBe('lab-ops team-a');

    transport.responses.push('{"conversationId":"conv-1"}');
    transport.streams.push(fixture('turn1.sse'));
    await panel.webview.receive({ type: 'send', text: 'Which nodes have a GPU?' });
    // The turn streams on its own; wait for it to end rather than for a fixed time.
    await vi.waitFor(() => expect(lastState(panel).view.busy).toBe(false), { timeout: 5000 });
    const states = panel.webview.posted as StateMessage[];
    expect(states.some((s) => s.view.busy)).toBe(true);
    const final = lastState(panel);
    expect(final.view.busy).toBe(false);
    expect(final.view.conversation.messages.map((m) => m.role)).toEqual(['user', 'assistant']);
    expect(final.history.map((h) => h.title)).toEqual(['Which nodes have a GPU?']);
  });

  it('starts a new conversation, and opens a saved one', async () => {
    const saved = newConversation('ctx', 'team-a', 'lab-ops', new Date('2026-09-01T00:00:00Z'));
    saved.title = 'An old question';
    await store.save(saved);
    const panel = open();
    await panel.webview.receive({ type: 'open', id: saved.id });
    await vi.waitFor(() => expect(lastState(panel)?.view.conversation.title).toBe('An old question'));
    await panel.webview.receive({ type: 'new' });
    await vi.waitFor(() => expect(lastState(panel).view.conversation.id).not.toBe(saved.id));
    expect(lastState(panel).view.conversation.messages).toEqual([]);
  });

  it('copies a message and the whole conversation, and exports it as Markdown', async () => {
    const c = newConversation('ctx', 'team-a', 'lab-ops');
    c.title = 'Exported';
    c.messages.push({ role: 'user', content: 'hello there', timestamp: c.startedAt });
    const panel = open(c);
    await panel.webview.receive({ type: 'copyMessage', index: 0 });
    await panel.webview.receive({ type: 'copyMessage', index: 9 });
    await panel.webview.receive({ type: 'copy' });
    expect(recorded.clipboard[0]).toBe('hello there');
    expect(recorded.clipboard[1]).toContain('# Exported');

    const target = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'crewforge-export-')), 'out.md');
    recorded.saveDialog = Uri.file(target);
    await panel.webview.receive({ type: 'export' });
    expect(fs.readFileSync(target, 'utf8')).toContain('hello there');
    expect(recorded.said.some((m) => m.includes(target))).toBe(true);
  });

  it('asks the question behind a message again, as a new turn', async () => {
    const c = newConversation('ctx', 'team-a', 'lab-ops');
    c.messages.push(
      { role: 'user', content: 'Which nodes have a GPU?', timestamp: c.startedAt },
      { role: 'assistant', content: 'rig0', timestamp: c.startedAt, durationMs: 42_000 },
    );
    const panel = open(c);
    transport.responses.push('{"conversationId":"conv-1"}', '{"conversationId":"conv-1"}');
    transport.streams.push(fixture('turn1.sse'), fixture('turn1.sse'));
    await panel.webview.receive({ type: 'reask', index: 1 });
    await panel.webview.receive({ type: 'reask', index: 0 });
    const posts = transport.calls.filter((call) => call.method === 'POST').map((call) => (call.body as { message: string }).message);
    expect(posts).toEqual(['Which nodes have a GPU?', 'Which nodes have a GPU?']);
    expect(c.messages.filter((m) => m.role === 'user')).toHaveLength(3);
  });

  it('does not ask when there is no question behind the message', async () => {
    const c = newConversation('ctx', 'team-a', 'lab-ops');
    c.messages.push({ role: 'system', content: 'note', timestamp: c.startedAt });
    const panel = open(c);
    await panel.webview.receive({ type: 'reask', index: 0 });
    await panel.webview.receive({ type: 'reask', index: 7 });
    expect(transport.calls).toEqual([]);
  });

  it('does not ask again while a turn runs', async () => {
    const c = newConversation('ctx', 'team-a', 'lab-ops');
    const panel = open(c);
    transport.holdOpen = true;
    transport.responses.push('{"conversationId":"conv-1"}');
    transport.streams.push('data: {"type":"connected"}\n\n');
    const turn = panel.webview.receive({ type: 'send', text: 'first' });
    await streamOpen();
    await panel.webview.receive({ type: 'reask', index: 0 });
    await panel.webview.receive({ type: 'stop' });
    await turn;
    expect(transport.calls.filter((call) => call.method === 'POST')).toHaveLength(1);
  });

  it('ignores a message of a type it does not know', async () => {
    const panel = open();
    await panel.webview.receive({ type: 'launch-missiles' });
    expect(recorded.errors).toEqual([]);
  });

  it('renames the conversation, keeping the name when the dialog is cancelled', async () => {
    const c = newConversation('ctx', 'team-a', 'lab-ops');
    c.title = 'Which nodes have a GPU?';
    c.messages.push({ role: 'user', content: 'Which nodes have a GPU?', timestamp: c.startedAt });
    await store.save(c);
    const panel = open(c);
    recorded.inputs.push('  GPU inventory  ');
    await panel.webview.receive({ type: 'rename' });
    await vi.waitFor(() => expect(lastState(panel)?.view.conversation.title).toBe('GPU inventory'));
    expect(lastState(panel).history.map((h) => h.title)).toEqual(['GPU inventory']);
    expect((await store.load(c)).title).toBe('GPU inventory');

    recorded.inputs.push(undefined, '   ');
    await panel.webview.receive({ type: 'rename' });
    await panel.webview.receive({ type: 'rename' });
    expect((await store.load(c)).title).toBe('GPU inventory');
  });

  it('deletes the conversation after asking, and shows the empty ask page in the same tab when none is left', async () => {
    const c = newConversation('ctx', 'team-a', 'lab-ops');
    c.title = 'Old';
    c.messages.push({ role: 'user', content: 'q', timestamp: c.startedAt });
    await store.save(c);
    const panel = open(c);
    await panel.webview.receive({ type: 'ready' });

    recorded.warningAnswers.push(undefined);
    await panel.webview.receive({ type: 'delete' });
    expect(recorded.warnings).toEqual(['Delete this conversation?']);
    expect(fs.existsSync(store.file(c))).toBe(true);
    expect(ChatPanel.active).toBeDefined();

    recorded.warningAnswers.push('Delete');
    await panel.webview.receive({ type: 'delete' });
    expect(fs.existsSync(store.file(c))).toBe(false);
    expect(ChatPanel.active).toBeDefined();
    await vi.waitFor(() => expect(lastState(panel).view.conversation.messages).toEqual([]));
    const shown = lastState(panel);
    expect(shown.view.conversation.id).not.toBe(c.id);
    expect(shown.history).toEqual([]);
    open(c);
    expect(recorded.panels).toHaveLength(1);
  });

  it('shows the newest conversation left, in the same tab, when one is deleted', async () => {
    const older = newConversation('ctx', 'team-a', 'lab-ops');
    older.id = 'id-older';
    older.title = 'Older';
    older.startedAt = '2026-11-01T10:00:00.000Z';
    older.messages.push({ role: 'user', content: 'older question', timestamp: older.startedAt });
    const newer = newConversation('ctx', 'team-a', 'lab-ops');
    newer.id = 'id-newer';
    newer.title = 'Newer';
    newer.startedAt = '2026-11-02T10:00:00.000Z';
    newer.messages.push({ role: 'user', content: 'newer question', timestamp: newer.startedAt });
    const doomed = newConversation('ctx', 'team-a', 'lab-ops');
    doomed.id = 'id-doomed';
    doomed.title = 'Doomed';
    doomed.startedAt = '2026-11-03T10:00:00.000Z';
    doomed.messages.push({ role: 'user', content: 'doomed question', timestamp: doomed.startedAt });
    for (const c of [older, newer, doomed]) await store.save(c);
    const panel = open(doomed);
    await panel.webview.receive({ type: 'ready' });

    recorded.warningAnswers.push('Delete');
    await panel.webview.receive({ type: 'delete' });
    expect(fs.existsSync(store.file(doomed))).toBe(false);
    expect(ChatPanel.active).toBeDefined();
    await vi.waitFor(() => expect(lastState(panel).view.conversation.title).toBe('Newer'));
    const shown = lastState(panel);
    expect(shown.history.map((h) => h.title)).toEqual(['Newer', 'Older']);
    // The tab still asks: the removed conversation's mark does not block the one now shown.
    transport.responses.push('{"conversationId":"conv-9"}');
    transport.streams.push(fixture('turn1.sse'));
    await panel.webview.receive({ type: 'send', text: 'a follow-up' });
    await vi.waitFor(() => expect(lastState(panel).view.conversation.messages.at(-1)?.role).toBe('assistant'), { timeout: 5000 });
  });

  it('keeps the panel open and reports it when the delete fails', async () => {
    const c = newConversation('ctx', 'team-a', 'lab-ops');
    c.messages.push({ role: 'user', content: 'q', timestamp: c.startedAt });
    await store.save(c);
    store.remove = () => Promise.reject(new Error('EBUSY: resource busy'));
    const panel = open(c);
    recorded.warningAnswers.push('Delete');
    await panel.webview.receive({ type: 'delete' });
    expect(recorded.errors).toEqual(['CrewForge: EBUSY: resource busy']);
    expect(ChatPanel.active).toBeDefined();
    expect(fs.existsSync(store.file(c))).toBe(true);
  });

  it('does not delete while a turn runs', async () => {
    const c = newConversation('ctx', 'team-a', 'lab-ops');
    const panel = open(c);
    transport.holdOpen = true;
    transport.responses.push('{"conversationId":"conv-1"}');
    transport.streams.push('data: {"type":"connected"}\n\n');
    const turn = panel.webview.receive({ type: 'send', text: 'first' });
    await streamOpen();
    recorded.warningAnswers.push('Delete');
    await panel.webview.receive({ type: 'delete' });
    expect(recorded.info).toEqual(['Stop the turn before deleting the conversation.']);
    expect(ChatPanel.active).toBeDefined();
    await panel.webview.receive({ type: 'stop' });
    await turn;
    expect(fs.existsSync(store.file(c))).toBe(true);
  });

  it('holds text for the input until the page is ready, then sends it once', async () => {
    const panel = open();
    const chat = ChatPanel.active!;
    chat.prefill('first');
    chat.prefill('second');
    expect(panel.webview.posted).toEqual([]);
    await panel.webview.receive({ type: 'ready' });
    const prefills = () => panel.webview.posted.filter((m) => (m as { type: string }).type === 'prefill');
    expect(prefills()).toEqual([{ type: 'prefill', text: 'second' }]);
    chat.prefill('later');
    await vi.waitFor(() => expect(prefills().at(-1)).toEqual({ type: 'prefill', text: 'later' }));
    await panel.webview.receive({ type: 'ready' });
    expect(prefills()).toHaveLength(2);
  });

  it('sends no text to a panel that has closed', async () => {
    const panel = open();
    const chat = ChatPanel.active!;
    await panel.webview.receive({ type: 'ready' });
    panel.dispose();
    // A closed panel decides synchronously, before any await, that it posts nothing.
    chat.prefill('too late');
    expect(panel.webview.posted.some((m) => (m as { type: string }).type === 'prefill')).toBe(false);
  });

  it('does nothing when the export dialog is cancelled', async () => {
    const panel = open();
    await panel.webview.receive({ type: 'export' });
    expect(recorded.info).toEqual([]);
  });

  it('reports a failing action as an error message, and stops a turn', async () => {
    const panel = open();
    await panel.webview.receive({ type: 'open', id: 'missing' });
    expect(recorded.errors[0]).toMatch(/^CrewForge: /);
    await panel.webview.receive({ type: 'stop' });
  });

  it('is the active panel until disposed', () => {
    const panel = open();
    expect(ChatPanel.active).toBeDefined();
    panel.dispose();
    expect(ChatPanel.active).toBeUndefined();
  });
});

describe('ChatPanel links into the workspace and the dashboard', () => {
  const place = (kind: string, name: string, file?: string, line = 0): Located => ({ manifest: obj(kind, name, 'team-a'), file, line });
  const sources = new Map([
    ['lab-ops-coordinator', [place('Agent', 'lab-ops-coordinator', '/w/lab/templates/agents.yaml', 3), place('PromptModule', 'rules', '/w/lab/templates/prompts.yaml', 9)]],
    ['k8s', [place('Agent', 'k8s', '/w/lab/templates/agents.yaml', 20)]],
    ['ghost', [place('Agent', 'ghost')]],
  ]);
  const links: ChatLinks = { agentSources: async () => sources };
  const withLinks = (l: ChatLinks = links, conversation?: Parameters<typeof ChatPanel.show>[4]) => {
    ChatPanel.show(Uri.file('/ext') as never, connection, crew, store, conversation, l);
    return recorded.panels.at(-1)!;
  };

  it('tells the page which agents link to their source, and whether the dashboard is set', async () => {
    const panel = withLinks();
    await vi.waitFor(() => expect(lastState(panel)?.links).toEqual({ agents: ['lab-ops-coordinator', 'k8s', 'ghost'], dashboard: false }));
    recorded.settings.set('crewforge.dashboardUrl', 'http://localhost:8080/dashboard/');
    await panel.webview.receive({ type: 'ready' });
    expect(lastState(panel).links.dashboard).toBe(true);
    const failing = withLinks({ agentSources: async () => Promise.reject(new Error('no workspace')) }, undefined);
    expect(failing).toBe(panel);
    for (const p of recorded.panels) p.dispose();
    const fresh = withLinks({ agentSources: async () => Promise.reject(new Error('no workspace')) });
    await vi.waitFor(() => expect(lastState(fresh)?.links.agents).toEqual([]));
  });

  it("opens an agent's only definition, or the part the developer picks, at its line", async () => {
    const panel = withLinks();
    await vi.waitFor(() => expect(lastState(panel)?.links.agents).toHaveLength(3));
    await panel.webview.receive({ type: 'openAgentSource', agent: 'k8s' });
    expect(recorded.executed.at(-1)).toMatchObject({ id: 'vscode.open', args: [{ fsPath: '/w/lab/templates/agents.yaml' }, { selection: { startLine: 20 } }] });
    let offered: { label: string; description?: string }[] = [];
    recorded.quickPicks.push((items: typeof offered) => ((offered = items), items[1]));
    await panel.webview.receive({ type: 'openAgentSource', agent: 'lab-ops-coordinator' });
    expect(offered.map((i) => [i.label, i.description])).toEqual([
      ['Agent lab-ops-coordinator', '/w/lab/templates/agents.yaml:4'],
      ['PromptModule rules', '/w/lab/templates/prompts.yaml:10'],
    ]);
    expect(recorded.executed.at(-1)).toMatchObject({ args: [{ fsPath: '/w/lab/templates/prompts.yaml' }, { selection: { startLine: 9 } }] });
    recorded.quickPicks.push(undefined);
    await panel.webview.receive({ type: 'openAgentSource', agent: 'lab-ops-coordinator' });
    await panel.webview.receive({ type: 'openAgentSource', agent: 'ghost' });
    await panel.webview.receive({ type: 'openAgentSource', agent: 'nobody' });
    await panel.webview.receive({ type: 'openAgentSource', agent: 42 });
    expect(recorded.executed).toHaveLength(2);
  });

  it('opens a turn in the dashboard by its thread, only when a dashboard is set and the thread is known', async () => {
    const c = newConversation('ctx', 'team-a', 'lab-ops');
    c.messages.push({ role: 'user', content: 'q', timestamp: c.startedAt }, { role: 'assistant', content: 'a', timestamp: c.startedAt, threadId: 'th-1' });
    const panel = withLinks(links, c);
    await panel.webview.receive({ type: 'openTurnInDashboard', index: 1 });
    expect(recorded.opened).toEqual([]);
    recorded.settings.set('crewforge.dashboardUrl', 'http://localhost:8080/dashboard/');
    await panel.webview.receive({ type: 'openTurnInDashboard', index: 1 });
    await panel.webview.receive({ type: 'openTurnInDashboard', index: 0 });
    await panel.webview.receive({ type: 'openTurnInDashboard', index: '1' });
    expect(recorded.opened).toEqual(['http://localhost:8080/dashboard/discussions?thread=th-1&namespace=team-a&crew=lab-ops']);
    expect(dashboardThreadUrl('https://d.example', { namespace: 'n s', name: 'c' }, 'a&b')).toBe('https://d.example/discussions?thread=a%26b&namespace=n+s&crew=c');
  });

  it('asks the last question again after a redeploy, unless there is none or a turn runs', async () => {
    const c = newConversation('ctx', 'team-a', 'lab-ops');
    c.messages.push({ role: 'user', content: 'Which nodes have a GPU?', timestamp: c.startedAt }, { role: 'assistant', content: 'rig0', timestamp: c.startedAt });
    const panel = withLinks(links, c);
    expect(ChatPanel.find('ctx', crew)).toBeDefined();
    expect(ChatPanel.find('other', crew)).toBeUndefined();
    transport.responses.push('{"conversationId":"conv-1"}');
    transport.streams.push(fixture('turn1.sse'));
    expect(await ChatPanel.find('ctx', crew)!.reaskLast()).toBe(true);
    expect(panel.revealed).toBe(1);
    expect(transport.calls.filter((call) => call.method === 'POST').map((call) => (call.body as { message: string }).message)).toEqual(['Which nodes have a GPU?']);
    transport.holdOpen = true;
    transport.responses.push('{"conversationId":"conv-1"}');
    transport.streams.push('data: {"type":"connected"}\n\n');
    const streamsBefore = transport.calls.filter((call) => call.method === 'GET').length;
    const turn = ChatPanel.find('ctx', crew)!.reaskLast();
    await vi.waitFor(() => expect(transport.calls.filter((call) => call.method === 'GET')).toHaveLength(streamsBefore + 1));
    expect(await ChatPanel.find('ctx', crew)!.reaskLast()).toBe(false);
    await panel.webview.receive({ type: 'stop' });
    await turn;
    panel.dispose();
    const empty = withLinks(links);
    expect(await ChatPanel.find('ctx', crew)!.reaskLast()).toBe(false);
    empty.dispose();
  });
});

describe('ChatPanel behind a Moot door', () => {
  const list = (conversations: unknown[]) => JSON.stringify({ conversations });

  async function savedFor(crewName: string, title: string, at: string, conversationId?: string) {
    const c = newConversation('ctx', 'team-a', crewName, new Date(at));
    c.title = title;
    if (conversationId) c.conversationId = conversationId;
    await store.save(c);
    return c;
  }

  function withDoor(unavailable?: Error) {
    connection = { ...connection, doors: { service: () => (unavailable ? Promise.reject(unavailable) : Promise.resolve({ service: 'door', port: 80 })) } as never };
  }

  it("lists the namespace's conversations with every crew, saying which crews answered each", async () => {
    await savedFor('lab-ops', 'Which nodes?', '2026-12-01T10:00:00Z', 'c-1');
    await savedFor('net-ops', 'Which routes?', '2026-12-01T11:00:00Z', 'c-2');
    withDoor();
    transport.responses.push(list([{ conversationId: 'c-1', startedAt: '', lastTurnAt: '', turns: 2, crews: ['lab-ops', 'net-ops'] }]));
    const panel = open();
    await panel.webview.receive({ type: 'ready' });
    await vi.waitFor(() => expect(lastState(panel).scope).toBe('moot'));
    expect(lastState(panel).history.map((h) => [h.title, h.crews])).toEqual([
      ['Which routes?', undefined],
      ['Which nodes?', ['lab-ops', 'net-ops']],
    ]);
    expect(transport.calls.map((c) => c.path)).toContain('/api/v1/conversations');
  });

  it("goes on with the panel's crew when a conversation begun with another crew is opened, in the same conversation", async () => {
    const other = await savedFor('net-ops', 'Which routes?', '2026-12-01T11:00:00Z', 'c-2');
    withDoor();
    transport.responses.push(list([]));
    const panel = open();
    await panel.webview.receive({ type: 'ready' });
    await vi.waitFor(() => expect(lastState(panel).scope).toBe('moot'));
    await panel.webview.receive({ type: 'open', id: other.id });
    await vi.waitFor(() => expect(lastState(panel).view.conversation.title).toBe('Which routes?'));
    transport.responses.push('{"conversationId":"c-2"}');
    transport.streams.push(fixture('turn1.sse'));
    await panel.webview.receive({ type: 'send', text: 'And the nodes?' });
    await vi.waitFor(() => expect(lastState(panel).view.busy).toBe(false), { timeout: 5000 });
    const post = transport.calls.find((c) => c.method === 'POST')!;
    expect(post.path).toBe('/api/v1/discussions/lab-ops');
    expect(post.body).toMatchObject({ conversationId: 'c-2' });
  });

  it("keeps this crew's conversations while the namespace's Moot is being created, and asks the door for no list", async () => {
    await savedFor('lab-ops', 'Mine', '2026-12-01T10:00:00Z');
    await savedFor('net-ops', 'Theirs', '2026-12-01T11:00:00Z');
    withDoor(mootBeingCreated('team-a'));
    const panel = open();
    await panel.webview.receive({ type: 'ready' });
    await vi.waitFor(() => expect(lastState(panel).history.length).toBeGreaterThan(0));
    expect(lastState(panel).scope).toBe('crew');
    expect(lastState(panel).history.map((h) => h.title)).toEqual(['Mine']);
    expect(transport.calls.map((c) => c.path)).not.toContain('/api/v1/conversations');
  });

  it("keeps the namespace's list when a later read finds the Moot being created, and asks the door for nothing more", async () => {
    await savedFor('lab-ops', 'Mine', '2026-12-01T10:00:00Z', 'c-1');
    await savedFor('net-ops', 'Theirs', '2026-12-01T11:00:00Z', 'c-2');
    const door: { unavailable?: Error } = {};
    connection = { ...connection, doors: { service: () => (door.unavailable ? Promise.reject(door.unavailable) : Promise.resolve({ service: 'door', port: 80 })) } as never };
    transport.responses.push(list([{ conversationId: 'c-1', startedAt: '', lastTurnAt: '', turns: 1, crews: ['lab-ops', 'net-ops'] }]));
    const panel = open();
    await panel.webview.receive({ type: 'ready' });
    await vi.waitFor(() => expect(lastState(panel).scope).toBe('moot'));
    const listReads = () => transport.calls.filter((c) => c.path === '/api/v1/conversations').length;
    const before = listReads();
    door.unavailable = mootBeingCreated('team-a');
    await panel.webview.receive({ type: 'ready' });
    expect(lastState(panel).scope).toBe('moot');
    expect(listReads()).toBe(before);
  });

  it("keeps this crew's conversations when the door cannot say, or the Moot cannot be read", async () => {
    await savedFor('lab-ops', 'Mine', '2026-12-01T10:00:00Z');
    await savedFor('net-ops', 'Theirs', '2026-12-01T11:00:00Z');
    withDoor();
    transport.responses.push(new Error('not found'));
    const down = open();
    await down.webview.receive({ type: 'ready' });
    await vi.waitFor(() => expect(transport.calls.map((c) => c.path)).toContain('/api/v1/conversations'));
    expect(lastState(down).scope).toBe('crew');
    expect(lastState(down).history.map((h) => h.title)).toEqual(['Mine']);
    for (const p of recorded.panels) p.dispose();
    withDoor(new Error('cannot read the Moot'));
    const unread = open();
    await unread.webview.receive({ type: 'ready' });
    await vi.waitFor(() => expect(unread.webview.posted.length).toBeGreaterThan(0));
    expect(lastState(unread).scope).toBe('crew');
  });
});
