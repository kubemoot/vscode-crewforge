import { redact } from '../redact';

/** A sign-in failure said in words a person can act on. It never carries a token, a code or a response body. */
export class OidcError extends Error {
  constructor(
    message: string,
    /** The OAuth error code the provider gave (`invalid_grant`), when there was one. */
    readonly code?: string,
  ) {
    super(redact(message));
    this.name = 'OidcError';
  }
}

/** The crew's door checks who is asking and this window holds no sign-in for it yet. */
export class SignInRequiredError extends Error {
  constructor(
    readonly crew: string,
    readonly issuerURL: string,
  ) {
    super(`Sign in to ask the crew ${crew}. Its door accepts people who sign in at ${issuerURL}.`);
    this.name = 'SignInRequiredError';
  }
}

export { redact } from '../redact';

/**
 * Turns any failure of the sign-in protocol into a message that names what went wrong and
 * nothing the provider sent back: an OAuth error code at most, and a network error's code.
 */
export function describeFailure(err: unknown, doing: string): OidcError {
  if (err instanceof OidcError) return err;
  const code = typeof (err as { error?: unknown })?.error === 'string' ? (err as { error: string }).error : (err as { code?: unknown })?.code;
  const detail = typeof code === 'string' && /^[\w.-]{1,64}$/.test(code) ? ` (${code})` : '';
  return new OidcError(`CrewForge could not ${doing}${detail}. Check the identity provider settings of the crew and try again.`, detail ? String(code) : undefined);
}
