import { EventEmitter } from 'node:events';
import * as http from 'node:http';
import * as net from 'node:net';
import { describe, expect, it, vi } from 'vitest';
import { LOOPBACK_HOST, sameSecret, startLoopback } from '../src/identity/loopback';
import { visit } from './fakeProvider';

describe('startLoopback', () => {
  it('listens on 127.0.0.1 only, on a port the system picks', async () => {
    const a = await startLoopback('s');
    const b = await startLoopback('s');
    expect(a.redirectUri).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/callback$/);
    expect(new URL(a.redirectUri).hostname).toBe(LOOPBACK_HOST);
    expect(new URL(a.redirectUri).port).not.toBe(new URL(b.redirectUri).port);
    a.close();
    b.close();
  });

  it('resolves with the callback when the state is the one it sent', async () => {
    const l = await startLoopback('state-1');
    expect(await visit(`${l.redirectUri}?code=c&state=state-1`)).toBe(200);
    const url = await l.callback;
    expect(url.searchParams.get('code')).toBe('c');
  });

  it('refuses a wrong or missing state and keeps waiting for the right one', async () => {
    const l = await startLoopback('state-1');
    expect(await visit(`${l.redirectUri}?code=evil&state=other`)).toBe(400);
    expect(await visit(`${l.redirectUri}?code=evil`)).toBe(400);
    expect(await visit(`${l.redirectUri}?code=c&state=state-1`)).toBe(200);
    expect((await l.callback).searchParams.get('code')).toBe('c');
  });

  it('refuses a request whose Host is not its own address, and any other path or method', async () => {
    const l = await startLoopback('s');
    const port = new URL(l.redirectUri).port;
    expect(await visit(`${l.redirectUri}?code=c&state=s`, { Host: `attacker.example:${port}` })).toBe(404);
    expect(await visit(`http://127.0.0.1:${port}/other?state=s`)).toBe(404);
    expect(await visit(`${l.redirectUri}?code=c&state=s`)).toBe(200);
    await l.callback;
  });

  it('rejects with the OAuth error code only when the provider reports an error', async () => {
    const l = await startLoopback('s');
    const rejected = expect(l.callback).rejects.toThrow('(access_denied)');
    await visit(`${l.redirectUri}?error=access_denied&error_description=secret-eyJhbGciOi.eyJzdWIi.sig&state=s`);
    await rejected;
  });

  it('rejects at once when the signal is already aborted, and does not leave a listener open', async () => {
    const l = await startLoopback('s', AbortSignal.abort());
    await expect(l.callback).rejects.toThrow('cancelled');
    await expect(visit(`${l.redirectUri}?state=s`)).rejects.toThrow();
  });

  it('answers the browser with a page that does not claim the sign-in is done', async () => {
    const l = await startLoopback('s');
    const text = await new Promise<string>((resolve) => {
      http.get(`${l.redirectUri}?code=c&state=s`, (res) => {
        let body = '';
        res.on('data', (c) => (body += c));
        res.on('end', () => resolve(body));
      });
    });
    expect(text).toContain('Return to VS Code');
    expect(text).not.toContain('code=c');
    await l.callback;
  });

  it('rejects when cancelled or when the time is up, and stops listening', async () => {
    const controller = new AbortController();
    const l = await startLoopback('s', controller.signal);
    controller.abort();
    await expect(l.callback).rejects.toThrow('cancelled');
    await expect(visit(`${l.redirectUri}?state=s`)).rejects.toThrow();
    const slow = await startLoopback('s', undefined, 20);
    await expect(slow.callback).rejects.toThrow('not finished in time');
  });
});

