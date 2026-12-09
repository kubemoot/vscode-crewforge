import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ACTION_SETS, CREW_ACTIONS, enabledOn, FITNESS_ACTIONS, MEMORY_ACTIONS, MOOT_ACTIONS, RUN_ACTIONS, SOURCE_ACTIONS, SOURCE_OBJECT_ACTIONS, inGroups, mootContext, pageOrder, withCopyName, type ActionDef, type ObjectActions } from '../src/actionModel';
import { copyNameFor, copyNameId } from '../src/copyName';
import { crewButtons } from '../src/dashboard/crewPage';
import { fitnessButtons } from '../src/dashboard/fitnessPage';
import { actionBar, type ButtonSpec } from '../src/dashboard/html';
import { memoryButtons } from '../src/dashboard/memoryPage';
import { mootButtons } from '../src/dashboard/mootPage';
import { objectButtons } from '../src/dashboard/objectPage';
import { crewContext } from '../src/views/crewTree';
import { sourceContext } from '../src/views/sourceTree';

interface MenuEntry { command: string; when?: string; group?: string }
interface Manifest {
  contributes: { commands: { command: string; title: string }[]; menus: Record<string, MenuEntry[]> };
}

const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8')) as Manifest;
const entries = manifest.contributes.menus['view/item/context'];
const titleOf = (id: string) => manifest.contributes.commands.find((c) => c.command === id)?.title;

/** Whether a `when` clause of the tree menus holds for a row of a view with this context value. */
function shows(when: string | undefined, view: string, context: string): boolean {
  if (!when || !when.includes(`view == ${view}`)) return false;
  const test = /viewItem =~ \/(.*)\/$/.exec(when)?.[1];
  if (test !== undefined) return new RegExp(test).test(context);
  const same = /viewItem == (\S+)$/.exec(when)?.[1];
  return same === context;
}

/** The right-click menu of a row as VS Code lists it: groups in name order, then position, inline icons and multi-select entries left out. */
function menuOf(view: string, context: string): { command: string; title?: string; group: string }[] {
  const order = (g: string): [string, number] => [g.split('@')[0], Number(g.split('@')[1] ?? 0)];
  return entries
    .filter((e) => e.group && e.group !== 'inline' && !e.when?.includes('listMultiSelection') && shows(e.when, view, context))
    .sort((a, b) => {
      const [ga, na] = order(a.group as string);
      const [gb, nb] = order(b.group as string);
      return ga === gb ? na - nb : ga.localeCompare(gb);
    })
    .map((e) => ({ command: e.command, title: titleOf(e.command), group: (e.group as string).split('@')[0] }));
}

/** What a page lists, in its order, as the model's command, the page's label and the group. */
const listed = (buttons: ButtonSpec[]) => buttons.filter((b) => b.command).map((b) => ({ command: b.command, title: b.label, group: b.group }));
/** What a page offers now: the actions not greyed, except Sign In and Sign Out, which a page greys by how the door checks callers and a tree row cannot know. */
const available = (buttons: ButtonSpec[]) => listed(buttons.filter((b) => !b.disabled && !/^crewforge\.sign/.test(b.command ?? '')));
const menuList = (view: string, context: string) => menuOf(view, context).filter((m) => !/^crewforge\.sign/.test(m.command));

/** A page's input from only the fields a case sets, typed to the page's own parameter so a renamed or removed field fails the compile. */
const as = <T,>(v: Partial<T>): T => v as T;
type Arg<F extends (...a: never[]) => unknown> = Parameters<F>[0];

const CREWS = 'crewforge.crews';
const SOURCES = 'crewforge.sources';

/** Every set lists its actions by group, then position, which is the order the menu shows them in. */
function groupsInOrder(set: ObjectActions): boolean {
  const names = set.actions.map((a) => a.group);
  return names.every((g, i) => i === 0 || names[i - 1] <= g);
}

