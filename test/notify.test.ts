import { beforeEach, describe, expect, it, vi } from 'vitest';
import { oneLine, showError, useErrorOutput } from '../src/views/notify';
import { applyFailure } from '../src/moot/commands';
import { recorded, resetFake } from './vscodeFake';

describe('an error notification', () => {
  let lines: string[];
  let shown: number;

  beforeEach(() => {
    resetFake();
    lines = [];
    shown = 0;
    useErrorOutput({ appendLine: (l) => void lines.push(l), show: () => void (shown += 1) });
  });

  it('is one line with Show Output, and the whole text goes to the output channel', async () => {
    recorded.errorAnswers.push('Show Output');
    await showError(new Error('kubectl apply failed: forbidden\nnamespaces is forbidden for user x\nmore'));
    expect(recorded.errors).toEqual(['CrewForge: kubectl apply failed: forbidden']);
    expect(lines).toEqual(['Error: kubectl apply failed: forbidden\nnamespaces is forbidden for user x\nmore']);
    await vi.waitFor(() => expect(shown).toBe(1));
  });

  it('does not wait for the notification to be answered', async () => {
    recorded.errorAnswers.push(undefined);
    await showError(new Error('plain'));
    expect(recorded.errors).toEqual(['CrewForge: plain']);
    expect(shown).toBe(0);
  });

  it('keeps its one line when there is no output channel to show', async () => {
    useErrorOutput(undefined);
    await showError('a\nb');
    expect(recorded.errors).toEqual(['CrewForge: a']);
    expect(oneLine('  x  \ny')).toBe('x');
  });
});

describe('a failed Moot apply', () => {
  const fail = (stderr: string) => applyFailure({ code: 1, stdout: '', stderr });

  it('adds the Flux hint only when the error is about a field another manager owns', () => {
    expect(fail('Apply failed with 1 conflict: conflict with "flux-client-side-apply" using kubemoot.ai/v1alpha1: .spec.door')).toContain('belongs in git');
    expect(fail('the field manager owns it')).toContain('belongs in git');
    expect(fail('forbidden: User cannot patch moots')).toBe('kubectl apply failed: forbidden: User cannot patch moots');
    expect(applyFailure({ code: 127, stdout: '', stderr: '' })).toBe('kubectl apply failed: exit 127');
  });
});
