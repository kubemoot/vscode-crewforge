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
      if (req.url === '/redirect') {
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

  it.skipIf(!openssl)('follows no redirect', async () => {
    const reply = await providerFetch(ca)(`${base}/redirect`, { method: 'GET', headers: {} });
    expect(reply.status).toBe(302);
  });

  it('refuses plain HTTP', async () => {
    await expect(providerFetch()('http://localhost/x', { method: 'GET', headers: {} })).rejects.toThrow('HTTPS');
  });
});
