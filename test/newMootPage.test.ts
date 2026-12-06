import { describe, expect, it } from 'vitest';
import { NewMootPage, type CreateMoot } from '../src/moot/newMootPage';
import { recorded, resetFake } from './vscodeFake';

const make = (create: CreateMoot = async (name) => ({ name })) => {
  resetFake();
  const state = { closed: 0 };
  const page = new NewMootPage('admin@lab', create, async () => void state.closed++);
  const type = (value: string) => page.field(JSON.stringify({ field: 'name', value }));
  return { page, state, type };
};

describe('the New Moot form', () => {
  it('names the cluster, labels the name field, states the rules in one line with a titled link, and has Create and Cancel', async () => {
    const { page } = make();
    const html = await page.render();
    expect(page.title()).toBe('New Moot');
    expect(page.refreshMs()).toBeUndefined();
    expect(html).toContain('New Moot in admin@lab');
    expect(html).toContain('<label for="f-name">Name</label>');
    expect(html).toContain("Lowercase letters, digits and '-', up to 63 characters; it cannot be changed later.");
    expect(html).toContain('>Kubernetes naming rules</button>');
    expect(html).not.toContain('http');
    expect(html).toMatch(/data-action="make"[^>]*disabled/);
    expect(html).toContain('Enter a name.');
    expect(html).toContain('data-cancel');
    expect(html).toContain('data-autofocus');
  });

  it('offers the try-out box ticked by default with kmctl\'s warning, and sends the choice with the name', async () => {
    const seen: boolean[] = [];
    const { page, type } = make(async (name, anonymous) => (seen.push(anonymous), { name }));
    const html = await page.render();
    expect(html).toContain('Let anyone who can reach the door ask (for a try-out)');
    expect(html).toMatch(/data-field="anonymous"[^>]* checked/);
    expect(html).toContain('Before anyone else can reach');
    type('a');
    await page.actions.make();
    page.field(JSON.stringify({ field: 'anonymous', value: 'false' }));
    expect(await page.render()).not.toMatch(/data-field="anonymous"[^>]* checked/);
    page.field(JSON.stringify({ field: 'anonymous', value: 'maybe' }));
    expect(page.anonymous).toBe(false);
    await page.actions.make();
    expect(seen).toEqual([true, false]);
  });

  it('validates as the person types and enables Create when the name is a name', async () => {
    const { page, type } = make();
    type('Team A');
    expect(await page.render()).toContain('aria-invalid="true"');
    expect(page.blocked).toBeDefined();
    type('team-a');
    expect(await page.render()).not.toMatch(/data-action="make"[^>]*disabled/);
    page.field('nope');
    page.field(JSON.stringify({ field: 'other', value: 'x' }));
    expect(page.name).toBe('team-a');
  });

  it('creates the Moot and closes; a problem or a failure shows on the page and keeps it open', async () => {
    const { page, state, type } = make();
    await page.actions.make();
    expect(state.closed).toBe(0);
    type('team-a');
    await page.actions.make();
    expect(state.closed).toBe(1);
    const exists = make(async () => ({ problem: 'team-a already exists on admin@lab.' }));
    exists.type('team-a');
    await exists.page.actions.make();
    expect(await exists.page.render()).toContain('already exists on admin@lab.');
    expect(exists.state.closed).toBe(0);
    const failing = make(async () => Promise.reject(new Error('forbidden')));
    failing.type('team-a');
    await failing.page.actions.make();
    expect(failing.page.error).toBe('forbidden');
    const odd = make(async () => Promise.reject('x'));
    odd.type('team-a');
    await odd.page.actions.make();
    expect(odd.page.error).toBe('x');
    expect(recorded.errors).toEqual([]);
  });

  it('opens the naming rules in the browser, and Cancel closes', async () => {
    const { page, state } = make();
    await page.actions.learnNames();
    expect(recorded.opened.at(-1)).toContain('kubernetes.io');
    await page.actions.cancel();
    expect(state.closed).toBe(1);
  });
});
