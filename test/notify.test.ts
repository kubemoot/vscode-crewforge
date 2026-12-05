import { beforeEach, describe, expect, it, vi } from 'vitest';
import { oneLine, redact, showError, useErrorOutput } from '../src/views/notify';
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
    expect(fail('Apply failed with 2 conflicts: conflicts with "flux"')).toContain('belongs in git');
    expect(fail('a conflict of words, and a field manager in prose')).not.toContain('belongs in git');
    expect(fail('forbidden: User cannot patch moots')).toBe('kubectl apply failed: forbidden: User cannot patch moots');
    expect(applyFailure({ code: 127, stdout: '', stderr: '' })).toBe('kubectl apply failed: exit 127');
  });
});

describe('redact', () => {
  const jwt = 'eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJhbGljZSJ9.c2lnbmF0dXJl';

  it.each([
    ['a bearer token', 'request failed: Bearer abc.def-123_ghi', 'abc.def-123'],
    ['an Authorization header', 'Authorization: Bearer abc123xyz', 'abc123xyz'],
    ['a Basic Authorization header', 'authorization=Basic dXNlcjpwYXNz', 'dXNlcjpwYXNz'],
    ['a JWT', `token was ${jwt} here`, jwt.slice(0, 20)],
    ['a URL with userinfo', 'GET https://alice:hunter2@idp.test/dex failed', 'hunter2'],
    ['a token in a query', 'GET https://idp.test/cb?code=1&access_token=sekret123&x=2', 'sekret123'],
    ['a refresh token', 'refresh_token=r-123 rejected', 'r-123'],
  ])('takes out %s', (_why, text, secret) => {
    const out = redact(text);
    expect(out).not.toContain(secret);
    expect(out).toContain('[redacted]');
  });

  it('leaves an ordinary error as it is', () => {
    expect(redact('kubectl apply failed: forbidden: User "x" cannot patch moots at https://k8s.test:6443/apis')).toBe('kubectl apply failed: forbidden: User "x" cannot patch moots at https://k8s.test:6443/apis');
  });

  it('keeps tokens out of the output channel and the notification', async () => {
    resetFake();
    const lines: string[] = [];
    useErrorOutput({ appendLine: (l) => void lines.push(l), show: () => undefined });
    await showError(new Error(`call failed with Bearer abc123\nand ${jwt} at https://u:p@host.test`));
    expect(JSON.stringify([lines, recorded.errors])).not.toMatch(/abc123|eyJ|u:p@/);
  });
});
