import { describe, expect, it } from 'vitest';
import { askForm, FormPage, type FormAnswers, type FormSpec } from '../src/create/formPage';
import { PagePanel } from '../src/dashboard/pagePanel';
import { recorded, resetFake, Uri } from './vscodeFake';

const spec: FormSpec = {
  title: 'Add Thing',
  intro: 'Say what it is.',
  submit: 'Create',
  fields: [
    { key: 'name', type: 'text', label: 'Name', hint: 'Lowercase.', value: '', check: (v) => (/^[a-z]+$/.test(v) ? undefined : 'Use lowercase letters.') },
    { key: 'note', type: 'area', label: 'Note', hint: 'Any text.', value: 'a\nb', check: (v) => (v.length > 20 ? 'Too long.' : undefined) },
    { key: 'kind', type: 'pick', label: 'Kind', items: [{ value: 'a', label: 'A', says: 'The first.' }, { value: 'b', label: 'B' }] },
    { key: 'extras', type: 'many', label: 'Extras', items: [{ value: 'x', label: 'X' }, { value: 'y', label: 'Y' }], values: ['x'] },
  ],
  validate: (a) => (a.name === 'taken' ? 'That name is taken.' : undefined),
};

function make() {
  const state: { done: (FormAnswers | undefined)[]; closed: number } = { done: [], closed: 0 };
  const page = new FormPage(spec, (a) => state.done.push(a), async () => void state.closed++);
  const send = (field: string, value: string) => page.field(JSON.stringify({ field, value }));
  return { page, state, send };
}

describe('the generic form page', () => {
  it('renders labelled controls with defaults, the intro, a disabled primary button with its reason, and Cancel', async () => {
    const { page } = make();
    const html = await page.render();
    expect(page.title()).toBe('Add Thing');
    expect(page.refreshMs()).toBeUndefined();
    expect(html).toContain('Say what it is.');
    expect(html).toContain('<label for="f-name">Name</label>');
    expect(html).toContain('data-autofocus');
    expect(html).toMatch(/type="radio" name="kind" id="f-kind-a" value="a" data-field="kind" checked/);
    expect(html).toContain('The first.');
    expect(html).toMatch(/type="checkbox" id="f-extras-x" value="x" data-field="extras:x" checked/);
    expect(html).toMatch(/data-action="submit"[^>]*disabled/);
    expect(html).toContain('Name: Use lowercase letters.');
    expect(html).toContain('data-cancel');
  });

  it('checks as the person types, shows the problem on a field with text, and enables the button when every answer passes', async () => {
    const { page, send } = make();
    send('name', 'Bad1');
    expect(await page.render()).toContain('aria-invalid="true"');
    send('name', 'good');
    expect(page.blocked).toBeUndefined();
    expect(await page.render()).not.toMatch(/data-action="submit"[^>]*disabled/);
    send('name', 'taken');
    expect(page.blocked).toBe('That name is taken.');
  });

  it('takes a pick and ticks, ignoring what the form did not offer and reports that are not field reports', () => {
    const { page, send } = make();
    send('kind', 'b');
    send('kind', 'zzz');
    send('extras:y', 'true');
    send('extras:x', 'false');
    send('nope', 'x');
    send('extras:zzz', 'true');
    page.field('not json');
    page.field(JSON.stringify({ field: 1, value: 'x' }));
    expect(page.answers).toMatchObject({ kind: 'b', extras: ['y'] });
    send('name', 'good');
    page.answers.kind = 'gone';
    expect(page.blocked).toContain('Kind: Choose one.');
  });

  it('hands the answers over on submit and closes; a refused submit says why on the page; Cancel and closing hand over nothing', async () => {
    const { page, state, send } = make();
    await page.actions.submit();
    expect(page.error).toBe('Name: Use lowercase letters.');
    expect(await page.render()).toContain('Name: Use lowercase letters.');
    send('name', 'good');
    send('note', 'x'.repeat(30));
    expect(page.blocked).toBe('Note: Too long.');
    expect(await page.render()).toContain('aria-invalid="true"');
    send('note', 'two\nlines');
    await page.actions.submit();
    expect(state.done).toEqual([{ name: 'good', note: 'two\nlines', kind: 'a', extras: ['x'] }]);
    expect(state.closed).toBe(1);
    page.closed();
    expect(state.done).toHaveLength(1);
    const again = make();
    await again.page.actions.cancel();
    expect(again.state.done).toEqual([undefined]);
    const gone = make();
    gone.page.closed();
    expect(gone.state.done).toEqual([undefined]);
  });

  it('renders a block of text first on a form with no other field, with no hint, and ignores a report with no argument', async () => {
    const page = new FormPage({ title: 'T', submit: 'Go', fields: [{ key: 'body', type: 'area', label: 'Body' }] }, () => undefined, async () => undefined);
    const html = await page.render();
    expect(html).toMatch(/<textarea id="f-body"[^>]*data-autofocus>/);
    expect(html).not.toContain('aria-invalid');
    page.field();
    expect(page.answers).toEqual({ body: '' });
    expect(page.blocked).toBeUndefined();
  });

  it('opens as a page and resolves with the answers, or with nothing when the tab is closed', async () => {
    resetFake();
    const pending = askForm(Uri.file('/ext') as never, 'form:test', spec);
    await PagePanel.press('form:test', 'field', JSON.stringify({ field: 'name', value: 'good' }));
    await PagePanel.press('form:test', 'submit');
    expect(await pending).toMatchObject({ name: 'good' });
    const second = askForm(Uri.file('/ext') as never, 'form:test', spec);
    recorded.panels.at(-1)?.dispose();
    expect(await second).toBeUndefined();
  });
});

