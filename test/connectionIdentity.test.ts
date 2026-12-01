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