describe('one action list per object kind, in the tree menu and on the page', () => {
  const sets: Record<string, ObjectActions> = { moot: MOOT_ACTIONS, crew: CREW_ACTIONS, source: SOURCE_ACTIONS, object: SOURCE_OBJECT_ACTIONS, memory: MEMORY_ACTIONS, fitness: FITNESS_ACTIONS };

  for (const [kind, set] of Object.entries(sets)) {
    it(`${kind}: the set lists its actions by group, and each command has the set's one title`, () => {
      expect(groupsInOrder(set), kind).toBe(true);
      for (const a of set.actions.filter((x) => !x.command.endsWith('*'))) expect(titleOf(a.command), a.command).toBe(a.label);
    });
  }

  describe('every action of every set, against the tree menus', () => {
    const contexts: Record<keyof typeof ACTION_SETS, string[]> = {
      moot: ['moot', 'moot-empty', 'moot-none', 'moot-none-empty', 'moot-empty-deleting'],
      crew: ['crew', 'crew-flux', 'crew-running', 'crew-flux-running'],
      source: [sourceContext('helm', { text: '', changed: false, deployed: false }, false), sourceContext('helm', { text: '', changed: false, deployed: true }, false)],
      sourceObject: ['declared-object:Agent', 'liveObject:Agent', 'liveObject-shared:Agent', 'liveObject-missing:Agent'],
      memory: ['memory-moot', 'memory-crew'],
      fitness: ['crewSection-fitness'],
      run: ['liveObject-run-pause-resume-stop', 'liveObject-run-pause-resume-stop-fitness'],
    };

    for (const [kind, set] of Object.entries(ACTION_SETS) as [keyof typeof ACTION_SETS, ObjectActions][]) {
      it(`${kind}: each action is in the menu of the rows it is enabled on, with the set's group, and the menu keeps the set's order`, () => {
        const places = [{ view: set.view, rows: set.rows }, ...(set.also ?? [])];
        const named = set.actions.filter((a) => !a.command.endsWith('*'));
        const seen = new Set<string>();
        let rowsChecked = 0;
        for (const { view, rows } of places) {
          for (const context of contexts[kind].filter((c) => new RegExp(rows).test(c))) {
            rowsChecked++;
            const menu = menuOf(view, context);
            const expected = named.filter((a) => enabledOn(a, context) && menu.some((m) => m.command === a.command));
            // Order: the menu lists the set's actions in the set's own order, not sorted afterwards.
            expect(menu.map((m) => m.command).filter((c) => named.some((a) => a.command === c)), `${view} ${context}`).toEqual(expected.map((a) => a.command));
            for (const m of menu) {
              const def = named.find((a) => a.command === m.command);
              if (!def) continue;
              seen.add(def.command + '|' + def.label);
              expect(m.group, `${context} ${m.command}`).toBe(def.group);
              expect(m.title).toBe(def.label);
              expect(enabledOn(def, context), `${context} ${m.command} is shown only where it can run`).toBe(true);
            }
          }
        }
        expect(rowsChecked, `${kind} has contexts that match its rows`).toBeGreaterThan(0);
        for (const a of named) expect(seen.has(a.command + '|' + a.label), `${kind}: ${a.command} is in a menu of its rows`).toBe(true);
      });
    }

    it('openObjectPage is in the menu of a declared and of a live object, and in the set', () => {
      expect(SOURCE_OBJECT_ACTIONS.actions.map((a) => a.command)).toContain('crewforge.openObjectPage');
      expect(menuOf(SOURCES, 'declared-object:Agent').map((m) => m.command)).toContain('crewforge.openObjectPage');
      expect(menuOf(CREWS, 'liveObject:Agent').map((m) => m.command)).toContain('crewforge.openObjectPage');
    });
  });

  describe('Moot', () => {
    const crew = { namespace: 'team-a', name: 'lab', ready: true, phase: 'Ready' };
    const identity = { mode: 'oidc', issuerURL: 'https://idp.test', signedIn: false } as Arg<typeof mootButtons>['identity'];

    it('lists the set on the page, in the menu order, with the same titles and commands', () => {
      const page = listed(mootButtons({ object: {}, crews: [], identity }));
      expect(page).toEqual(pageOrder(MOOT_ACTIONS.actions).map((a) => ({ command: a.command, title: a.label, group: a.group })));
    });

    for (const [object, crews, deleting] of [[true, 0, false], [true, 1, false], [false, 0, false], [false, 1, false], [true, 0, true]] as const) {
      const context = mootContext(object, crews, deleting);
      it(`offers on the page what the tree row ${context} offers, and the tree hides what the page greys`, () => {
        const view = { object: object ? { metadata: deleting ? { deletionTimestamp: 'now' } : {} } : undefined, crews: crews ? [crew] : [], identity };
        expect(available(mootButtons(view))).toEqual(menuList(CREWS, context));
      });
    }

    it('greys Rename with the reason when the Moot has crews, and offers it when it has none', () => {
      const withCrews = mootButtons({ object: {}, crews: [crew] });
      expect(withCrews.find((b) => b.label === 'Rename...')?.disabled).toBe('Move or delete its crews first');
      expect(mootButtons({ object: {}, crews: [] }).find((b) => b.label === 'Rename...')?.disabled).toBeUndefined();
      expect(menuOf(CREWS, 'moot').map((m) => m.title)).not.toContain('Rename...');
      expect(menuOf(CREWS, 'moot-empty').map((m) => m.title)).toContain('Rename...');
    });
  });

  describe('crew and crew source', () => {
    type Dep = NonNullable<NonNullable<Arg<typeof crewButtons>['deployment']>>;
    const deployed = (channel: 'helm' | 'flux') => as<Dep>({ namespace: 'team-a', channel, crew: as<Dep['crew']>({ name: 'lab', namespace: 'team-a', ready: true, phase: 'Ready', labels: channel === 'flux' ? { 'helm.toolkit.fluxcd.io/name': 'lab' } : {} }) });
    const entry = as<NonNullable<Arg<typeof crewButtons>['source']>>({ source: { kind: 'helm', root: '/w', label: 'w' }, crewName: 'lab' });

    for (const channel of ['helm', 'flux'] as const) {
      it(`${channel}: the page lists the crew actions in the menu order and offers what the crew row offers`, () => {
        const v = as<Arg<typeof crewButtons>>({ source: undefined, deployment: deployed(channel), fitnessRunning: false, title: 'lab', context: 'ctx', drift: [] });
        const crewLabels = new Set(CREW_ACTIONS.actions.map((a) => a.label));
        const page = crewButtons(v).filter((b) => crewLabels.has(b.label));
        const context = crewContext(as<Parameters<typeof crewContext>[0]>(deployed(channel).crew));
        const menu = menuList(CREWS, context).map((m) => m.title);
        expect(page.filter((b) => !b.disabled).map((b) => b.label)).toEqual(menu);
        expect(page.map((b) => b.label)).toEqual(CREW_ACTIONS.actions.filter((a) => a.label !== 'Follow Rollout' || channel === 'flux').map((a) => a.label));
      });
    }

    for (const deployedToo of [false, true]) {
      it(`source ${deployedToo ? 'deployed' : 'not deployed'}: the page lists the source actions in the menu order and offers what the source row offers`, () => {
        const v = as<Arg<typeof crewButtons>>({ source: entry, deployment: deployedToo ? deployed('helm') : undefined, fitnessRunning: false, title: 'lab', context: 'ctx', drift: [] });
        const labels = new Set(SOURCE_ACTIONS.actions.map((a) => a.label));
        const page = crewButtons(v).filter((b) => labels.has(b.label));
        const context = sourceContext('helm', { text: '', changed: false, deployed: deployedToo }, false);
        const menu = menuList(SOURCES, context).map((m) => m.title);
        expect(page.filter((b) => !b.disabled).map((b) => b.label).filter((l) => menu.includes(l))).toEqual(menu);
      });
    }
  });

  describe('leaf object (an agent)', () => {
    const target = { kind: 'Agent', name: 'planner' };
    const copy = copyNameFor('Agent');
    const expected = (actions: ActionDef[]) => pageOrder(actions).map((a) => ({ command: a.command, title: a.label, group: a.group }));

    it('lists the set with the kind\'s own Copy Name, in the menu order', () => {
      const page = listed(objectButtons(as<Arg<typeof objectButtons>>({ target: as<Arg<typeof objectButtons>['target']>(target), located: [as<NonNullable<Arg<typeof objectButtons>['located']>[number]>({ file: '/w/a.yaml', line: 1 })] })));
      expect(page).toEqual(expected(withCopyName(SOURCE_OBJECT_ACTIONS, { id: copyNameId(copy), title: copy.title })));
      expect(page.map((p) => p.title)).toContain('Copy Agent Name');
    });

    it('offers on the page what the declared row offers, and what the live row offers', () => {
      const declared = available(objectButtons(as<Arg<typeof objectButtons>>({ target: as<Arg<typeof objectButtons>['target']>(target), located: [as<NonNullable<Arg<typeof objectButtons>['located']>[number]>({ file: '/w/a.yaml', line: 1 })] })));
      expect(declared.map((d) => d.command)).toEqual(menuOf(SOURCES, 'declared-object:Agent').map((m) => m.command).filter((c) => c !== 'crewforge.openObjectPage'));
      const live = available(objectButtons(as<Arg<typeof objectButtons>>({ target: as<Arg<typeof objectButtons>['target']>(target), located: [] })));
      expect(live.map((d) => d.command)).toEqual(menuOf(CREWS, 'liveObject:Agent').map((m) => m.command).filter((c) => c !== 'crewforge.openObjectPage'));
    });
  });

  describe('memory of a Moot and of a crew', () => {
    const view: Arg<typeof memoryButtons> = { crew: 'lab', title: 'Lab', namespace: 'team-a', context: 'ctx', parsed: as<NonNullable<Arg<typeof memoryButtons>['parsed']>>({ facts: [as<NonNullable<Arg<typeof memoryButtons>['parsed']>['facts'][number]>({})] }) };

    for (const [context, scope] of [['memory-moot', 'moot'], ['memory-crew', 'crew']] as const) {
      it(`${scope}: the page lists the set in the menu order and offers what the ${context} row offers`, () => {
        const buttons = memoryButtons({ ...view, scope });
        expect(listed(buttons)).toEqual(pageOrder(MEMORY_ACTIONS.actions).map((a) => ({ command: a.command, title: a.label, group: a.group })));
        expect(available(buttons)).toEqual(menuList(CREWS, context));
      });
    }

    it('greys what cannot run with its reason, which the tree row cannot show', () => {
      const none = memoryButtons({ ...view, parsed: as<NonNullable<Arg<typeof memoryButtons>['parsed']>>({ facts: [] }) });
      expect(none.find((b) => b.label === 'Clear All Facts...')?.disabled).toBe('There are no facts to clear');
      expect(memoryButtons({ ...view, readOnly: 'Your account cannot change this memory.' }).find((b) => b.label === 'Add Fact...')?.disabled).toBe('Your account cannot change this memory.');
    });
  });

  describe('fitness of a crew', () => {
    it('lists the set on the page in the menu order and offers what the Fitness group offers', () => {
      const buttons = fitnessButtons({});
      expect(listed(buttons)).toEqual(pageOrder(FITNESS_ACTIONS.actions).map((a) => ({ command: a.command, title: a.label, group: a.group })));
      expect(available(buttons)).toEqual(menuList(CREWS, 'crewSection-fitness'));
    });

    it('greys the runs with the reason while one is going, and keeps Refresh', () => {
      const busy = fitnessButtons({}, true);
      expect(busy.filter((b) => b.disabled).map((b) => b.label)).toEqual(['Run All Scenarios', 'Run Scenarios...']);
      expect(busy.find((b) => b.label === 'Refresh')?.disabled).toBeUndefined();
    });
  });

  describe('More', () => {
    it('separates the groups of the menu with the same separators', () => {
      const buttons = memoryButtons({ crew: 'lab', title: 'Lab', namespace: 'team-a', context: 'ctx', parsed: as<NonNullable<Arg<typeof memoryButtons>['parsed']>>({ facts: [as<NonNullable<Arg<typeof memoryButtons>['parsed']>['facts'][number]>({})] }) });
      const rest = buttons.filter((b) => !b.primary);
      const changes = inGroups(pageOrder(MEMORY_ACTIONS.actions).filter((a) => !a.primary)).length - 1;
      expect(rest.map((b) => b.group)).toEqual(['1_actions', '1_actions', '9_danger']);
      expect([...actionBar(buttons).matchAll(/class="menu-sep"/g)]).toHaveLength(changes);
      expect(actionBar(buttons)).toContain('<hr class="menu-sep"><button type="button" class="menu-item" role="menuitem" data-action="clearAll"');
    });

    it('puts no separator in a menu of one group', () => {
      expect(actionBar([{ action: 'a', label: 'A', title: 'a', primary: true, group: '1' }, { action: 'b', label: 'B', title: 'b', group: '1' }, { action: 'c', label: 'C', title: 'c', group: '1' }])).not.toContain('menu-sep');
    });
  });

  describe('deployment rows and fitness runs', () => {
    it('a deployment row opens the crew page, and its menu is the crew page list in the same order with the same titles', () => {
      const v = as<Arg<typeof crewButtons>>({ source: as<NonNullable<Arg<typeof crewButtons>['source']>>({ source: { kind: 'helm', root: '/w', label: 'w' }, crewName: 'lab' }), deployment: as<NonNullable<Arg<typeof crewButtons>['deployment']>>({ namespace: 'team-a', channel: 'flux', crew: { name: 'lab', namespace: 'team-a', ready: true, phase: 'Ready', labels: { 'helm.toolkit.fluxcd.io/name': 'lab' } } }), fitnessRunning: false, title: 'lab', context: 'ctx', drift: [] });
      const page = crewButtons(v).map((b) => b.label);
      const menu = menuOf(SOURCES, 'deployment-flux').map((m) => m.title as string);
      expect(menu.length).toBeGreaterThan(3);
      const ranks = menu.map((t) => page.indexOf(t));
      expect(ranks.every((r) => r >= 0)).toBe(true);
      expect(ranks).toEqual([...ranks].sort((a, b) => a - b));
    });

    it('a fitness run row offers Pause, Resume and Stop under the names and in the order of the run buttons on the fitness page', () => {
      const menu = menuOf(CREWS, 'liveObject-run-pause-resume-stop').map((m) => m.title).filter((t) => ['Pause', 'Resume', 'Stop'].includes(t as string));
      expect(menu).toEqual(['Pause', 'Resume', 'Stop']);
      expect(RUN_ACTIONS.actions.map((a) => a.label)).toEqual(menu);
    });
  });
});