describe('a dropdown field', () => {
  it('renders every item with the current one selected, takes only a listed value, and ends in the one button bar', async () => {
    const page = new FormPage({ title: 'T', submit: 'Save', fields: [{ key: 'server', type: 'select', label: 'Server', value: 'b', items: [{ value: 'a', label: 'a' }, { value: 'b', label: 'b' }] }] }, () => undefined, async () => undefined);
    const html = await page.render();
    expect(html).toContain('<select id="f-server" data-field="server"');
    expect(html).toContain('<option value="b" selected>');
    expect(html).toContain('class="actions bar"');
    page.field(JSON.stringify({ field: 'server', value: 'zzz' }));
    expect(page.answers.server).toBe('b');
    page.field(JSON.stringify({ field: 'server', value: 'a' }));
    expect(page.answers.server).toBe('a');
  });
});

describe('one problem, said once', () => {
  it('says "Fix the problem above" beside the button when the field already shows its problem, and the problem itself when it is not shown', async () => {
    const page = new FormPage({ title: 'T', submit: 'Save', fields: [{ key: 'a', type: 'text', label: 'A', check: (v) => (v === 'bad' ? 'Not that.' : undefined) }] }, () => undefined, async () => undefined);
    expect(await page.render()).not.toContain('disabled');
    page.field(JSON.stringify({ field: 'a', value: 'bad' }));
    const html = await page.render();
    expect(html.match(/Not that\./g)).toHaveLength(1);
    expect(html).toContain('Fix the problem above.');
  });
});

describe('defaults of a form field', () => {
  it('starts a dropdown on its first item and a tick list on none, and a tick list with no hint has no note', async () => {
    const spec = { title: 'T', submit: 'Go', fields: [{ key: 's', type: 'select' as const, label: 'S', items: [{ value: 'x', label: 'x' }, { value: 'y', label: 'y' }] }, { key: 'm', type: 'many' as const, label: 'M', items: [{ value: 'p', label: 'p' }] }] };
    const page = new FormPage(spec, () => undefined, async () => undefined);
    expect(page.answers).toEqual({ s: 'x', m: [] });
    expect(await page.render()).not.toContain('<p class="muted"></p>');
  });
});

