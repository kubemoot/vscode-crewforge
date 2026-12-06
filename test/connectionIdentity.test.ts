import { beforeEach, describe, expect, it } from 'vitest';
import { oidcClientId } from '../src/connection';
import { recorded, resetFake } from './vscodeFake';

beforeEach(() => resetFake());

describe('oidcClientId', () => {
  it('is crewforge unless the setting names another client, and ignores a blank setting', () => {
    expect(oidcClientId()).toBe('crewforge');
    recorded.settings.set('crewforge.oidcClientId', ' my-client ');
    expect(oidcClientId()).toBe('my-client');
    recorded.settings.set('crewforge.oidcClientId', '   ');
    expect(oidcClientId()).toBe('crewforge');
  });
});

describe('the identity a connection shows at a door that takes Kubernetes tokens', () => {
  it('names the ServiceAccount the setting names, and says so when the kubeconfig has no token to send', async () => {
    const { connect } = await import('../src/connection');
    const { setProvider } = await import('../src/identity/runtime');
    const { startFakeApi } = await import('./fakeApiServer');
    const api = await startFakeApi();
    try {
      recorded.settings.set('crewforge.kubeconfig', api.kubeconfig);
      setProvider({ sessionFor: async () => undefined, signIn: async () => ({ accessToken: 't', account: { label: 'a' } }), onDidChange: () => ({ dispose: () => undefined }) } as never);
      recorded.settings.set('crewforge.tokenServiceAccount', 'ops/crewforge');
      expect(await connect().identity?.view('team-a', 'lab-ops')).toMatchObject({ mode: 'kubernetes', serviceAccount: 'ops/crewforge' });
      recorded.settings.set('crewforge.tokenServiceAccount', '');
      const bare = await connect().identity?.view('team-a', 'lab-ops');
      expect(bare).toMatchObject({ mode: 'kubernetes' });
      expect(bare).not.toHaveProperty('serviceAccount');
    } finally {
      setProvider(undefined);
      await api.close();
    }
  });
});
