import * as crypto from 'node:crypto';
import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import { OidcError } from './errors';

/** The address the sign-in returns to: the loopback interface only, on a port the system picks. */
export const LOOPBACK_HOST = '127.0.0.1';
/** The host names a request to the listener may carry: the loopback address, or `localhost` as a forwarded port shows it. */
const LOOPBACK_NAMES = new Set(['127.0.0.1', 'localhost']);

/**
 * Maps the listener's local URL to the one the person's browser can reach. In a remote window
 * (WSL, SSH, a container) the browser is on another machine, and VS Code forwards the port and
 * returns the forwarded URL; in a local window it returns the URL as it is.
 */
export type Externalize = (local: string) => PromiseLike<string>;
const CALLBACK_PATH = '/callback';
/** How long a person has to finish signing in at the provider. A safety net: the normal path ends at the callback. */
export const SIGN_IN_TIMEOUT_MS = 5 * 60_000;

export interface Loopback {
  /** The redirect URI to send in the authorization request and the token exchange: the one the browser reaches. */
  redirectUri: string;
  /** The port the listener is on, on 127.0.0.1. */
  port: number;
  /** Resolves with the callback URL once the provider's answer arrives with the expected state. */
  callback: Promise<URL>;
  close(): void;
}

const PAGE = (text: string) =>
  `<!doctype html><html lang="en"><meta charset="utf-8"><title>CrewForge</title><body style="font-family:sans-serif;margin:3rem"><p>${text}</p></body></html>`;

const HEADERS = {
  'Content-Type': 'text/html; charset=utf-8',
  'Cache-Control': 'no-store',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'",
  'X-Content-Type-Options': 'nosniff',
};

/** Whether two strings are equal, taking the same time whatever they hold. */
export function sameSecret(a: string | null, b: string): boolean {
  if (a === null) return false;
  const x = crypto.createHash('sha256').update(a).digest();
  const y = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(x, y);
}

/**
 * Listens on 127.0.0.1 for the one redirect of one sign-in. A request is accepted only when its
 * Host is exactly this listener's own address or the address the browser was sent to (the
 * forwarded one in a remote window), so a page that rebinds a name to 127.0.0.1 is refused,
 * its path is the callback, and its `state` equals the one this sign-in sent. Anything else is
 * answered and ignored, so a stray request cannot end or hijack the sign-in. The listener closes
 * after the first accepted answer, on `signal`, or after `timeoutMs`.
 */
export async function startLoopback(expectedState: string, signal?: AbortSignal, timeoutMs = SIGN_IN_TIMEOUT_MS, externalize?: Externalize, makeServer: typeof http.createServer = http.createServer): Promise<Loopback> {
  let accept!: (url: URL) => void;
  let refuse!: (err: Error) => void;
  const callback = new Promise<URL>((resolve, reject) => {
    accept = resolve;
    refuse = reject;
  });
  callback.catch(() => undefined);
  let redirectUri: string;
  /** The Host values a request may carry. The listener's own are known as soon as it listens; the forwarded one is added when VS Code has made it. */
  const hosts = new Set<string>();
  const server = makeServer((req, res) => {
    const reply = (status: number, text: string) => {
      res.writeHead(status, HEADERS);
      res.end(PAGE(text));
    };
    // Host and method first, then a parse that cannot throw on a request line such as `//` or `//x:99999/`.
    const url = req.method === 'GET' && hosts.has(req.headers.host ?? '') ? parseTarget(req.url) : undefined;
    if (url?.pathname !== CALLBACK_PATH) return reply(404, 'Not found.');
    if (!sameSecret(url.searchParams.get('state'), expectedState)) return reply(400, 'This answer does not belong to a sign-in CrewForge started. Close this tab and try again.');
    const failed = url.searchParams.get('error');
    if (failed) {
      reply(400, 'The identity provider did not sign you in. Close this tab and return to VS Code.');
      refuse(new OidcError(`The identity provider refused the sign-in (${/^[\w.-]{1,64}$/.test(failed) ? failed : 'error'}).`));
      return;
    }
    reply(200, 'Return to VS Code to finish signing in. You can close this tab.');
    accept(url);
  });
  const timer = setTimeout(() => refuse(new OidcError('The sign-in was not finished in time. Try again.')), timeoutMs);
  const onAbort = () => refuse(new OidcError('The sign-in was cancelled.'));
  const close = () => {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
    server.close();
    // Connections still sending the page finish first; a kept-alive one is dropped.
    server.closeIdleConnections();
  };
  if (signal?.aborted) onAbort();
  else signal?.addEventListener('abort', onAbort, { once: true });
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, LOOPBACK_HOST, resolve);
    });
  } catch (err) {
    close();
    throw err;
  }
  const port = (server.address() as AddressInfo).port;
  for (const name of LOOPBACK_NAMES) hosts.add(`${name}:${port}`);
  try {
    // Setting up a forward can take a while: Cancel and the time limit still end it.
    redirectUri = await Promise.race([forwarded(`http://${LOOPBACK_HOST}:${port}${CALLBACK_PATH}`, externalize), callback.then(() => new Promise<never>(() => undefined))]);
  } catch (err) {
    close();
    throw err;
  }
  hosts.add(new URL(redirectUri).host);
  const done = callback.finally(close);
  done.catch(() => undefined);
  return { redirectUri, port, callback: done, close };
}

const NOT_LOOPBACK = 'CrewForge can sign in only where the browser reaches VS Code through a forwarded loopback port. This window forwards it elsewhere.';

/** The redirect URI the browser reaches, which must still be a plain HTTP loopback callback. */
async function forwarded(local: string, externalize?: Externalize): Promise<string> {
  let uri: string;
  try {
    uri = externalize ? await externalize(local) : local;
  } catch {
    throw new OidcError('CrewForge could not forward the sign-in port to your browser.');
  }
  if (!isLoopbackCallback(uri)) throw new OidcError(NOT_LOOPBACK);
  // The one string that was checked is the one sent in both requests.
  return new URL(uri).href;
}

function isLoopbackCallback(uri: string): boolean {
  if (!URL.canParse(uri) || /[?#]/.test(uri)) return false;
  const url = new URL(uri);
  return url.protocol === 'http:' && !url.username && !url.password && LOOPBACK_NAMES.has(url.hostname) && url.pathname === CALLBACK_PATH;
}

/** The request target as a URL, or undefined for one that is not a path (`//`, an absolute form). */
function parseTarget(target: string | undefined): URL | undefined {
  return target?.startsWith('/') && !target.startsWith('//') && URL.canParse(target, 'http://127.0.0.1') ? new URL(target, 'http://127.0.0.1') : undefined;
}
