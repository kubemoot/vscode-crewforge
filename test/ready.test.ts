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
