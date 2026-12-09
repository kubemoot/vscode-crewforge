import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CREW_ACTIONS, FITNESS_ACTIONS, MEMORY_ACTIONS, MOOT_ACTIONS, RUN_ACTIONS, SOURCE_ACTIONS, SOURCE_OBJECT_ACTIONS, inGroups, mootContext, pageOrder, withCopyName, type ActionDef, type ObjectActions } from '../src/actionModel';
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

  describe('Moot', () => {
    const crew = { namespace: 'team-a', name: 'lab', ready: true, phase: 'Ready' };
    const identity = { mode: 'oidc', issuerURL: 'https://idp.test', signedIn: false } as never;

    it('lists the set on the page, in the menu order, with the same titles and commands', () => {
      const page = listed(mootButtons({ object: {} as never, crews: [], identity }));
      expect(page).toEqual(pageOrder(MOOT_ACTIONS.actions).map((a) => ({ command: a.command, title: a.label, group: a.group })));
    });

    for (const [object, crews, deleting] of [[true, 0, false], [true, 1, false], [false, 0, false], [false, 1, false], [true, 0, true]] as const) {
      const context = mootContext(object, crews, deleting);
      it(`offers on the page what the tree row ${context} offers, and the tree hides what the page greys`, () => {
        const view = { object: object ? ({ metadata: deleting ? { deletionTimestamp: 'now' } : {} } as never) : undefined, crews: crews ? [crew] : [], identity } as never;
        expect(available(mootButtons(view))).toEqual(menuList(CREWS, context));
      });
    }

    it('greys Rename with the reason when the Moot has crews, and offers it when it has none', () => {
      const withCrews = mootButtons({ object: {} as never, crews: [crew] as never });
      expect(withCrews.find((b) => b.label === 'Rename...')?.disabled).toBe('Move or delete its crews first');
      expect(mootButtons({ object: {} as never, crews: [] }).find((b) => b.label === 'Rename...')?.disabled).toBeUndefined();
      expect(menuOf(CREWS, 'moot').map((m) => m.title)).not.toContain('Rename...');
      expect(menuOf(CREWS, 'moot-empty').map((m) => m.title)).toContain('Rename...');
    });
  });

  describe('crew and crew source', () => {
    const deployed = (channel: 'helm' | 'flux') => ({ namespace: 'team-a', channel, crew: { name: 'lab', namespace: 'team-a', ready: true, phase: 'Ready', labels: channel === 'flux' ? { 'helm.toolkit.fluxcd.io/name': 'lab' } : {} } });
    const entry = { source: { kind: 'helm', root: '/w', label: 'w' }, crewName: 'lab' };

    for (const channel of ['helm', 'flux'] as const) {
      it(`${channel}: the page lists the crew actions in the menu order and offers what the crew row offers`, () => {
        const v = { source: undefined, deployment: deployed(channel), fitnessRunning: false, title: 'lab', context: 'ctx', drift: [] } as never;
        const crewLabels = new Set(CREW_ACTIONS.actions.map((a) => a.label));
        const page = crewButtons(v).filter((b) => crewLabels.has(b.label));
        const context = crewContext(deployed(channel).crew as never);
        const menu = menuList(CREWS, context).map((m) => m.title);
        expect(page.filter((b) => !b.disabled).map((b) => b.label)).toEqual(menu);
        expect(page.map((b) => b.label)).toEqual(CREW_ACTIONS.actions.filter((a) => a.label !== 'Follow Rollout' || channel === 'flux').map((a) => a.label));
      });
    }

    for (const deployedToo of [false, true]) {
      it(`source ${deployedToo ? 'deployed' : 'not deployed'}: the page lists the source actions in the menu order and offers what the source row offers`, () => {
        const v = { source: entry, deployment: deployedToo ? deployed('helm') : undefined, fitnessRunning: false, title: 'lab', context: 'ctx', drift: [] } as never;
        const labels = new Set(SOURCE_ACTIONS.actions.map((a) => a.label));
        const page = crewButtons(v).filter((b) => labels.has(b.label));
        const context = sourceContext('helm', { text: '', changed: false, deployed: deployedToo }, false);
        expect(page.filter((b) => !b.disabled).map((b) => b.label).sort()).toEqual(menuList(SOURCES, context).map((m) => m.title).sort());
        // The order of the source's own actions on the page is the order of its menu.
        const own = page.map((b) => b.label);
        const ranks = SOURCE_ACTIONS.actions.map((a) => own.indexOf(a.label));
        expect(ranks.filter((r) => r >= 0)).toEqual([...ranks.filter((r) => r >= 0)].sort((a, b) => a - b));
      });
    }
  });

  describe('leaf object (an agent)', () => {
    const target = { kind: 'Agent', name: 'planner' };
    const copy = copyNameFor('Agent');
    const expected = (actions: ActionDef[]) => pageOrder(actions).map((a) => ({ command: a.command, title: a.label, group: a.group }));

    it('lists the set with the kind\'s own Copy Name, in the menu order', () => {
      const page = listed(objectButtons({ target, located: [{ file: '/w/a.yaml', line: 1 } as never] } as never));
      expect(page).toEqual(expected(withCopyName(SOURCE_OBJECT_ACTIONS, { id: copyNameId(copy), title: copy.title })));
      expect(page.map((p) => p.title)).toContain('Copy Agent Name');
    });

    it('offers on the page what the declared row offers, and what the live row offers', () => {
      const declared = available(objectButtons({ target, located: [{ file: '/w/a.yaml', line: 1 } as never] } as never));
      expect(declared.map((d) => d.command)).toEqual(menuOf(SOURCES, 'declared-object:Agent').map((m) => m.command).filter((c) => c !== 'crewforge.openObjectPage'));
      const live = available(objectButtons({ target, located: [] } as never));
      expect(live.map((d) => d.command)).toEqual(menuOf(CREWS, 'liveObject:Agent').map((m) => m.command).filter((c) => c !== 'crewforge.openObjectPage'));
    });
  });

  describe('memory of a Moot and of a crew', () => {
    const view = { crew: 'lab', title: 'Lab', namespace: 'team-a', context: 'ctx', parsed: { facts: [{}] } } as never;

    for (const [context, scope] of [['memory-moot', 'moot'], ['memory-crew', 'crew']] as const) {
      it(`${scope}: the page lists the set in the menu order and offers what the ${context} row offers`, () => {
        const buttons = memoryButtons({ ...(view as object), scope } as never);
        expect(listed(buttons)).toEqual(pageOrder(MEMORY_ACTIONS.actions).map((a) => ({ command: a.command, title: a.label, group: a.group })));
        expect(available(buttons)).toEqual(menuList(CREWS, context));
      });
    }

    it('greys what cannot run with its reason, which the tree row cannot show', () => {
      const none = memoryButtons({ ...(view as object), parsed: { facts: [] } } as never);
      expect(none.find((b) => b.label === 'Clear All Facts...')?.disabled).toBe('There are no facts to clear');
      expect(memoryButtons({ ...(view as object), readOnly: 'Your account cannot change this memory.' } as never).find((b) => b.label === 'Add Fact...')?.disabled).toBe('Your account cannot change this memory.');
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
      const buttons = memoryButtons({ crew: 'lab', title: 'Lab', namespace: 'team-a', context: 'ctx', parsed: { facts: [{}] } } as never);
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
      const v = { source: { source: { kind: 'helm', root: '/w', label: 'w' }, crewName: 'lab' }, deployment: { namespace: 'team-a', channel: 'flux', crew: { name: 'lab', namespace: 'team-a', ready: true, phase: 'Ready', labels: { 'helm.toolkit.fluxcd.io/name': 'lab' } } }, fitnessRunning: false, title: 'lab', context: 'ctx', drift: [] } as never;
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
