import * as crypto from 'node:crypto';
import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import { OidcError } from './errors';

/** The address the sign-in returns to: the loopback interface only, on a port the system picks. */
export const LOOPBACK_HOST = '127.0.0.1';
const CALLBACK_PATH = '/callback';
/** How long a person has to finish signing in at the provider. A safety net: the normal path ends at the callback. */
export const SIGN_IN_TIMEOUT_MS = 5 * 60_000;

export interface Loopback {
  /** The redirect URI to register with the provider and send in the authorization request. */
  redirectUri: string;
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
 * Host is this listener's own address (a page that rebinds a name to 127.0.0.1 is refused),
 * its path is the callback, and its `state` equals the one this sign-in sent. Anything else is
 * answered and ignored, so a stray request cannot end or hijack the sign-in. The listener closes
 * after the first accepted answer, on `signal`, or after `timeoutMs`.
 */
export async function startLoopback(expectedState: string, signal?: AbortSignal, timeoutMs = SIGN_IN_TIMEOUT_MS): Promise<Loopback> {
  let accept!: (url: URL) => void;
  let refuse!: (err: Error) => void;
  const callback = new Promise<URL>((resolve, reject) => {
    accept = resolve;
    refuse = reject;
  });
  callback.catch(() => undefined);
  let redirectUri = '';
  const server = http.createServer((req, res) => {
    const reply = (status: number, text: string) => {
      res.writeHead(status, HEADERS);
      res.end(PAGE(text));
    };
    const url = new URL(req.url ?? '/', redirectUri);
    if (req.method !== 'GET' || req.headers.host !== new URL(redirectUri).host || url.pathname !== CALLBACK_PATH) return reply(404, 'Not found.');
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
  redirectUri = `http://${LOOPBACK_HOST}:${(server.address() as AddressInfo).port}${CALLBACK_PATH}`;
  const done = callback.finally(close);
  done.catch(() => undefined);
  return { redirectUri, callback: done, close };
}
