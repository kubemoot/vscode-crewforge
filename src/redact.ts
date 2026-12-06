const REDACTED = '[redacted]';

/** The shapes of a secret that can ride along in a text that is shown or logged, each replaced by the same words. */
const SECRETS: [RegExp, string][] = [
  [/(authorization\s*[:=]\s*)[^\s,;"']+(\s+[^\s,;"']+)?/gi, `$1${REDACTED}`],
  [/\bbearer\s+[\w.~+/=-]+/gi, `Bearer ${REDACTED}`],
  [/\beyJ[\w-]+\.[\w-]+\.[\w-]*/g, REDACTED],
  [/(:\/\/)[^/\s@]*@/g, `$1${REDACTED}@`],
  [/\b((?:access_|id_|refresh_)?token|client_secret|password|code|state|code_verifier)=[^&\s"']+/gi, `$1=${REDACTED}`],
];

/** What a server says that a person cannot act on, in words they can: the plain-HTTP-to-HTTPS answer of a proxy or ingress. */
const PLAIN_ANSWERS: [RegExp, string][] = [[/(\d{3}:?\s*)?Client sent an HTTP request to an HTTPS server\.?/i, 'The address is a service that speaks HTTPS, but the request went over plain HTTP. Use its https address.']];

/** A text a person reads: a known raw server answer turned into a plain sentence, then redacted. */
export function plainServerText(text: string): string {
  return redact(PLAIN_ANSWERS.reduce((out, [pattern, to]) => out.replace(pattern, to), text));
}

/** A text with its tokens, passwords, sign-in codes and credentials taken out: the one function every shown or logged error goes through. */
export function redact(text: string): string {
  return SECRETS.reduce((out, [pattern, to]) => out.replace(pattern, to), text);
}