describe('a form that applies its answers', () => {
  const fields: FormSpec['fields'] = [
    { key: 'fixed', type: 'note', label: 'Pattern', value: 'moot-*', reason: 'It cannot change.' },
    { key: 'name', type: 'text', label: 'Name', value: 'x' },
  ];
  it('shows a read-only field with its reason and ignores input to it', async () => {
    const page = new FormPage({ title: 'T', submit: 'Save', fields }, () => undefined, async () => undefined);
    page.field(JSON.stringify({ field: 'fixed', value: 'other' }));
    const html = await page.render();
    expect(html).toContain('moot-*');
    expect(html).toContain('It cannot change.');
    expect(page.answers.fixed).toBe('moot-*');
  });

  it('keeps the form open with the input and the error when the apply fails, and closes when it works', async () => {
    const results: (string | undefined)[] = ['The cluster refused it.', undefined];
    const state = { done: 0, closed: 0 };
    const page = new FormPage({ title: 'T', submit: 'Save', fields, apply: async () => results.shift() }, () => void state.done++, async () => void state.closed++);
    page.field(JSON.stringify({ field: 'name', value: 'mine' }));
    await page.actions.submit();
    expect(state).toEqual({ done: 0, closed: 0 });
    expect(page.answers.name).toBe('mine');
    expect(await page.render()).toContain('The cluster refused it.');
    await page.actions.submit();
    expect(state).toEqual({ done: 1, closed: 1 });
  });

  it('offers a link on a note that runs only the command the form offers', async () => {
    resetFake();
    const link = { label: 'Add one', command: 'crewforge.addThing' };
    const page = new FormPage({ title: 'T', submit: 'Go', fields: [{ key: 'm', type: 'note', label: 'Model', value: 'None yet', reason: 'Add one first.', answer: 'default', link }] }, () => undefined, async () => undefined);
    expect(await page.render()).toContain('data-arg="crewforge.addThing"');
    expect(page.answers.m).toBe('default');
    await page.actions.open('crewforge.other');
    await page.actions.open('crewforge.addThing');
    expect(recorded.executed.map((c) => c.id)).toEqual(['crewforge.addThing']);
  });

  it('ignores a second Save while the first is being applied', async () => {
    let release: (v?: string) => void = () => undefined;
    let calls = 0;
    const page = new FormPage({ title: 'T', submit: 'Save', fields: [{ key: 'name', type: 'text', label: 'Name', value: 'x' }], apply: () => (calls++, new Promise<string | undefined>((r) => (release = r))) }, () => undefined, async () => undefined);
    const first = page.actions.submit();
    await page.actions.submit();
    expect(calls).toBe(1);
    release(undefined);
    await first;
  });
});

describe('a form that changes something that exists', () => {
  const save: FormSpec = { title: 'Edit', submit: 'Save', needsChange: true, fields: [{ key: 'text', type: 'text', label: 'Text', value: 'old' }, { key: 'kind', type: 'select', label: 'Kind', items: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }], value: 'a' }, { key: 'extras', type: 'many', label: 'Extras', items: [{ value: 'x', label: 'X' }], values: [] }] };
  const open = () => {
    const done: (FormAnswers | undefined)[] = [];
    const page = new FormPage(save, (a) => done.push(a), async () => undefined);
    return { page, done, send: (field: string, value: string) => page.field(JSON.stringify({ field, value })) };
  };

  it('keeps Save off, saying so, until an answer differs from what the form opened with, and off again when put back', async () => {
    const { page, send } = open();
    expect(page.blocked).toBe('Nothing has changed yet.');
    expect(await page.render()).toMatch(/aria-describedby="why-submit" disabled>Save<\/button><span class="reason" id="why-submit">Nothing has changed yet\./);
    send('kind', 'b');
    expect(page.blocked).toBeUndefined();
    send('kind', 'a');
    expect(page.blocked).toBe('Nothing has changed yet.');
    send('extras:x', 'true');
    expect(page.blocked).toBeUndefined();
    send('extras:x', 'false');
    send('text', 'new');
    expect(page.blocked).toBeUndefined();
  });

  it('does not hand over unchanged answers on a refused submit', async () => {
    const { page, done } = open();
    await page.actions.submit();
    expect(done).toEqual([]);
    expect(page.error).toBe('Nothing has changed yet.');
  });

  it('is not asked of a form that creates', () => {
    const { page } = make();
    expect(page.blocked).toBeDefined();
    const create = new FormPage({ ...save, needsChange: undefined }, () => undefined, async () => undefined);
    expect(create.blocked).toBeUndefined();
  });
});
