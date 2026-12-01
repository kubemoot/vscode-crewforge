import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as https from 'node:https';
import type { AddressInfo } from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { providerFetch } from '../src/identity/fetch';

let openssl = true;
try {
  execFileSync('openssl', ['version']);
} catch {
  openssl = false;
}

describe('providerFetch', () => {
  let server: https.Server;
  let ca = '';
  let base = '';

  beforeAll(async () => {
    if (!openssl) return;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crewforge-tls-'));
    const key = path.join(dir, 'k.pem');
    const crt = path.join(dir, 'c.pem');
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', crt, '-days', '1', '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost'], { stdio: 'ignore' });
    ca = fs.readFileSync(crt, 'utf8');
    server = https.createServer({ key: fs.readFileSync(key), cert: ca }, (req, res) => {
      if (req.url === '/echo') {
        let body = '';
        req.on('data', (c) => (body += c));
        req.on('end', () => {
          res.writeHead(200, { 'Set-Cookie': ['a=1', 'b=2'] });
          res.end(`${req.method} ${req.headers['content-type'] ?? ''} ${body}`);
        });
      } else if (req.url === '/big') {
        res.writeHead(200);
        res.write(Buffer.alloc(1_100_000));
        res.end();
      } else if (req.url === '/slow') {
        // Never answers: the request must give up on its own.
      } else if (req.url === '/redirect') {
        res.writeHead(302, { Location: '/ok' });
        res.end();
      } else {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end('{"ok":true}');
      }
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `https://localhost:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => server?.close());

  it.skipIf(!openssl)('trusts the crew CA bundle, and a provider whose certificate it does not trust is refused', async () => {
    const reply = await providerFetch(ca)(`${base}/x`, { method: 'GET', headers: {} });
    expect(await reply.json()).toEqual({ ok: true });
    await expect(providerFetch()(`${base}/x`, { method: 'GET', headers: {} })).rejects.toThrow();
  });

  it.skipIf(!openssl)('sends a form body, whether a string or URLSearchParams, and keeps every header value', async () => {
    const headers = { 'Content-Type': 'application/x-www-form-urlencoded' };
    const asString = await providerFetch(ca)(`${base}/echo`, { method: 'POST', headers, body: 'a=1' });
    expect(await asString.text()).toBe('POST application/x-www-form-urlencoded a=1');
    expect(asString.headers.get('set-cookie')).toContain('b=2');
    const asParams = await providerFetch(ca)(`${base}/echo`, { method: 'POST', headers, body: new URLSearchParams({ x: 'y z' }) });
    expect(await asParams.text()).toBe('POST application/x-www-form-urlencoded x=y+z');
  });

  it.skipIf(!openssl)('refuses an answer larger than a megabyte', async () => {
    await expect(providerFetch(ca)(`${base}/big`, { method: 'GET', headers: {} })).rejects.toThrow('too much data');
  });

  it.skipIf(!openssl)('gives up on a provider that does not answer in time', async () => {
    await expect(providerFetch(ca, 100)(`${base}/slow`, { method: 'GET', headers: {} })).rejects.toThrow('did not answer in time');
  });

  it.skipIf(!openssl)('follows no redirect', async () => {
    const reply = await providerFetch(ca)(`${base}/redirect`, { method: 'GET', headers: {} });
    expect(reply.status).toBe(302);
  });

  it('refuses plain HTTP', async () => {
    await expect(providerFetch()('http://localhost/x', { method: 'GET', headers: {} })).rejects.toThrow('HTTPS');
  });
});
