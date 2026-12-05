import { describe, expect, it } from 'vitest';
import { describeFailure, OidcError, redact, SignInRequiredError } from '../src/identity/errors';

const JWT = 'eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJhIn0.c2lnbmF0dXJl';

describe('identity errors', () => {
  it('redacts tokens and secret parameters, also inside an OidcError message', () => {
    expect(redact(`bad ${JWT} at /cb?code=abc&refresh_token=zzz&x=1`)).toBe('bad [redacted] at /cb?code=[redacted]&refresh_token=[redacted]&x=1');
    expect(new OidcError(`failed with ${JWT}`).message).toBe('failed with [redacted]');
  });

  it('describes a failure by what CrewForge was doing and an error code, never the provider text', () => {
    const provider = Object.assign(new Error(`description ${JWT}`), { error: 'invalid_grant', error_description: JWT });
    const err = describeFailure(provider, 'sign you in');
    expect(err.message).toBe('CrewForge could not sign you in (invalid_grant). Check the identity provider settings of the crew and try again.');
    expect(err.code).toBe('invalid_grant');
    expect(describeFailure(new Error(`secret ${JWT}`), 'sign you in').message).not.toMatch(/secret|eyJ/);
    expect(describeFailure(Object.assign(new Error('x'), { code: 'bad code with spaces' }), 'sign you in').code).toBeUndefined();
  });

  it('passes an OidcError through unchanged', () => {
    const own = new OidcError('mine');
    expect(describeFailure(own, 'anything')).toBe(own);
  });

  it('names the crew and the provider in a sign-in request, nothing else', () => {
    const err = new SignInRequiredError('demo', 'https://idp.test/dex');
    expect(err.message).toBe('Sign in to ask the crew demo. Its door accepts people who sign in at https://idp.test/dex.');
  });
});
