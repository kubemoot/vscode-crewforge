import * as path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { eventsPath, parseEvents, readEvents, renderConditions, renderEvents, renderRelated } from '../src/dashboard/describe';
import { withoutEmptyColumns } from '../src/dashboard/overview';
import { MOOT_TABS, mootButtons, mootLiveBody, mootLiveObjects, mootRuntimeBody, renderMootOverview, renderMootPage, type MootView } from '../src/dashboard/mootPage';
import { AGENT_LABEL, parsePods, parseUsage, readOwners, readRuntime, renderRuntime, runsFor, runtimeOrError } from '../src/dashboard/runtime';
import { KubeError, type KubeTransport } from '../src/k8s/request';
import { kubeconfigStartDir } from '../src/k8s/kubeconfig';
import { behindUpstream, FETCH_DEADLINE_MS, staleMessage } from '../src/source/staleCheckout';
import type { Exec } from '../src/source/render';
import { withDeadline } from '../src/views/deadline';

const reply = (code: number, stdout = '') => ({ code, stdout, stderr: '' });

describe('the stale-checkout check reads git state', () => {
  const git = (answers: Record<string, ReturnType<typeof reply>>): { exec: Exec; calls: string[] } => {
    const calls: string[] = [];
    const exec: Exec = async (_cmd, args) => {
      const verb = args.filter((a) => !a.startsWith('-c') && !a.startsWith('http.'))[0];
      calls.push(verb);
      return answers[verb] ?? reply(0);
    };
    return { exec, calls };
  };

  it('counts the commits the checkout lacks, after asking the remote', async () => {
    const { exec, calls } = git({ 'rev-parse': reply(0, 'origin/main\n'), 'rev-list': reply(0, '3\n') });
    expect(await behindUpstream(exec, '/w/crew')).toEqual({ upstream: 'origin/main', commits: 3 });
    expect(calls).toEqual(['rev-parse', 'fetch', 'rev-list']);
  });

  it('answers nothing for a folder that is no checkout, tracks no branch, or is up to date', async () => {
    expect(await behindUpstream(git({ 'rev-parse': reply(128) }).exec, '/w')).toBeUndefined();
    expect(await behindUpstream(git({ 'rev-parse': reply(0, '\n') }).exec, '/w')).toBeUndefined();
    expect(await behindUpstream(git({ 'rev-parse': reply(0, 'origin/main'), 'rev-list': reply(0, '0') }).exec, '/w')).toBeUndefined();
    expect(await behindUpstream(git({ 'rev-parse': reply(0, 'origin/main'), 'rev-list': reply(1, '2') }).exec, '/w')).toBeUndefined();
    expect(await behindUpstream(git({ 'rev-parse': reply(0, 'origin/main'), 'rev-list': reply(0, 'x') }).exec, '/w')).toBeUndefined();
  });

  it('never prompts for credentials and bounds a stalled connection', async () => {
    const seen: { args: string[]; env?: Record<string, string> }[] = [];
    const exec: Exec = async (_c, args, opts) => (seen.push({ args, env: (opts as { env?: Record<string, string> })?.env }), reply(128));
    await behindUpstream(exec, '/w');
    expect(seen[0].env).toMatchObject({ GIT_TERMINAL_PROMPT: '0' });
    expect(seen[0].args).toContain('http.lowSpeedTime=15');
  });

  it('judges by the remote-tracking branch git already has when the fetch never answers', async () => {
    vi.useFakeTimers();
    const exec: Exec = async (_cmd, args) => {
      if (args.includes('fetch')) return new Promise(() => undefined);
      return args.includes('rev-list') ? reply(0, '2') : reply(0, 'origin/main');
    };
    const behind = behindUpstream(exec, '/w');
    await vi.advanceTimersByTimeAsync(FETCH_DEADLINE_MS + 10);
    expect(await behind).toEqual({ upstream: 'origin/main', commits: 2 });
    vi.useRealTimers();
  });

  it('words the warning with the count, singular or plural', () => {
    expect(staleMessage('demo', { upstream: 'origin/main', commits: 1 })).toContain('demo is 1 commit behind origin/main');
    expect(staleMessage('demo', { upstream: 'origin/main', commits: 4 })).toContain('4 commits behind');
  });
});

