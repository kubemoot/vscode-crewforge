import * as http from 'node:http';
import { describe, expect, it } from 'vitest';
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

describe('sameSecret', () => {
  it('compares equal and unequal values, and null', () => {
    expect(sameSecret('abc', 'abc')).toBe(true);
    expect(sameSecret('abc', 'abd')).toBe(false);
    expect(sameSecret('abc', 'abcd')).toBe(false);
    expect(sameSecret(null, 'abc')).toBe(false);
  });
});
