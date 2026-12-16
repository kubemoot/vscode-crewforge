import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ACTION_SETS, COPY_NAME_OF_KIND, CREW_ACTIONS, MOOT_ACTIONS, SOURCE_ACTIONS, primaries, type ObjectActions } from '../src/actionModel';
import { crewButtons, pageEnabled } from '../src/dashboard/crewPage';
import { CrewTreeProvider } from '../src/views/crewTree';
import { sourceContext } from '../src/views/sourceTree';
import { enabledOn } from '../src/actionModel';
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

/** Whether a menu entry's when-clause targets the set's rows: it holds the row pattern, or its own viewItem pattern is the head of the row pattern (an entry for the rows before their optional trailing states). */
function targetsRows(when: string | undefined, set: ObjectActions): boolean {
  if (!when?.includes(`view == ${set.view}`)) return false;
  const rows = set.rows.replace(/^\^/, '');
  const own = /viewItem =~ \/\^?(.*?)\$?\//.exec(when)?.[1];
  return when.includes(rows) || (own !== undefined && own.length > 0 && rows.startsWith(own));
}

/** The menu entries of a command in one view that show on the set's rows. */
const entriesFor = (set: ObjectActions, id: string) =>
  menu.filter((e) => e.command === id && e.when?.includes(`view == ${set.view}`) && (e.when.includes(set.rows) || set.actions.some((a) => a.command === id && a.enabledOn && e.when?.includes(a.enabledOn))));

