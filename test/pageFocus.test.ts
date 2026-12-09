// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';

async function loadAndShow(html: string): Promise<void> {
  document.body.innerHTML = '<p id="status" hidden></p><main id="root"><p id="stuck">did not start</p></main>';
  (globalThis as unknown as { acquireVsCodeApi: () => unknown }).acquireVsCodeApi = () => ({ postMessage: () => undefined });
  vi.resetModules();
  await import('../src/webview/page');
  window.dispatchEvent(new MessageEvent('message', { data: { type: 'render', html }, origin: window.origin }));
}

describe('the first render of a page', () => {
  it('focuses the field marked data-autofocus, and selects its text when it is marked data-select', async () => {
    await loadAndShow('<input id="name" type="text" value="old-name" data-autofocus data-select>');
    const input = document.getElementById('name') as HTMLInputElement;
    expect(document.activeElement).toBe(input);
    expect([input.selectionStart, input.selectionEnd]).toEqual([0, 8]);
  });

  it('focuses a field marked data-autofocus and leaves its text alone otherwise', async () => {
    await loadAndShow('<input id="name" type="text" value="old-name" data-autofocus>');
    const input = document.getElementById('name') as HTMLInputElement;
    expect(document.activeElement).toBe(input);
    expect(input.selectionStart).toBe(input.selectionEnd);
  });
});
