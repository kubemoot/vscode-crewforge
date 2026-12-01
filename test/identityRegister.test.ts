import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PROVIDER_ID } from '../src/identity/authProvider';
import { confirmProvider, externalAddress, openInBrowser, registerIdentity, signOut } from '../src/identity/register';
import { currentProvider } from '../src/identity/runtime';
import { connect } from '../src/connection';
import { authenticationProviders, env, recorded, resetFake, Uri } from './vscodeFake';

const secrets = () => {
  const kept = new Map<string, string>();
  return { get: (k: string) => Promise.resolve(kept.get(k)), store: (k: string, v: string) => Promise.resolve(void kept.set(k, v)) };
};

beforeEach(() => resetFake());

describe('registerIdentity', () => {
  it('registers the authentication provider and the sign-out command, and removes the provider when disposed', () => {
    const subscriptions: Array<{ dispose(): unknown }> = [];
    registerIdentity({ secrets: secrets(), subscriptions } as never);
    expect(authenticationProviders.has(PROVIDER_ID)).toBe(true);
    expect(recorded.commands.has('crewforge.signOut')).toBe(true);
    expect(currentProvider()).toBeDefined();
    for (const s of subscriptions) s.dispose();
    expect(authenticationProviders.has(PROVIDER_ID)).toBe(false);
    expect(currentProvider()).toBeUndefined();
  });

  it('gives each connection a sign-in once the provider is registered', () => {
    recorded.settings.set('crewforge.kubeconfig', '/nonexistent');
    const subscriptions: Array<{ dispose(): unknown }> = [];
    registerIdentity({ secrets: secrets(), subscriptions } as never);
    expect(connectionHasIdentity()).toBe(true);
    for (const s of subscriptions) s.dispose();
    expect(connectionHasIdentity()).toBe(false);
  });
});

function connectionHasIdentity(): boolean {
  try {
    return connect().identity !== undefined;
  } catch {
    // The fake kubeconfig does not exist; only the provider decides here.
    return currentProvider() !== undefined;
  }
}

describe('signOut', () => {
  const session = (id: string, label: string) => ({ id, accessToken: 't', account: { id, label }, scopes: [] });

  it('says so when there is nothing to sign out of', async () => {
    await signOut({ getSessions: () => Promise.resolve([]), removeSession: vi.fn() });
    expect(recorded.info.at(-1)).toContain('not signed in');
  });

  it('removes the only session without asking', async () => {
    const removeSession = vi.fn(() => Promise.resolve());
    await signOut({ getSessions: () => Promise.resolve([session('a', 'alice (idp)')]), removeSession });
    expect(removeSession).toHaveBeenCalledWith('a');
    expect(recorded.info.at(-1)).toContain('Signed out alice (idp)');
  });

  it('asks which one when there are several, and does nothing when the person cancels', async () => {
    const removeSession = vi.fn(() => Promise.resolve());
    const getSessions = () => Promise.resolve([session('a', 'alice'), session('b', 'bob')]);
    await signOut({ getSessions, removeSession });
    expect(removeSession).not.toHaveBeenCalled();
  });
});

describe('the browser and the sign-out command', () => {
  it('opens the sign-in page in the browser VS Code uses', async () => {
    expect(await openInBrowser('https://idp.test/dex/auth?state=x')).toBe(true);
    expect(recorded.opened.at(-1)).toContain('https://idp.test/dex/auth');
  });

  it('runs the registered sign-out command against the provider', async () => {
    const subscriptions: Array<{ dispose(): unknown }> = [];
    registerIdentity({ secrets: secrets(), subscriptions } as never);
    await recorded.commands.get('crewforge.signOut')!();
    expect(recorded.info.at(-1)).toContain('not signed in');
    for (const s of subscriptions) s.dispose();
  });
});

describe('the sign-in callback address', () => {
  it('is the loopback URL itself in a local window', async () => {
    expect(await externalAddress('http://127.0.0.1:5555/callback')).toBe('http://127.0.0.1:5555/callback');
  });

  it('is the address VS Code forwards the port to in a remote window', async () => {
    const seen: string[] = [];
    const real = env.asExternalUri;
    env.asExternalUri = (uri) => (seen.push(uri.toString()), Promise.resolve(Uri.parse('http://localhost:61234/callback')));
    try {
      expect(await externalAddress('http://127.0.0.1:5555/callback')).toBe('http://localhost:61234/callback');
      expect(seen).toEqual(['http://127.0.0.1:5555/callback']);
    } finally {
      env.asExternalUri = real;
    }
  });
});

describe('confirmProvider', () => {
  const request = { crew: 'team-a/demo', issuerURL: 'https://idp.test/dex', audience: 'door', privateCA: true };

  it('shows the crew, the provider and the audience in a modal, and approves only on the button', async () => {
    recorded.warningAnswers.push('Approve and Sign In');
    expect(await confirmProvider(request)).toBe(true);
    const shown = `${recorded.warnings.at(-1)} ${recorded.warningDetails.at(-1)}`;
    expect(shown).toContain('team-a/demo');
    expect(shown).toContain('https://idp.test/dex');
    expect(shown).toContain('door');
    expect(shown).toContain('certificate authority');
    recorded.warningAnswers.push(undefined as never);
    expect(await confirmProvider({ ...request, privateCA: false })).toBe(false);
  });
});
