import { beforeEach, describe, expect, it, vi } from 'vitest';
import { crewButtons } from '../src/dashboard/crewPage';
import type { CrewVitals } from '../src/dashboard/crewVitals';
import { renderFitnessPage } from '../src/dashboard/fitnessPage';
import { unreachable } from '../src/discussion/availability';
import { showError } from '../src/views/notify';
import { UnreachableNotice } from '../src/views/unreachable';
import { ConnectionError, CredentialsError, isConnectionProblem, KubeError, type KubeClient } from '../src/k8s/request';
import type { SourceEntry, SourceService } from '../src/source/service';
import { CrewTreeProvider } from '../src/views/crewTree';
import { SourceTreeProvider } from '../src/views/sourceTree';
import { errorDetail, errorItems, rawDetail } from '../src/views/errors';
import { recorded, resetFake } from './vscodeFake';

const refused = new ConnectionError('No response from context lab at https://127.0.0.1:6443. Is the cluster running?', 'connect ECONNREFUSED 127.0.0.1:6443');

beforeEach(resetFake);

describe('an unreachable cluster, everywhere', () => {
  it('keeps the raw error for the tooltip only when it says more', () => {
    expect(rawDetail(refused)).toBe('connect ECONNREFUSED 127.0.0.1:6443');
    expect(errorDetail(refused)).toBe('No response from context lab at https://127.0.0.1:6443. Is the cluster running?\n\nDetails: connect ECONNREFUSED 127.0.0.1:6443');
    const repeated = new KubeError('Not found. GET /x returned 404', 404, 'GET /x returned 404');
    expect(rawDetail(repeated)).toBeUndefined();
    expect(errorDetail(repeated)).toBe('Not found. GET /x returned 404');
    expect(errorDetail(new Error('plain'))).toBe('plain');
  });

  it('knows which errors another context may fix', () => {
    expect(isConnectionProblem(refused)).toBe(true);
    expect(isConnectionProblem(new CredentialsError('no login'))).toBe(true);
    expect(isConnectionProblem(new KubeError('who are you', 401))).toBe(true);
    expect(isConnectionProblem(new KubeError('not you', 403))).toBe(false);
    expect(isConnectionProblem(new KubeError('gone', 404))).toBe(false);
    expect(isConnectionProblem(new Error('x'))).toBe(false);
  });

  it('shows the plain message in a tree, the raw one on hover, and Select Kubernetes Context under it', () => {
    expect(errorItems(refused)).toEqual([
      { kind: 'message', text: 'No response from context lab at https://127.0.0.1:6443.', detail: errorDetail(refused) },
      { kind: 'message', text: 'Select Kubernetes Context...', detail: 'Pick another context from the kubeconfig.', icon: 'server-environment', command: { command: 'crewforge.selectContext', title: 'Select Kubernetes Context' } },
    ]);
    expect(errorItems(new Error('Bad YAML. More.'))).toEqual([{ kind: 'message', text: 'Bad YAML.', detail: 'Bad YAML. More.' }]);
  });

  it('lists Moots as the plain error and the action that may fix it', async () => {
    const client = { request: () => Promise.reject(refused), stream: () => Promise.reject(refused) } as unknown as KubeClient;
    const tree = new CrewTreeProvider(() => ({ source: '/k', context: 'lab', client }));
    const told: [string, string | undefined][] = [];
    tree.onLoaded = (state, reason) => told.push([state, reason]);
    // No rows: the view's welcome text says it, and the extension notifies once with Retry.
    expect(await tree.getChildren()).toEqual([]);
    expect(told).toEqual([['unreachable', 'No response from context lab at https://127.0.0.1:6443. Is the cluster running?']]);
  });

  it('keeps an error that another context cannot fix as a row, and says "empty" for a cluster with nothing in it', async () => {
    const forbidden = { request: () => Promise.reject(new KubeError('You may not list crews. GET /x returned 403', 403)), stream: () => Promise.reject(new Error('x')) } as unknown as KubeClient;
    const tree = new CrewTreeProvider(() => ({ source: '/k', context: 'lab', client: forbidden }));
    const states: string[] = [];
    tree.onLoaded = (state) => states.push(state);
    const rows = (await tree.getChildren()).map((n) => tree.getTreeItem(n).label);
    expect(rows.length).toBeGreaterThan(0);
    expect(states).toEqual(['ready']);
  });

  it('notifies once for a reason, again for a new one or after it cleared, and Retry refreshes the Moots', async () => {
    const notice = new UnreachableNotice();
    recorded.warningAnswers.push('Retry', 'Select Kubernetes Context');
    notice.report('down');
    notice.report('down');
    await new Promise((r) => setTimeout(r, 0));
    expect(recorded.warnings).toEqual(['down']);
    expect(recorded.executed.map((e) => e.id)).toEqual(['crewforge.refreshCrews']);
    // Retry forgets what was said, so a failure that repeats is said again.
    notice.report('down');
    await new Promise((r) => setTimeout(r, 0));
    expect(recorded.executed.map((e) => e.id)).toEqual(['crewforge.refreshCrews', 'crewforge.selectContext']);
    notice.report('other');
    notice.report(undefined);
    notice.report('other');
    expect(recorded.warnings).toEqual(['down', 'down', 'other', 'other']);
  });

  it('offers Copy report on the notice, and copies a report without the address it names', async () => {
    const notice = new UnreachableNotice();
    recorded.warningAnswers.push('Copy report');
    notice.report('No response from context lab at https://10.1.2.3:6443.');
    await new Promise((r) => setTimeout(r, 0));
    expect(recorded.clipboard).toHaveLength(1);
    expect(recorded.clipboard[0]).toContain('CrewForge error report');
    expect(recorded.clipboard[0]).not.toContain('10.1.2.3');
    expect(recorded.executed).toEqual([]);
  });

  it('shows the same items in Crew Sources when a source cannot read its deployments', async () => {
    const service = { deployments: () => [] } as unknown as SourceService;
    const client = { request: () => Promise.reject(refused), stream: () => Promise.reject(refused) } as unknown as KubeClient;
    const tree = new SourceTreeProvider(service, () => ({ source: '/k', context: 'lab', client }));
    const nodes = await tree.loadDeployments({ source: { root: '/w/demo' } } as unknown as SourceEntry);
    const items = nodes.map((n) => tree.getTreeItem(n));
    expect(items.map((i) => i.label)).toEqual(['No response from context lab at https://127.0.0.1:6443.', 'Select Kubernetes Context...']);
    expect(items[1].command?.command).toBe('crewforge.selectContext');
    expect((items[1].iconPath as { id: string }).id).toBe('server-environment');
  });

  it('offers Select Kubernetes Context on the crew and fitness dashboards when they cannot read the cluster', () => {
    const v = { name: 'demo', context: 'lab', agents: [], agentsFrom: 'none', models: [], conversations: { total: 0, turns: 0, errors: [] }, deploymentError: refused.message } as unknown as CrewVitals;
    expect(crewButtons(v).at(-1)?.action).toBe('selectContext');
    expect(crewButtons({ ...v, deploymentError: undefined }).map((b) => b.action)).not.toContain('selectContext');
    const fitness = { crew: 'demo', title: 'demo', namespace: 'ns', runs: [], iterations: [], controls: { suspend: false, cancel: false } };
    expect(renderFitnessPage({ ...fitness, error: refused.message })).toContain('data-action="selectContext"');
    expect(renderFitnessPage(fitness)).not.toContain('selectContext');
  });

  it('says so in the chat without repeating itself', () => {
    expect(unreachable(refused)).toEqual({ state: 'unreachable', reason: refused.message });
    expect(unreachable(new Error('odd'))).toEqual({ state: 'unreachable', reason: 'Cannot reach the cluster: odd' });
  });

  it('offers Select Kubernetes Context on an error notification when another context may help', async () => {
    recorded.errorAnswers.push('Select Kubernetes Context');
    await showError(refused);
    expect(recorded.errors).toEqual([`CrewForge: ${refused.message}`]);
    await vi.waitFor(() => expect(recorded.executed.map((e) => e.id)).toEqual(['crewforge.selectContext']));
    recorded.errorAnswers.push(undefined);
    await showError(new KubeError('who', 401));
    await showError(new Error('plain'));
    expect(recorded.executed).toHaveLength(1);
    expect(recorded.errors.at(-1)).toBe('CrewForge: plain');
  });
});
