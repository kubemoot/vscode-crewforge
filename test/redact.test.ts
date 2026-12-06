import { describe, expect, it } from 'vitest';
import { redact as identityRedact } from '../src/identity/errors';
import { mootNameProblem } from '../src/k8s/paths';
import { redact } from '../src/redact';
import { redact as notifyRedact } from '../src/views/notify';

const JWT = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2ln';

describe('redact', () => {
  it('is one function for the notifications and the sign-in errors', () => {
    expect(notifyRedact).toBe(redact);
    expect(identityRedact).toBe(redact);
  });

  it('takes out every secret shape of both former implementations', () => {
    expect(redact(`Authorization: Bearer abc.def`)).toBe('Authorization: [redacted]');
    expect(redact('sent bearer abc123 here')).toBe('sent Bearer [redacted] here');
    expect(redact(`jwt ${JWT} end`)).toBe('jwt [redacted] end');
    expect(redact('https://user:pw@host/x')).toBe('https://[redacted]@host/x');
    expect(redact('a?token=1&password=2&client_secret=3&id_token=4&access_token=5&refresh_token=6')).toBe(
      'a?token=[redacted]&password=[redacted]&client_secret=[redacted]&id_token=[redacted]&access_token=[redacted]&refresh_token=[redacted]',
    );
    expect(redact('/cb?code=abc&state=xyz&code_verifier=q&x=1')).toBe('/cb?code=[redacted]&state=[redacted]&code_verifier=[redacted]&x=1');
  });

  it('leaves ordinary text alone', () => {
    expect(redact('The operator would not save the fact (too long).')).toBe('The operator would not save the fact (too long).');
  });
});

describe('mootNameProblem', () => {
  it('ignores surrounding space, and says the rule for a bad name', () => {
    expect(mootNameProblem('  lab  ')).toBeUndefined();
    expect(mootNameProblem('Not Valid')).toMatch(/Moot name.*lowercase letters/);
    expect(mootNameProblem('')).toBeDefined();
  });
});

describe('plainServerText', () => {
  it('turns the raw plain-HTTP-to-HTTPS answer into a sentence, and redacts what it keeps', async () => {
    const { plainServerText } = await import('../src/redact');
    expect(plainServerText('400: Client sent an HTTP request to an HTTPS server.')).toBe('The address is a service that speaks HTTPS, but the request went over plain HTTP. Use its https address.');
    expect(plainServerText('fine')).toBe('fine');
  });
});