describe('startLoopback in a remote window', () => {
  const external = (uri: string) => async () => uri;

  it('hands out the forwarded redirect URI, and listens only on 127.0.0.1', async () => {
    const l = await startLoopback('s', undefined, undefined, external('http://localhost:61234/callback'));
    expect(l.redirectUri).toBe('http://localhost:61234/callback');
    l.close();
  });

  it('accepts the loopback names with the forwarded port or its own port, and nothing else', async () => {
    const l = await startLoopback('s', undefined, undefined, external('http://localhost:61234/callback'));
    const real = l.port;
    const get = (host: string) => visit(`http://127.0.0.1:${real}/callback?code=c&state=wrong`, { Host: host });
    // A wrong state answers 400 once the Host is accepted, and 404 when it is not.
    for (const host of ['localhost:61234', `localhost:${real}`, `127.0.0.1:${real}`]) expect([host, await get(host)]).toEqual([host, 400]);
    const refused = ['127.0.0.1:61234', 'localhost:61235', 'evil.example:61234', 'localhost', '127.0.0.2:61234', `evil.example:${real}`, 'localhost:', 'LOCALHOST:61234x', 'localhost.:61234', '[::1]:61234', `[::1]:${real}`];
    for (const host of refused) expect([host, await get(host)]).toEqual([host, 404]);
    l.close();
  });

  it('completes a sign-in that arrives with the forwarded Host', async () => {
    const l = await startLoopback('state-1', undefined, undefined, external('http://localhost:61234/callback'));
    const real = l.port;
    expect(await visit(`http://127.0.0.1:${real}/callback?code=c&state=state-1`, { Host: 'localhost:61234' })).toBe(200);
    expect((await l.callback).searchParams.get('code')).toBe('c');
  });

  it.each([
    'https://abc.app.github.dev/callback',
    'http://example.org:61234/callback',
    'http://localhost:61234/other',
    'http://localhost:61234/callback?x=1',
    'http://localhost:61234/callback?',
    'http://localhost:61234/callback#',
    'http://user:pw@localhost:61234/callback',
    'not a url',
  ])('refuses %s as the forwarded address', async (uri) => {
    await expect(startLoopback('s', undefined, undefined, external(uri))).rejects.toThrow('forwarded loopback port');
  });

  it('accepts a forwarded address on the default port by its bare Host', async () => {
    const l = await startLoopback('s', undefined, undefined, external('http://localhost/callback'));
    expect(await visit(`http://127.0.0.1:${l.port}/callback?state=wrong`, { Host: 'localhost' })).toBe(400);
    l.close();
  });

  it('answers 404 to a request line that is not a path, without throwing, while the sign-in stays pending', async () => {
    const l = await startLoopback('s');
    for (const target of ['//', '//x:99999/callback', 'http://127.0.0.1/callback?state=s', '/callback/../x']) expect([target, await raw(l.port, target)]).toEqual([target, 404]);
    expect(await visit(`${l.redirectUri}?state=s&code=c`)).toBe(200);
    await l.callback;
  });

  it('answers a request that arrives while the forward is being made, without throwing', async () => {
    let release!: (uri: string) => void;
    let during = 0;
    const pending = startLoopback('s', undefined, undefined, (local) => {
      during = Number(new URL(local).port);
      return new Promise<string>((resolve) => (release = resolve));
    });
    await vi.waitFor(() => expect(during).toBeGreaterThan(0));
    expect(await raw(during, '//')).toBe(404);
    expect(await visit(`http://127.0.0.1:${during}/callback?state=wrong`)).toBe(400);
    release('http://localhost:61234/callback');
    (await pending).close();
  });

  it('closes the listener and says so when the forward cannot be made', async () => {
    let port = 0;
    await expect(
      startLoopback('s', undefined, undefined, async (local) => {
        port = Number(new URL(local).port);
        throw new Error('tunnel failed with secret-detail');
      }),
    ).rejects.toThrow('could not forward the sign-in port');
    await expect(visit(`http://127.0.0.1:${port}/callback`)).rejects.toThrow();
  });

  it('reports a listener that cannot start, and leaves nothing running', async () => {
    const fake = Object.assign(new EventEmitter(), { listen: () => queueMicrotask(() => fake.emit('error', new Error('EADDRNOTAVAIL'))), close: vi.fn(), closeIdleConnections: vi.fn() });
    await expect(startLoopback('s', undefined, undefined, undefined, (() => fake) as never)).rejects.toThrow('EADDRNOTAVAIL');
    expect(fake.close).toHaveBeenCalled();
  });

  it('stops waiting for the forward when the sign-in is cancelled', async () => {
    const controller = new AbortController();
    const pending = startLoopback('s', controller.signal, undefined, () => new Promise<string>(() => undefined));
    controller.abort();
    await expect(pending).rejects.toThrow('cancelled');
  });

  it('keeps the local port out of the redirect when the window is local', async () => {
    const l = await startLoopback('s', undefined, undefined, async (local) => local);
    expect(l.redirectUri).toBe(`http://127.0.0.1:${l.port}/callback`);
    l.close();
  });
});

/** Sends a request line as written, which an HTTP client library would not let a test do. */
function raw(port: number, target: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, '127.0.0.1', () => socket.write(`GET ${target} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: close\r\n\r\n`));
    let text = '';
    socket.on('data', (c) => (text += c));
    socket.on('end', () => resolve(Number(/^HTTP\/1\.1 (\d+)/.exec(text)?.[1] ?? 0)));
    socket.on('error', reject);
  });
}

describe('sameSecret', () => {
  it('compares equal and unequal values, and null', () => {
    expect(sameSecret('abc', 'abc')).toBe(true);
    expect(sameSecret('abc', 'abd')).toBe(false);
    expect(sameSecret('abc', 'abcd')).toBe(false);
    expect(sameSecret(null, 'abc')).toBe(false);
  });
});
