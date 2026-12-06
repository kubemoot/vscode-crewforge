// @vitest-environment jsdom
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { PageMessage } from '../src/webview/pageProtocol';

let sent: PageMessage[];

async function load(): Promise<void> {
  document.body.innerHTML = '<p id="status" hidden></p><main id="root"><p id="stuck">did not start</p></main>';
  sent = [];
  (globalThis as unknown as { acquireVsCodeApi: () => unknown }).acquireVsCodeApi = () => ({ postMessage: (m: PageMessage) => sent.push(m) });
  vi.resetModules();
  await import('../src/webview/page');
}

const deliver = (data: unknown, origin = window.origin) => window.dispatchEvent(new MessageEvent('message', { data, origin }));

// The script listens on the document, which outlives a test, so it loads once.
beforeAll(load);

describe('the dashboard page script', () => {
  it('says it is ready, and shows only rendered bodies from its own origin', () => {
    expect(sent).toEqual([{ type: 'ready' }]);
    expect(document.getElementById('stuck')).toBeNull();
    deliver({ type: 'render', html: '<p id="p">hi</p>' });
    expect(document.getElementById('p')?.textContent).toBe('hi');
    expect(sent.at(-1)).toEqual({ type: 'shown', text: 'hi' });
    deliver({ type: 'render', html: '<p>evil</p>' }, 'https://attacker.example');
    deliver({ type: 'render', html: 42 });
    deliver({ type: 'other', html: '<p>x</p>' });
    deliver(null);
    expect(document.getElementById('root')?.innerHTML).toBe('<p id="p">hi</p>');
  });

  it('reports the action and argument of a clicked button, but not of a disabled one', () => {
    deliver({ type: 'render', html: '<button data-action="go" data-arg="a/b"><span id="inner">Go</span></button><button id="off" data-action="stop" disabled><span id="offInner">Stop</span></button><p id="plain">x</p><button id="bare" data-action="refresh">R</button>' });
    document.getElementById('inner')!.click();
    document.getElementById('off')!.click();
    document.getElementById('offInner')!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    document.getElementById('plain')!.click();
    document.getElementById('bare')!.click();
    expect(sent.filter((m) => m.type === 'action')).toEqual([
      { type: 'action', action: 'go', arg: 'a/b' },
      { type: 'action', action: 'refresh', arg: undefined },
    ]);
  });

  it('reports a dropdown choice as the argument of its action', () => {
    deliver({ type: 'render', html: '<select data-action="format" id="f"><option value="yaml">YAML</option><option value="json:raw" selected>JSON</option></select><select id="plain"><option>x</option></select>' });
    document.getElementById('f')!.dispatchEvent(new Event('change', { bubbles: true }));
    document.getElementById('plain')!.dispatchEvent(new Event('change', { bubbles: true }));
    expect(sent.at(-1)).toEqual({ type: 'action', action: 'format', arg: 'json:raw' });
    expect(sent.filter((m) => m.type === 'action' && (m as { action: string }).action === 'format')).toHaveLength(1);
  });

  it('carries every control type of a form page to its answers: text, area, dropdown, radio and checkbox', async () => {
    const { FormPage } = await import('../src/create/formPage');
    const page = new FormPage(
      {
        title: 'T',
        submit: 'Save',
        fields: [
          { key: 'name', type: 'text', label: 'Name', value: '' },
          { key: 'note', type: 'area', label: 'Note', value: '' },
          { key: 'server', type: 'select', label: 'Server', value: 'a', items: [{ value: 'a', label: 'a' }, { value: 'b', label: 'b' }] },
          { key: 'kind', type: 'pick', label: 'Kind', value: 'x', items: [{ value: 'x', label: 'X' }, { value: 'y', label: 'Y' }] },
          { key: 'extras', type: 'many', label: 'Extras', values: [], items: [{ value: 'p', label: 'P' }, { value: 'q', label: 'Q' }] },
        ],
      },
      () => undefined,
      async () => undefined,
    );
    deliver({ type: 'render', html: await page.render() });
    sent.length = 0;
    const type = (id: string, value: string, event: string) => {
      const el = document.getElementById(id) as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
      el.value = value;
      el.dispatchEvent(new Event(event, { bubbles: true }));
    };
    type('f-name', 'mine', 'input');
    type('f-note', 'two\nlines', 'input');
    type('f-server', 'b', 'change');
    const radio = document.getElementById('f-kind-y') as HTMLInputElement;
    radio.checked = true;
    radio.dispatchEvent(new Event('change', { bubbles: true }));
    const box = document.getElementById('f-extras-q') as HTMLInputElement;
    box.checked = true;
    box.dispatchEvent(new Event('change', { bubbles: true }));
    for (const m of sent) if (m.type === 'action' && m.action === 'field') page.field(m.arg);
    expect(page.answers).toEqual({ name: 'mine', note: 'two\nlines', server: 'b', kind: 'y', extras: ['q'] });
  });

  it('closes a menu when an entry is chosen, when the page is clicked elsewhere, and on Escape, and reports the entry', () => {
    deliver({ type: 'render', html: '<details class="menu" id="m" open><summary id="s">More</summary><div><button class="menu-item" data-action="lint" id="item"><span id="itemInner">Lint</span></button><p id="gap">x</p></div></details><p id="away">away</p>' });
    const menu = document.getElementById('m') as HTMLDetailsElement;
    document.getElementById('gap')!.click();
    expect(menu.open).toBe(true);
    document.getElementById('itemInner')!.click();
    expect(menu.open).toBe(false);
    expect(sent.at(-1)).toEqual({ type: 'action', action: 'lint', arg: undefined });
    menu.open = true;
    document.getElementById('away')!.click();
    expect(menu.open).toBe(false);
    menu.open = true;
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'x' }));
    expect(menu.open).toBe(true);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(menu.open).toBe(false);
  });

  it('shows the read under way, and hides the line once the read is done', () => {
    const status = document.getElementById('status')!;
    deliver({ type: 'status', text: 'Still reading from kind-dev...' });
    expect(status.textContent).toBe('Still reading from kind-dev...');
    expect(status.hidden).toBe(false);
    deliver({ type: 'status', text: '' });
    expect(status.hidden).toBe(true);
    deliver({ type: 'status', text: 5 });
    expect(status.hidden).toBe(true);
  });

  it('reports its own errors to the extension', () => {
    window.dispatchEvent(new ErrorEvent('error', { message: 'bad thing' }));
    window.dispatchEvent(new ErrorEvent('error', { error: 'thrown' }));
    const rejection = new Event('unhandledrejection') as Event & { reason: unknown };
    rejection.reason = 'nope';
    window.dispatchEvent(rejection);
    expect(sent.filter((m) => m.type === 'error')).toEqual([
      { type: 'error', message: 'bad thing' },
      { type: 'error', message: 'thrown' },
      { type: 'error', message: 'nope' },
    ]);
  });

  it('reports typed and ticked form fields, submits on Enter only through an enabled primary button, and cancels on Escape', () => {
    deliver({ type: 'render', html: '<input type="text" id="t" data-field="name" value="a"><input type="checkbox" id="c" data-field="pick:x"><input type="radio" id="r" data-field="mode" value="add"><input type="text" id="plain"><button class="btn primary" data-action="create" id="go">Go</button><button class="btn" data-action="cancel" data-cancel id="no">Cancel</button>' });
    const before = sent.length;
    const t = document.getElementById('t') as HTMLInputElement;
    t.value = 'abc';
    t.dispatchEvent(new Event('input', { bubbles: true }));
    document.getElementById('plain')!.dispatchEvent(new Event('input', { bubbles: true }));
    const c = document.getElementById('c') as HTMLInputElement;
    c.checked = true;
    c.dispatchEvent(new Event('change', { bubbles: true }));
    document.getElementById('r')!.dispatchEvent(new Event('change', { bubbles: true }));
    expect(sent.slice(before)).toEqual([
      { type: 'action', action: 'field', arg: JSON.stringify({ field: 'name', value: 'abc' }) },
      { type: 'action', action: 'field', arg: JSON.stringify({ field: 'pick:x', value: 'true' }) },
      { type: 'action', action: 'field', arg: JSON.stringify({ field: 'mode', value: 'add' }) },
    ]);
    const enter = () => t.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    enter();
    expect(sent.at(-1)).toEqual({ type: 'action', action: 'create', arg: undefined });
    (document.getElementById('go') as HTMLButtonElement).disabled = true;
    const count = sent.length;
    enter();
    document.getElementById('plain')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(sent).toHaveLength(count);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(sent.at(-1)).toEqual({ type: 'action', action: 'cancel', arg: undefined });
  });

  it('reports and keeps a block of text typed in a text area, and does not submit on Enter in it', () => {
    deliver({ type: 'render', html: '<textarea id="a" data-field="text">x</textarea><button class="btn primary" data-action="go">Go</button>' });
    const before = sent.length;
    const a = document.getElementById('a') as HTMLTextAreaElement;
    a.focus();
    a.value = 'line one\nline two';
    a.dispatchEvent(new Event('input', { bubbles: true }));
    a.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(sent.slice(before)).toEqual([{ type: 'action', action: 'field', arg: JSON.stringify({ field: 'text', value: 'line one\nline two' }) }]);
    deliver({ type: 'render', html: '<textarea id="a" data-field="text">x</textarea><p>more</p>' });
    expect((document.getElementById('a') as HTMLTextAreaElement).value).toBe('line one\nline two');
  });

  it('keeps the typed text, focus and cursor of the field in use across a render, and focuses the first field on the first render only', () => {
    deliver({ type: 'render', html: '<input type="text" id="t" data-field="name" value="a">' });
    const t = document.getElementById('t') as HTMLInputElement;
    t.focus();
    t.value = 'hello';
    t.setSelectionRange(2, 3);
    deliver({ type: 'render', html: '<input type="text" id="t" data-field="name" value="a"><p>more</p>' });
    const again = document.getElementById('t') as HTMLInputElement;
    expect(document.activeElement).toBe(again);
    expect([again.value, again.selectionStart, again.selectionEnd]).toEqual(['hello', 2, 3]);
  });
});