describe('withDeadline is a safety net', () => {
  it('passes a prompt answer through and clears its timer', async () => {
    vi.useFakeTimers();
    expect(await withDeadline(Promise.resolve('read'), 1000, () => 'late')).toBe('read');
    expect(vi.getTimerCount()).toBe(0);
    vi.useRealTimers();
  });

  it('falls back when the read never answers, and passes a rejection through', async () => {
    vi.useFakeTimers();
    const slow = withDeadline(new Promise<string>(() => undefined), 50, () => 'gave up');
    await vi.advanceTimersByTimeAsync(60);
    expect(await slow).toBe('gave up');
    vi.useRealTimers();
    await expect(withDeadline(Promise.reject(new Error('boom')), 1000, () => 'x')).rejects.toThrow('boom');
  });
});

describe('Select Kubeconfig File starts where the kubeconfig lives', () => {
  const there = () => true;

  it('uses the folder of the first KUBECONFIG entry, skipping blanks', () => {
    const list = ['', '/data/k/one.yaml', '/other/two.yaml'].join(path.delimiter);
    expect(kubeconfigStartDir({ KUBECONFIG: list }, '/home/p', there)).toBe('/data/k');
    expect(kubeconfigStartDir({ KUBECONFIG: '~/cfg/config' }, '/home/p', there)).toBe('/home/p/cfg');
  });

  it('falls back to ~/.kube without a usable KUBECONFIG', () => {
    expect(kubeconfigStartDir({}, '/home/p', there)).toBe(path.join('/home/p', '.kube'));
    expect(kubeconfigStartDir({ KUBECONFIG: ' ' + path.delimiter + ' ' }, '/home/p', there)).toBe(path.join('/home/p', '.kube'));
  });

  it('falls back to the home folder when the wanted folder does not exist', () => {
    expect(kubeconfigStartDir({ KUBECONFIG: '/gone/k.yaml' }, '/home/p', () => false)).toBe('/home/p');
    expect(kubeconfigStartDir({}, '/home/p', (dir) => dir === '/home/p')).toBe('/home/p');
    expect(kubeconfigStartDir({}, '/', undefined)).toBeTypeOf('string');
  });
});

const pods = JSON.stringify({
  items: [
    { metadata: { name: 'moot-b', labels: { 'kubemoot.ai/crew': 'lab' } }, status: { phase: 'Running', containerStatuses: [{ name: 'app', ready: true, restartCount: 2 }, { name: 'side' }] } },
    { metadata: { name: 'agent-a', labels: { 'kubemoot.ai/crew': 'lab' } }, status: { phase: 'Pending' } },
    { metadata: { name: 'lab-xyz', ownerReferences: [{ kind: 'ReplicaSet', name: 'rs' }] } },
    { metadata: { name: 'unrelated', labels: { 'kubemoot.ai/crew': 'other' } } },
    {},
  ],
});
const usage = JSON.stringify({ items: [{ metadata: { name: 'moot-b' }, containers: [{ name: 'app', usage: { cpu: '5m', memory: '20Mi' } }, {}] }, {}] });

