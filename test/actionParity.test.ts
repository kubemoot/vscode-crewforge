import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ACTION_SETS, CREW_ACTIONS, MOOT_ACTIONS, SOURCE_ACTIONS, primaries, type ObjectActions } from '../src/actionModel';
import { crewButtons } from '../src/dashboard/crewPage';
import { actionBar } from '../src/dashboard/html';
import { mootButtons } from '../src/dashboard/mootPage';

interface MenuEntry { command: string; when?: string; group?: string }
interface Manifest {
  contributes: {
    commands: { command: string; title: string; enablement?: string }[];
    menus: Record<string, MenuEntry[]>;
  };
}

const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8')) as Manifest;
const menu = manifest.contributes.menus['view/item/context'];
const command = (id: string) => manifest.contributes.commands.find((c) => c.command === id);

/** The menu entries of a command in one view that show on the set's rows. */
const entriesFor = (set: ObjectActions, id: string) =>
  menu.filter((e) => e.command === id && e.when?.includes(`view == ${set.view}`) && e.when.includes(set.rows.replace(/^\^/, '^')));

describe('one action set per object, in the menu and on the page', () => {
  for (const [kind, set] of Object.entries(ACTION_SETS)) {
    describe(kind, () => {
      it('lists every action of the set in the right-click menu of its rows, under the one name', () => {
        for (const a of set.actions) {
          const shown = entriesFor(set, a.command).filter((e) => e.group !== 'inline');
          expect(shown.length, `${a.command} has a right-click entry for ${kind}`).toBeGreaterThan(0);
          expect(command(a.command)?.title, a.command).toBe(a.label);
        }
      });

      it('greys an action where it cannot run, with the enablement the table states', () => {
        for (const a of set.actions) {
          if (a.enabledOn) expect(command(a.command)?.enablement, a.command).toContain(a.enabledOn.replace(/^\^/, '^'));
        }
      });

      it('puts at most one inline icon on a row, and it is a primary action', () => {
        const inline = menu.filter((e) => e.group === 'inline' && e.when?.includes(`view == ${set.view}`) && e.when.includes(set.rows.replace(/^\^/, '^')));
        if (set === ACTION_SETS.run) {
          // Pause and Resume never both apply to one run (-pause and -resume are exclusive states), so a row shows one.
          expect(inline.map((e) => e.command).filter((c) => /Run$/.test(c) && c !== 'crewforge.askCrew' && c !== 'crewforge.runScenario').sort()).toEqual(['crewforge.pauseRun', 'crewforge.resumeRun']);
          return;
        }
        if (set === ACTION_SETS.source) {
          // Deploy shows until the crew is deployed, then Ask: no row state matches both.
          const states = ['helm', 'bundle'].flatMap((k) => ['', '-deployed', '-deployed-changed', '-running', '-deployed-running', '-deployed-changed-running'].map((x) => `source-${k}${x}`));
          for (const state of states) {
            const matching = inline.filter((e) => new RegExp(/viewItem =~ \/(.*)\//.exec(e.when ?? '')?.[1] ?? '$^').test(state));
            expect(matching.length, state).toBeLessThanOrEqual(1);
          }
          return;
        }
        expect(inline.length).toBeLessThanOrEqual(1);
        const primary = new Set(primaries(set).map((a) => a.command));
        for (const e of inline) expect(primary.has(e.command), e.command).toBe(true);
      });

      it('has one or two primary buttons at most', () => {
        expect(primaries(set).length).toBeLessThanOrEqual(2);
      });
    });
  }

  it('gives each label one command inside a set', () => {
    for (const set of Object.values(ACTION_SETS)) {
      const labels = set.actions.map((a) => a.label);
      expect(new Set(labels).size).toBe(labels.length);
    }
  });

  it('keeps the palette free of the retired menu command', () => {
    const palette = manifest.contributes.menus.commandPalette;
    expect(palette.find((e) => e.command === 'crewforge.crewActions')?.when).toBe('false');
  });
});

describe('the pages offer the same actions under the same names', () => {
  const crew = { deployment: undefined, source: undefined } as never;
  const labelsOf = (buttons: { label: string }[]) => buttons.map((b) => b.label);

  it('Moot page buttons are the Moot set, in its order', () => {
    const buttons = mootButtons({ object: undefined, crews: [] });
    expect(labelsOf(buttons).slice(0, MOOT_ACTIONS.actions.length)).toEqual(MOOT_ACTIONS.actions.map((a) => a.label));
  });

  it('crew page buttons carry only names from the crew and source sets', () => {
    const names = new Set([...CREW_ACTIONS.actions, ...SOURCE_ACTIONS.actions].map((a) => a.label));
    for (const label of labelsOf(crewButtons(crew)).filter((l) => l !== 'Refresh')) expect(names.has(label), label).toBe(true);
  });

  it('crew page buttons include every action of the crew set', () => {
    const labels = labelsOf(crewButtons(crew));
    for (const a of CREW_ACTIONS.actions) expect(labels, a.label).toContain(a.label);
  });

  it('shows the reason of a greyed action as visible text beside its button', () => {
    const html = actionBar(mootButtons({ object: undefined, crews: [] }));
    expect(html).toContain('This Moot has no crews yet.');
    expect(html).toContain('The operator has not made this Moot yet');
    expect(html).toMatch(/<button[^>]*aria-describedby="why-ask"[^>]*disabled/);
    expect(html).toMatch(/class="reason" id="why-/);
  });

  it('shows no reason text for an action that can run', () => {
    const html = actionBar(mootButtons({ object: {} as never, crews: [{ namespace: 'a', name: 'b' }] as never }));
    expect(html).not.toContain('class="reason"');
  });
});
