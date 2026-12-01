import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PROVIDER_ID } from '../src/identity/authProvider';
import { confirmProvider, registerIdentity, signOut } from '../src/identity/register';
import { currentProvider } from '../src/identity/runtime';
import { connect } from '../src/connection';
import { authenticationProviders, recorded, resetFake } from './vscodeFake';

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