describe('the Runtime tab reads what an object runs', () => {
  const agent = { kind: 'Agent', name: 'lab-coordinator', namespace: 'n' };
  const index = new Map([
    ['ReplicaSet/rs-1', [{ kind: 'Deployment', name: 'dep-1' }]],
    ['Deployment/dep-1', [{ kind: 'Agent', name: 'lab-coordinator' }]],
    ['StatefulSet/sts-1', [{ kind: 'Agent', name: 'other' }]],
  ]);

  it('matches a crew by its label, a Moot to every pod, and never by how a pod is named', () => {
    expect(runsFor({ metadata: { labels: { 'kubemoot.ai/crew': 'lab' } } }, { kind: 'Crew', name: 'lab', namespace: 'n' })).toBe(true);
    expect(runsFor({}, { kind: 'Crew', name: 'lab', namespace: 'n' })).toBe(false);
    expect(runsFor({}, { kind: 'Moot', name: 'm', namespace: 'n' })).toBe(true);
    expect(runsFor({ metadata: { name: 'lab-coordinator-7d9', labels: { app: 'lab-coordinator' } } }, agent)).toBe(false);
  });

  it('matches an agent by its label, or by the owner chain Pod, ReplicaSet, Deployment, Agent', () => {
    expect(runsFor({ metadata: { labels: { [AGENT_LABEL]: 'lab-coordinator' } } }, agent)).toBe(true);
    expect(runsFor({ metadata: { ownerReferences: [{ kind: 'ReplicaSet', name: 'rs-1' }] } }, agent, index)).toBe(true);
    expect(runsFor({ metadata: { ownerReferences: [{ kind: 'StatefulSet', name: 'sts-1' }] } }, agent, index)).toBe(false);
    expect(runsFor({ metadata: { ownerReferences: [{ kind: 'ReplicaSet', name: 'rs-1' }] } }, agent)).toBe(false);
    expect(runsFor({ metadata: { ownerReferences: [{ kind: 'Agent', name: 'lab-coordinator' }] } }, agent)).toBe(true);
    const loop = new Map([['ReplicaSet/a', [{ kind: 'ReplicaSet', name: 'a' }]]]);
    expect(runsFor({ metadata: { ownerReferences: [{ kind: 'ReplicaSet', name: 'a' }] } }, agent, loop)).toBe(false);
  });

  it('reads the owners of a namespace from its workloads, and leaves out one this account may not read', async () => {
    const client = {
      request: async (_m: string, p: string) => {
        if (p.endsWith('/replicasets')) return JSON.stringify({ items: [{ metadata: { name: 'rs-1', ownerReferences: [{ kind: 'Deployment', name: 'dep-1' }] } }, {}] });
        if (p.endsWith('/deployments')) throw new KubeError('forbidden', 403);
        return '{}';
      },
    } as unknown as KubeTransport;
    const owners = await readOwners(client, 'n');
    expect(owners.get('ReplicaSet/rs-1')).toEqual([{ kind: 'Deployment', name: 'dep-1' }]);
    expect(owners.has('Deployment/dep-1')).toBe(false);
    const broken = { request: async () => { throw new Error('socket'); } } as unknown as KubeTransport;
    await expect(readOwners(broken, 'n')).rejects.toThrow('socket');
  });

  it('lists pods sorted by name with their containers, and tolerates missing fields', () => {
    const rows = parsePods(pods, { kind: 'Moot', name: 'm', namespace: 'n' });
    expect(rows.map((r) => r.name)).toEqual(['', 'agent-a', 'lab-xyz', 'moot-b', 'unrelated']);
    expect(parsePods(pods, { kind: 'Agent', name: 'lab', namespace: 'n' }, new Map([['ReplicaSet/rs', [{ kind: 'Agent', name: 'lab' }]]])).map((r) => r.name)).toEqual(['lab-xyz']);
    expect(rows.find((r) => r.name === 'moot-b')?.containers).toEqual([{ name: 'app', ready: true, restarts: 2 }, { name: 'side', ready: false, restarts: 0 }]);
    expect(rows.find((r) => r.name === '')?.phase).toBe('Unknown');
    expect(parsePods('{}', { kind: 'Moot', name: 'm', namespace: 'n' })).toEqual([]);
    expect(parsePods(pods, { kind: 'Crew', name: 'lab', namespace: 'n' }).map((r) => r.name)).toEqual(['agent-a', 'moot-b']);
  });

  it('reads usage by pod and container', () => {
    const map = parseUsage(usage);
    expect(map.get('moot-b/app')).toEqual({ cpu: '5m', memory: '20Mi' });
    expect(parseUsage('{}').size).toBe(0);
  });

  const client = (metrics: 'ok' | KubeError | Error, events: 'ok' | 'fail' = 'ok'): KubeTransport => ({
    request: async (_m: string, p: string) => {
      if (p.startsWith('/api/v1/namespaces/n/pods')) return pods;
      if (p.startsWith('/apis/metrics.k8s.io')) {
        if (metrics !== 'ok') throw metrics;
        return usage;
      }
      if (events === 'fail') throw new Error('events refused');
      return JSON.stringify({ items: [{ type: 'Warning', reason: 'BackOff', message: 'restarting', count: 3, lastTimestamp: '2026-12-01T10:00:00Z' }] });
    },
  }) as unknown as KubeTransport;
  const target = { kind: 'Crew', name: 'lab', namespace: 'n' };

  it('adds usage when the metrics API answers', async () => {
    const view = await readRuntime(client('ok'), target);
    expect(view.metrics).toBe(true);
    expect(view.pods.find((p) => p.name === 'moot-b')?.containers[0]).toMatchObject({ cpu: '5m', memory: '20Mi' });
    expect(view.events).toHaveLength(1);
  });

  it('treats a missing metrics API or a failed events read as a state, and a transport failure as an error', async () => {
    expect((await readRuntime(client(new KubeError('no metrics', 404)), target)).metrics).toBe(false);
    expect((await readRuntime(client('ok', 'fail'), target)).events).toEqual([]);
    await expect(readRuntime(client(new Error('socket')), target)).rejects.toThrow('socket');
    expect(await runtimeOrError(client(new Error('socket')), target)).toEqual({ error: 'socket' });
    expect(await runtimeOrError(client('ok'), target)).toMatchObject({ metrics: true });
  });

  it('renders pods, containers, usage and events read-only, and says when usage or pods are missing', async () => {
    const html = renderRuntime(await readRuntime(client('ok'), target), target);
    for (const text of ['Read-only', 'agent-a', 'moot-b', '5m', '20Mi', 'BackOff', 'Restarts']) expect(html).toContain(text);
    expect(html).not.toContain('Usage is unavailable');
    expect(renderRuntime(await readRuntime(client(new KubeError('x', 403)), target), target)).toContain('Usage is unavailable');
    expect(renderRuntime({ pods: [], metrics: true, events: [] }, target)).toContain('No pods found for lab.');
    expect(renderRuntime({ error: '<b>no</b>' }, target)).toContain('Cannot read what lab runs: &lt;b&gt;no&lt;/b&gt;');
  });
});

