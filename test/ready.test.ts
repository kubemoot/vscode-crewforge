import { describe, expect, it } from 'vitest';
describe('an Agent is ready only from its own state', () => {
  it.each([
    ['status ready, Ready condition True, Running', { ready: true, phase: 'Running', conditions: [{ type: 'Ready', status: 'True' }] }, true],
    ['status ready with no phase and no condition', { ready: true }, true],
    ['status ready but the Ready condition is False', { ready: true, phase: 'Running', conditions: [{ type: 'Ready', status: 'False' }] }, false],
    ['status ready but the phase says the pod is pending', { ready: true, phase: 'Pending' }, false],
    ['status ready but the pod is in ImagePullBackOff', { ready: true, phase: 'ImagePullBackOff' }, false],
    ['status not ready', { ready: false, phase: 'Running' }, false],
    ['no status', undefined, false],
  ])('%s', async (_n, status, expected) => {
    const { agentReady } = await import('../src/crew/details');
    expect(agentReady({ metadata: { name: 'a' }, status } as never)).toBe(expected);
  });
});

describe('an agent is ready only when its pod is', () => {
  const agent = (name: string, ready: boolean) => ({ name, ready, capabilities: [], promptRefs: [], object: {} }) as never;
  const pods = (...items: { agent: string; ready: boolean; deleting?: boolean }[]) =>
    JSON.stringify({ items: items.map((p) => ({ metadata: { labels: { 'kubemoot.ai/agent': p.agent }, ...(p.deleting ? { deletionTimestamp: 'x' } : {}) }, status: { conditions: [{ type: 'Ready', status: p.ready ? 'True' : 'False' }] } })) });

  it('keeps an agent the operator calls ready not ready while its pod is not, and ready once the pod is', async () => {
    const { confirmedByPods } = await import('../src/crew/agentPods');
    const body = { current: pods({ agent: 'a', ready: false }) };
    const client = { request: async () => body.current };
    const [shown] = await confirmedByPods(client as never, 'ns', [agent('a', true)]);
    expect(shown.ready).toBe(false);
    body.current = pods({ agent: 'a', ready: true });
    expect((await confirmedByPods(client as never, 'ns', [agent('a', true)]))[0].ready).toBe(true);
    body.current = pods({ agent: 'a', ready: true, deleting: true });
    expect((await confirmedByPods(client as never, 'ns', [agent('a', true)]))[0].ready).toBe(false);
  });

  it('makes the deploy toast wait while the Agent status says ready but the pod does not', async () => {
    const { confirmedByPods } = await import('../src/crew/agentPods');
    const { readiness } = await import('../src/loop/ready');
    const crew = { name: 'c', namespace: 'ns', ready: true, phase: 'Ready', agents: 1 } as never;
    const client = { request: async () => pods({ agent: 'a', ready: false }) };
    const verdict = readiness({ crew, agents: await confirmedByPods(client as never, 'ns', [agent('a', true)]) });
    expect(verdict.state).not.toBe('ready');
    const up = { request: async () => pods({ agent: 'a', ready: true }) };
    expect(readiness({ crew, agents: await confirmedByPods(up as never, 'ns', [agent('a', true)]) }).state).toBe('ready');
  });

  it('trusts the operator when the pods cannot be read', async () => {
    const { confirmedByPods } = await import('../src/crew/agentPods');
    const client = { request: async () => { throw new Error('forbidden'); } };
    expect((await confirmedByPods(client as never, 'ns', [agent('a', true)]))[0].ready).toBe(true);
  });
});
