const REDACTED = '[redacted]';

/** The shapes of a secret that can ride along in a text that is shown or logged, each replaced by the same words. */
const SECRETS: [RegExp, string][] = [
  [/(authorization\s*[:=]\s*)[^\s,;"']+(\s+[^\s,;"']+)?/gi, `$1${REDACTED}`],
  [/\bbearer\s+[\w.~+/=-]+/gi, `Bearer ${REDACTED}`],
  [/\beyJ[\w-]+\.[\w-]+\.[\w-]*/g, REDACTED],
  [/(:\/\/)[^/\s@]*@/g, `$1${REDACTED}@`],
  [/\b((?:access_|id_|refresh_)?token|client_secret|password|code|state|code_verifier)=[^&\s"']+/gi, `$1=${REDACTED}`],
];

/** A text with its tokens, passwords, sign-in codes and credentials taken out: the one function every shown or logged error goes through. */
export function redact(text: string): string {
  return SECRETS.reduce((out, [pattern, to]) => out.replace(pattern, to), text);
}