describe('events, conditions and related objects', () => {
  it('asks for the events of one object, in its namespace or cluster-wide', () => {
    expect(eventsPath({ kind: 'Crew', name: 'lab', namespace: 'n' })).toBe('/api/v1/namespaces/n/events?fieldSelector=involvedObject.kind%3DCrew%2CinvolvedObject.name%3Dlab');
    expect(eventsPath({ kind: 'Moot', name: 'm', namespace: '' })).toMatch(/^\/api\/v1\/events\?/);
    expect(() => eventsPath({ kind: 'Crew', name: 'Bad Name', namespace: 'n' })).toThrow();
  });

  it('lists the newest events first, at most twenty, with defaults for missing fields', () => {
    const items = Array.from({ length: 25 }, (_, i) => ({ reason: `r${i}`, lastTimestamp: `2026-12-01T10:${String(i).padStart(2, '0')}:00Z` }));
    const rows = parseEvents(JSON.stringify({ items }));
    expect(rows).toHaveLength(20);
    expect(rows[0].reason).toBe('r24');
    const [bare] = parseEvents(JSON.stringify({ items: [{ eventTime: 'T1' }, { metadata: { creationTimestamp: 'T0' } }] }));
    expect(bare).toMatchObject({ type: 'Normal', reason: '', count: 1, at: 'T1' });
    expect(parseEvents('{}')).toEqual([]);
  });

  it('reads events through the client and renders them, escaped', async () => {
    const client = { request: async () => JSON.stringify({ items: [{ type: 'Warning', reason: 'Failed', message: '<x>', count: 2 }] }) } as unknown as KubeTransport;
    const html = renderEvents(await readEvents(client, { kind: 'Crew', name: 'lab', namespace: 'n' }));
    expect(html).toContain('Failed');
    expect(html).toContain('&lt;x&gt;');
    expect(renderEvents([])).toContain('No recent events.');
  });

  it('renders conditions with their tone, and related objects or the absence of any', () => {
    const html = renderConditions([{ type: 'Ready', status: 'True', reason: 'Ok', message: 'fine' }, { type: 'Degraded', status: 'False' }] as never);
    expect(html).toContain('This condition holds.');
    expect(html).toContain('This condition does not hold.');
    expect(renderConditions()).toContain('No conditions reported.');
    expect(renderRelated([])).toContain('Nothing else is related');
    expect(renderRelated([{ kind: 'Crew', name: 'lab', note: 'runs here' }, { kind: 'Agent', name: 'a' }])).toContain('runs here');
  });
});

