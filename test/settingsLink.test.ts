import { beforeEach, describe, expect, it } from 'vitest';
import { openTokenSetting } from '../src/settingsLink';
import { env, recorded, resetFake } from './vscodeFake';

describe('Open Settings from Ask', () => {
  beforeEach(() => {
    resetFake();
    (env as { remoteName?: string }).remoteName = undefined;
  });

  it('searches the setting by its id, so the Settings editor lands on it', async () => {
    await openTokenSetting();
    expect(recorded.executed.map((e) => [e.id, e.args[0]])).toEqual([['workbench.action.openSettings', '@id:crewforge.tokenServiceAccount']]);
  });

  it('still searches the setting when the Remote tab cannot be opened', async () => {
    (env as { remoteName?: string }).remoteName = 'wsl';
    recorded.commandFails = 'workbench.action.openRemoteSettings';
    await openTokenSetting();
    expect(recorded.executed.map((e) => e.id)).toEqual(['workbench.action.openRemoteSettings', 'workbench.action.openSettings']);
  });

  it('opens the Remote tab first on a remote host, where a machine-scoped setting is edited, then searches on it', async () => {
    (env as { remoteName?: string }).remoteName = 'wsl';
    await openTokenSetting();
    expect(recorded.executed.map((e) => [e.id, e.args[0]])).toEqual([
      ['workbench.action.openRemoteSettings', undefined],
      ['workbench.action.openSettings', '@id:crewforge.tokenServiceAccount'],
    ]);
  });
});