describe('one action set per object, in the menu and on the page', () => {
  for (const [kind, set] of Object.entries(ACTION_SETS)) {
    describe(kind, () => {
      it('lists every action of the set in the right-click menu of its rows, under the one name', () => {
        for (const a of set.actions.filter((x) => x.command !== COPY_NAME_OF_KIND)) {
          const shown = entriesFor(set, a.command).filter((e) => e.group !== 'inline');
          expect(shown.length, `${a.command} has a right-click entry for ${kind}`).toBeGreaterThan(0);
          expect(command(a.command)?.title, a.command).toBe(a.label);
        }
      });

      it('greys an action where it cannot run, with the enablement the table states', () => {
        for (const a of set.actions) {
          if (!a.enabledOn) continue;
          // Greyed by the command's enablement, or kept off the menu by the entry's own condition.
          const kept = command(a.command)?.enablement?.includes(a.enabledOn) || entriesFor(set, a.command).every((e) => e.when?.includes(a.enabledOn as string));
          expect(kept, a.command).toBe(true);
        }
      });

      it('puts at most one inline icon on a row, and it is a primary action', () => {
        const inline = menu.filter((e) => e.group === 'inline' && targetsRows(e.when, set));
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

      it('has a row pattern that at least one menu entry of its view targets', () => {
        expect(menu.filter((e) => targetsRows(e.when, set)).length, `${kind} rows ${set.rows}`).toBeGreaterThan(0);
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
    for (const a of CREW_ACTIONS.actions.filter((x) => x.label !== 'Follow Rollout')) expect(labels, a.label).toContain(a.label);
  });

  it('leaves Follow Rollout off the crew page of a crew Flux does not manage, and shows it for one Flux manages', () => {
    expect(labelsOf(crewButtons(crew))).not.toContain('Follow Rollout');
    const flux = { deployment: { namespace: 'team-a', channel: 'flux', crew: { name: 'lab', namespace: 'team-a', ready: true, phase: 'Ready' } }, source: undefined } as never;
    expect(labelsOf(crewButtons(flux))).toContain('Follow Rollout');
  });

  it('shows the reason of a greyed action as visible text beside its button', () => {
    const html = actionBar(mootButtons({ object: undefined, crews: [] }));
    expect(html).toContain('This Moot has no crews yet.');
    expect(html).toContain('The operator has not made this Moot yet');
    expect(html).toMatch(/<button[^>]*aria-describedby="why-ask"[^>]*disabled/);
    expect(html).toMatch(/class="reason" id="why-/);
  });

  it('gives every greyed button of the fitness page a reason shown beside it', async () => {
    const { renderFitnessPage } = await import('../src/dashboard/fitnessPage');
    const base = { crew: 'lab', title: 'lab', namespace: 'ns', iterations: [], controls: { suspend: false, cancel: false } };
    const running = { kind: 'CrewFitnessSuite', name: 'r', crew: 'lab', phase: 'Running', createdAt: '2026-12-05T10:00:00Z', assertions: [], scripts: ['a'] };
    const states = [
      { ...base, runs: [running], selected: running },
      { ...base, runs: [], cannotRun: 'The crew carries no fitness scenarios and no workspace source renders it, so CrewForge has nothing to run.' },
      { ...base, runs: [], error: 'Cannot read the fitness runs: boom' },
    ];
    for (const state of states) {
      const html = renderFitnessPage(state as never);
      const greyed = [...html.matchAll(/<button[^>]*aria-describedby="(why-[^"]+)"[^>]*disabled/g)];
      for (const [, id] of greyed) expect(html, id).toMatch(new RegExp(`class="reason" id="${id}">[^<]+<`));
      for (const [tag] of html.matchAll(/<button[^>]*>/g)) if (/\sdisabled/.test(tag)) expect(tag).toContain('aria-describedby');
    }
    expect(renderFitnessPage(states[0] as never)).toContain('A fitness run for this crew is in progress.');
    expect(renderFitnessPage(states[1] as never)).toContain('has nothing to run');
  });

  it('shows no reason text for an action that can run: a Moot with crews cannot be renamed, and says so', () => {
    const html = actionBar(mootButtons({ object: {} as never, crews: [{ namespace: 'a', name: 'b' }] as never, identity: { mode: 'oidc', issuerURL: 'https://idp.test', signedIn: false } }));
    expect([...html.matchAll(/class="reason" id="why-[^"]+">([^<]+)</g)].map((m) => m[1])).toEqual(['Move or delete its crews first']);
  });
});

describe('page enablement is derived from the table, not coded beside it', () => {
  const crew = { name: 'lab', namespace: 'team-a', ready: true, phase: 'Ready' };

  it('greys a Moot action exactly where its tree row would not offer it, for every Moot state', () => {
    const tree = new CrewTreeProvider();
    for (const object of [true, false]) {
      for (const crews of [[], [crew]]) {
        const group = { namespace: 'team-a', crews, ...(object ? { moot: { name: 'team-a', namespace: 'team-a', ready: true, conditions: [] } } : {}) };
        const ctx = tree.getTreeItem({ kind: 'namespace', group } as never).contextValue as string;
        for (const button of mootButtons({ object: object ? ({} as never) : undefined, crews: crews as never })) {
          const def = MOOT_ACTIONS.actions.find((a) => (a.page ?? a.command) === button.action);
          // Sign In is greyed by how the door checks callers, which a page reads and a tree row does not.
          if (def && button.action !== 'signIn') expect(button.disabled === undefined, `${button.action} on ${ctx}`).toBe(enabledOn(def, ctx));
        }
      }
    }
  });

  /** What the table offers a crew page button on the source row and the crew row of one state. */
  function offered(action: string, sourceCtx?: string, crewCtx?: string): boolean {
    const defs = [[SOURCE_ACTIONS, sourceCtx], [CREW_ACTIONS, crewCtx]] as const;
    return defs.some(([set, ctx]) => ctx !== undefined && set.actions.some((a) => (a.page ?? a.command) === action && enabledOn(a, ctx)));
  }

  it('greys a crew action exactly where the table leaves it off the source and crew rows, for every state', () => {
    const entry = { source: { kind: 'helm', root: '/w', label: 'w' }, crewName: 'lab' } as never;
    const states = [true, false].flatMap((hasSource) => [undefined, 'helm', 'flux'].flatMap((channel) => [false, true].map((running) => ({ hasSource, channel, running }))));
    for (const { hasSource, channel, running } of states) {
      const labels = channel === 'flux' ? { 'helm.toolkit.fluxcd.io/name': 'lab' } : {};
      const deployment = channel ? { namespace: 'team-a', channel, crew: { ...crew, labels } } : undefined;
      const v = { source: hasSource ? entry : undefined, deployment, fitnessRunning: running, title: 'lab', context: 'ctx', drift: [] } as never;
      const sourceCtx = hasSource ? sourceContext('helm', { text: '', changed: false, deployed: deployment !== undefined }, running) : undefined;
      const crewCtx = deployment ? (channel === 'flux' ? 'crew-flux' : 'crew') + (running ? '-running' : '') : undefined;
      for (const button of crewButtons(v).filter((b) => !['refresh', 'selectContext'].includes(b.action))) {
        const expected = offered(button.action, sourceCtx, crewCtx);
        expect(button.disabled === undefined, `${button.action} source=${hasSource} ${channel} running=${running}`).toBe(expected);
        expect(pageEnabled(v, button.action)).toBe(expected);
      }
    }
  });
});