describe("a Moot's page", () => {
  const crew = { name: 'lab', namespace: 'team-a', ready: true, phase: 'Ready' };
  const object = { metadata: { name: 'team-a' }, spec: { namespacePattern: 'moot-*' }, status: { namespace: 'team-a' } };
  const summary = { name: 'team-a', namespace: 'team-a', ready: true, doorAddress: 'moot-door.team-a.svc', issuer: 'https://idp.test', created: '2026-12-01T10:00:00Z', conditions: [] };
  const view = (over: Partial<MootView> = {}): MootView => ({ name: 'team-a', crews: [crew], context: 'ctx', events: [], object: object as never, summary: summary as never, ...over });

  it('shows the door, sign-in, crews and details, and its tabs', () => {
    const html = renderMootPage(view());
    for (const text of ['team-a', 'In ctx', 'moot-door.team-a.svc', 'people sign in at https://idp.test', 'moot-*', 'runs in this Moot', 'Overview', 'Live', 'Runtime']) expect(html).toContain(text);
    expect(MOOT_TABS).toEqual(['overview', 'live', 'runtime']);
    expect(html).not.toMatch(/namespace(?!Pattern)/i);
  });

  it('says who CrewForge acts as, in each state, and nothing before it is read', () => {
    expect(renderMootPage(view({ identity: { mode: 'oidc', issuerURL: 'https://idp.test/dex', signedIn: false } }))).toContain('Not signed in');
    expect(renderMootPage(view({ identity: { mode: 'oidc', issuerURL: 'https://idp.test/dex', signedIn: true, who: 'alice (idp.test)' } }))).toContain('Signed in as alice at idp.test');
    expect(renderMootPage(view({ identity: { mode: 'kubernetes', user: 'kube-admin' } }))).toContain('Acting as your kubeconfig user kube-admin');
    expect(renderMootPage(view({ identity: { mode: 'blocked', reason: 'No audience.' } }))).toContain('No token is sent: No audience.');
    expect(renderMootPage(view())).not.toContain('Acting as');
  });

  it('greys Sign In with its reason unless the door asks for a sign-in and there is none, and keeps Sign Out', () => {
    const signIn = (identity?: MootView['identity']) => mootButtons({ object: {} as never, crews: [crew] as never, identity }).find((b) => b.action === 'signIn');
    expect(signIn({ mode: 'oidc', issuerURL: 'https://idp.test', signedIn: false })?.disabled).toBeUndefined();
    expect(signIn({ mode: 'oidc', issuerURL: 'https://idp.test', signedIn: true })?.disabled).toBe('You are already signed in.');
    expect(signIn({ mode: 'kubernetes' })?.disabled).toContain('Kubernetes tokens');
    expect(signIn({ mode: 'blocked', reason: 'x' })?.disabled).toContain('not usable');
    expect(signIn(undefined)?.disabled).toContain('has not read');
    for (const identity of [undefined, { mode: 'kubernetes' } as const]) expect(mootButtons({ object: {} as never, crews: [crew] as never, identity }).find((b) => b.action === 'signOut')?.disabled).toBeUndefined();
  });

  it('offers Sign In and Sign Out beside the other actions', () => {
    const labels = mootButtons({ object: {} as never, crews: [crew] as never }).map((b) => b.label);
    expect(labels).toContain('Sign In to a Crew Identity Provider...');
    expect(labels).toContain('Sign Out of a Crew Identity Provider...');
  });

  it('shows a Moot the operator has not reported, and one that could not be read', () => {
    const bare = renderMootPage(view({ summary: undefined, object: undefined, crews: [] }));
    for (const text of ['Starting', 'not up yet', 'Kubernetes tokens', 'No crews in this Moot yet.']) expect(bare).toContain(text);
    expect(renderMootOverview(view({ error: '<boom>' }))).toContain('Cannot read the Moot team-a: &lt;boom&gt;');
  });

  it('says why the events are missing instead of leaving the section out', () => {
    const html = renderMootOverview(view({ eventsNote: 'No permission to read events.' }));
    expect(html).toContain('No permission to read events.');
    expect(html).not.toContain('No recent events.');
  });

  it('greys what cannot run, with the reason', () => {
    const none = mootButtons({ object: undefined, crews: [] });
    expect(none.filter((b) => b.disabled).map((b) => b.label)).toEqual(['Ask', 'Edit...', 'Memory', 'Sign In to a Crew Identity Provider...', 'Delete...']);
    expect(mootButtons({ object: object as never, crews: [crew] as never, identity: { mode: 'oidc', issuerURL: 'https://idp.test', signedIn: false } }).filter((b) => b.disabled)).toEqual([]);
  });

  it('shows the manifest on the Live tab in the chosen format, or says there is none', () => {
    expect(mootLiveBody(view({ object: undefined }), false, 'yaml')).toContain('not made this Moot object yet');
    expect(mootLiveObjects(view({ object: undefined }))).toEqual([]);
    expect(mootLiveBody(view(), false, 'yaml')).toContain('namespacePattern');
    expect(mootLiveBody(view(), false, 'json')).toContain('&quot;namespacePattern&quot;');
  });

  it('reads the Runtime tab from the Moot space, or says nothing runs yet', async () => {
    expect(await mootRuntimeBody(view({ summary: undefined }), {} as never)).toContain('has not set up this Moot yet');
    const client = { request: async (_m: string, p: string) => (p.includes('/pods') && !p.includes('metrics') ? pods : '{"items":[]}') } as unknown as KubeTransport;
    const html = await mootRuntimeBody(view(), client);
    expect(html).toContain('agent-a');
    const failing = { request: async () => { throw new Error('refused'); } } as unknown as KubeTransport;
    expect(await mootRuntimeBody(view(), failing)).toContain('Cannot read what team-a runs: refused');
  });
});

describe('the Moot crew table', () => {
  const head = ['Crew', 'Status', 'Agents ready', 'Last deploy', 'Activity'];

  it('drops the columns that are empty for every crew, and keeps Crew and Status', () => {
    const html = withoutEmptyColumns(head, [['a', 'Ready', '', '', ''], ['b', '', '', '', '']]);
    expect(html).toContain('<th');
    expect(html).not.toContain('Agents ready');
    expect(html).not.toContain('Activity');
    expect(html).toContain('>Status<');
  });

  it('keeps a column that one crew fills, and says when there are no crews', () => {
    const html = withoutEmptyColumns(head, [['a', 'Ready', '2/3', '', ''], ['b', 'Ready', '', '', '']]);
    expect(html).toContain('Agents ready');
    expect(html).not.toContain('Last deploy');
    expect(withoutEmptyColumns(head, [])).toContain('No crews in this Moot yet.');
  });
});
