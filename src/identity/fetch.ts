import type * as http from 'node:http';
import * as https from 'node:https';
import { rootCertificates } from 'node:tls';
import { OidcError } from './errors';

const MAX_BYTES = 1_000_000;
const TIMEOUT_MS = 15_000;

/** The shape openid-client's `customFetch` has. */
export type OidcFetch = (url: string, options: { method: string; headers: Record<string, string>; body?: unknown; signal?: AbortSignal }) => Promise<Response>;

/**
 * A fetch for the identity provider that speaks HTTPS only, trusts the system's certificate
 * authorities plus the crew's own `caBundle`, follows no redirect and reads at most a megabyte.
 */
export function providerFetch(caBundle?: string, timeoutMs = TIMEOUT_MS): OidcFetch {
  const ca = caBundle?.trim() ? [...rootCertificates, caBundle] : undefined;
  return (url, options) =>
    new Promise<Response>((resolve, reject) => {
      const target = new URL(url);
      if (target.protocol !== 'https:') {
        reject(new OidcError('The identity provider must be reached over HTTPS.'));
        return;
      }
      const body = bodyText(options.body);
      const req: http.ClientRequest = https.request(target, { method: options.method, headers: options.headers, ca, signal: options.signal, timeout: timeoutMs }, (res) => readResponse(req, res, resolve, reject));
      req.on('timeout', () => req.destroy(new OidcError('The identity provider did not answer in time.')));
      req.on('error', reject);
      if (body) req.write(body);
      req.end();
    });
}

/** Collects the response up to the size limit, then resolves it; past the limit the request is destroyed. */
function readResponse(req: http.ClientRequest, res: http.IncomingMessage, resolve: (r: Response) => void, reject: (e: unknown) => void): void {
  const chunks: Buffer[] = [];
  let size = 0;
  const onData = (chunk: Buffer): void => {
    size += chunk.length;
    if (size > MAX_BYTES) req.destroy(new OidcError('The identity provider sent too much data.'));
    else chunks.push(chunk);
  };
  res.on('data', onData);
  res.on('end', () => resolve(new Response(Buffer.concat(chunks), { status: res.statusCode ?? 502, headers: headersOf(res.headers) })));
  res.on('error', reject);
}

/** The request body as text: openid-client sends a string or URLSearchParams. */
function bodyText(body: unknown): string | undefined {
  if (body === undefined) return undefined;
  return typeof body === 'string' ? body : (body as URLSearchParams).toString();
}

function headersOf(raw: Record<string, string | string[] | undefined>): Headers {
  const headers = new Headers();
  for (const [name, value] of Object.entries(raw)) {
    const values = [value ?? []].flat();
    for (const v of values) headers.append(name, v);
  }
  return headers;
}
