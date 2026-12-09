/**
 * The action model: each kind of object has ONE action set, defined here and nowhere else. The
 * right-click menus in package.json and the buttons of the object's page (primary buttons, then More)
 * are checked against these sets by tests, so the tree and the page cannot drift apart.
 *
 * The rules: a click opens the object's page; one name per action; one or two primary buttons per
 * page; at most one inline icon per row (the primary action); an action that does not apply stays
 * listed and greyed, with its reason as visible text on the page; Moot, never namespace.
 */

export type ViewId = 'crewforge.crews' | 'crewforge.sources';

/** One action of an object: the command that runs it and the name it has in menus and on pages. */
export interface ActionDef {
  command: string;
  /** The menu group the action sits in (`1_actions`, `4_copy`, `9_danger`): the right-click menu separates groups, and the page's More menu separates them the same way. The list order is the order within a group. */
  group: string;
  /** The one name of the action, in the right-click menu and on the page. */
  label: string;
  /** Shown as a button on the page, outside More. */
  primary?: boolean;
  /** The context values (a regular expression) on which the action can run; elsewhere it is listed greyed. Absent: always. */
  enabledOn?: string;
  /** The name the page reports when the button is pressed. */
  page?: string;
  /** Only in the right-click menu: the page is what it opens, so listing it there would point at itself. */
  menuOnly?: boolean;
}

/** What an object kind offers: where it shows, which tree rows are it, and its actions in menu order. */
export interface ObjectActions {
  view: ViewId;
  /** The context values of the rows that stand for the object, as a regular expression. */
  rows: string;
  /** Other views where rows stand for the same object, with their own context values (a live object in Moots, a declared one in Crew Sources). */
  also?: { view: ViewId; rows: string }[];
  /** The actions in menu order: by group, then by position. */
  actions: ActionDef[];
}

export const ASK = 'Ask';
export const DEPLOY_TO_MOOT = 'Deploy to Moot...';
export const REDEPLOY = 'Redeploy';
export const UNDEPLOY = 'Undeploy';
export const RUN_FITNESS = 'Run Fitness';
export const FITNESS = 'Show Fitness Results';
export const MEMORY = 'Memory';
export const EXPORT_MEMORY = 'Export Memory...';
export const IMPORT_MEMORY = 'Import Memory...';
export const REFRESH = 'Refresh';
export const RENAME_MOOT = 'Rename...';
export const ADD_FACT = 'Add Fact...';
export const CLEAR_ALL = 'Clear All Facts...';
export const RUN_ALL_SCENARIOS = 'Run All Scenarios';
export const RUN_SCENARIOS = 'Run Scenarios...';

const GROUP_ACTIONS = '1_actions';
const GROUP_DEPLOY = '2_deploy';
const GROUP_RUN = '2_run';
const GROUP_EDIT = '3_edit';
const GROUP_COPY = '4_copy';
const GROUP_IDENTITY = '5_identity';
const GROUP_REFRESH = '6_refresh';
const GROUP_DANGER = '9_danger';

/** Refresh is one command for every page and row: it reads the object again, and its open page with it. */
const refresh = (group = GROUP_REFRESH, primary = false): ActionDef => ({ command: 'crewforge.refreshObject', label: REFRESH, group, page: 'refresh', ...(primary ? { primary } : {}) });

const DEPLOYED = '^source-(helm|bundle)-deployed';

/** The copy action of a leaf object is the kind's own (Copy Agent Name); this stands for it in the set. */
export const COPY_NAME_OF_KIND = 'crewforge.copyName.*';

const SIGN_IN = 'Sign In to a Crew Identity Provider...';
const SIGN_OUT = 'Sign Out of a Crew Identity Provider...';

export const MOOT_ACTIONS: ObjectActions = {
  view: 'crewforge.crews',
  rows: '^moot(-none)?(-empty)?(-deleting)?$',
  actions: [
    { command: 'crewforge.askCrew', label: ASK, group: GROUP_ACTIONS, primary: true, enabledOn: '^moot(-none)?$', page: 'ask' },
    { command: 'crewforge.createCrewHere', label: 'Create Crew Here...', group: GROUP_ACTIONS, enabledOn: '^moot(-none)?(-empty)?$', page: 'createCrew' },
    { command: 'crewforge.deploySourceHere', label: 'Deploy a Crew Source Here...', group: GROUP_ACTIONS, enabledOn: '^moot(-none)?(-empty)?$', page: 'deploySource' },
    { command: 'crewforge.editMoot', label: 'Edit...', group: GROUP_ACTIONS, enabledOn: '^moot(-empty)?$', page: 'edit' },
    { command: 'crewforge.renameMoot', label: RENAME_MOOT, group: GROUP_ACTIONS, enabledOn: '^moot-empty$', page: 'renameMoot' },
    { command: 'crewforge.openCrewMemory', label: MEMORY, group: GROUP_ACTIONS, enabledOn: '^moot(-none)?$', page: 'memory' },
    { command: 'crewforge.exportMemory', label: EXPORT_MEMORY, group: GROUP_ACTIONS, enabledOn: '^moot(-none)?$', page: 'exportMemory' },
    { command: 'crewforge.importMemory', label: IMPORT_MEMORY, group: GROUP_ACTIONS, enabledOn: '^moot(-none)?$', page: 'importMemory' },
    { command: 'crewforge.copyName.Moot', label: 'Copy Moot Name', group: GROUP_COPY, page: 'copyName' },
    { command: 'crewforge.signIn', label: SIGN_IN, group: GROUP_IDENTITY, page: 'signIn' },
    { command: 'crewforge.signOut', label: SIGN_OUT, group: GROUP_IDENTITY, page: 'signOut' },
    refresh(),
    { command: 'crewforge.deleteMoot', label: 'Delete...', group: GROUP_DANGER, enabledOn: '^moot(-empty)?$', page: 'delete' },
  ],
};

export const CREW_ACTIONS: ObjectActions = {
  view: 'crewforge.crews',
  rows: '^crew(-flux)?(-running)?$',
  actions: [
    { command: 'crewforge.askCrew', label: ASK, group: GROUP_ACTIONS, primary: true, page: 'ask' },
    { command: 'crewforge.updateDeployment', label: REDEPLOY, group: GROUP_ACTIONS, enabledOn: '^crew(-running)?$', page: 'redeploy' },
    { command: 'crewforge.deployRevision', label: 'Deploy a Git Revision...', group: GROUP_ACTIONS, enabledOn: '^crew(-running)?$', page: 'revision' },
    { command: 'crewforge.followRollout', label: 'Follow Rollout', group: GROUP_ACTIONS, enabledOn: '^crew-flux', page: 'follow' },
    { command: 'crewforge.runFitness', label: RUN_FITNESS, group: GROUP_ACTIONS, enabledOn: '^crew(-flux)?$', page: 'fitness' },
    { command: 'crewforge.openFitnessDashboard', label: FITNESS, group: GROUP_ACTIONS, page: 'fitnessDashboard' },
    { command: 'crewforge.openCrewMemory', label: MEMORY, group: GROUP_ACTIONS, page: 'memory' },
    { command: 'crewforge.exportMemory', label: EXPORT_MEMORY, group: GROUP_ACTIONS, page: 'exportMemory' },
    { command: 'crewforge.importMemory', label: IMPORT_MEMORY, group: GROUP_ACTIONS, page: 'importMemory' },
    { command: 'crewforge.copyName.Crew', label: 'Copy Crew Name', group: GROUP_COPY, page: 'copyCrewName' },
    refresh(),
    { command: 'crewforge.removeDeployment', label: UNDEPLOY, group: GROUP_DANGER, enabledOn: '^crew(-running)?$', page: 'undeploy' },
  ],
};

export const SOURCE_ACTIONS: ObjectActions = {
  view: 'crewforge.sources',
  rows: '^source-(helm|bundle)',
  actions: [
    { command: 'crewforge.deployToNamespace', label: DEPLOY_TO_MOOT, group: GROUP_DEPLOY, primary: true, page: 'deploy' },
    { command: 'crewforge.redeploy', label: REDEPLOY, group: GROUP_DEPLOY, enabledOn: DEPLOYED, page: 'redeploy' },
    { command: 'crewforge.runFitness', label: RUN_FITNESS, group: GROUP_RUN, enabledOn: `${DEPLOYED}(-changed)?$`, page: 'fitness' },
    { command: 'crewforge.lintCrew', label: 'Lint', group: GROUP_RUN, page: 'lint' },
    { command: 'crewforge.addAgent', label: 'Add Agent...', group: GROUP_EDIT, page: 'addAgent' },
    { command: 'crewforge.renameCrew', label: 'Rename...', group: GROUP_EDIT, page: 'rename' },
    { command: 'crewforge.copyName.Source', label: 'Copy Crew Source Name', group: GROUP_COPY, page: 'copySourceName' },
    refresh(),
    { command: 'crewforge.removeFromList', label: 'Remove from List', group: GROUP_DANGER, page: 'removeFromList' },
    { command: 'crewforge.deleteSource', label: 'Delete Files...', group: GROUP_DANGER, page: 'deleteFiles' },
  ],
};

/** A leaf object of a crew source (an agent, a model, a policy...): its file at the line, and removing it from the source. The copy action is the kind's own (see `withCopyName`). */
export const SOURCE_OBJECT_ACTIONS: ObjectActions = {
  view: 'crewforge.sources',
  rows: '^declared-object(:|$)',
  also: [{ view: 'crewforge.crews', rows: '^liveObject(-shared|-missing)?:' }],
  actions: [
    { command: 'crewforge.openObjectPage', label: 'Open', group: '2_open', menuOnly: true },
    { command: 'crewforge.editSource', label: 'Edit Source', group: GROUP_EDIT, primary: true, enabledOn: '^declared-object(:|$)', page: 'editSource' },
    { command: COPY_NAME_OF_KIND, label: 'Copy Object Name', group: GROUP_COPY, page: 'copyName' },
    refresh(),
    { command: 'crewforge.removeFromSource', label: 'Remove from Source...', group: GROUP_DANGER, enabledOn: '^declared-object(:|$)', page: 'removeFromSource' },
  ],
};

/** The memory of a Moot or of a crew: one set for the row under the Moot or crew and for the memory page. */
export const MEMORY_ACTIONS: ObjectActions = {
  view: 'crewforge.crews',
  rows: '^memory-(moot|crew)$',
  actions: [
    { command: 'crewforge.exportMemory', label: EXPORT_MEMORY, group: GROUP_ACTIONS, primary: true, page: 'exportZip' },
    refresh(GROUP_ACTIONS, true),
    { command: 'crewforge.addMemoryFact', label: ADD_FACT, group: GROUP_ACTIONS, page: 'addFact' },
    { command: 'crewforge.importMemory', label: IMPORT_MEMORY, group: GROUP_ACTIONS, page: 'importZip' },
    { command: 'crewforge.clearMemory', label: CLEAR_ALL, group: GROUP_DANGER, page: 'clearAll' },
  ],
};

/** The fitness of a deployed crew: its Fitness group in Moots and the fitness page share one set. */
export const FITNESS_ACTIONS: ObjectActions = {
  view: 'crewforge.crews',
  rows: '^crewSection-fitness$',
  actions: [
    { command: 'crewforge.runDeployedFitness', label: RUN_ALL_SCENARIOS, group: GROUP_ACTIONS, primary: true, page: 'run' },
    { command: 'crewforge.runScenarioBatch', label: RUN_SCENARIOS, group: GROUP_ACTIONS, page: 'runScenarios' },
    refresh(),
  ],
};

/** The fitness runs wherever they appear: Pause, Resume and Stop, by what the run allows. */
export const RUN_ACTIONS: ObjectActions = {
  view: 'crewforge.crews',
  rows: '-run',
  actions: [
    { command: 'crewforge.pauseRun', label: 'Pause', group: GROUP_ACTIONS, enabledOn: '-pause' },
    { command: 'crewforge.resumeRun', label: 'Resume', group: GROUP_ACTIONS, enabledOn: '-resume' },
    { command: 'crewforge.stopRun', label: 'Stop', group: GROUP_ACTIONS, enabledOn: '-stop' },
  ],
};

/** Every object kind with an action set. */
export const ACTION_SETS = { moot: MOOT_ACTIONS, crew: CREW_ACTIONS, source: SOURCE_ACTIONS, sourceObject: SOURCE_OBJECT_ACTIONS, memory: MEMORY_ACTIONS, fitness: FITNESS_ACTIONS, run: RUN_ACTIONS } as const;

/** Whether an action can run on a row or page whose context value is `context`; an action with no condition always can. */
export function enabledOn(action: ActionDef, context: string): boolean {
  return action.enabledOn === undefined || new RegExp(action.enabledOn).test(context);
}

/** The context value of a Moot: its Moot object (`-none` when the operator has not made it), and `-empty` when it has no crews, and `-deleting` while the operator removes it. */
export function mootContext(moot: boolean, crews: number, deleting = false): string {
  return `moot${moot ? '' : '-none'}${crews > 0 ? '' : '-empty'}${deleting ? '-deleting' : ''}`;
}

/** The primary actions of a set: the page's buttons outside More, and the row's one inline icon. */
export function primaries(set: ObjectActions): ActionDef[] {
  return set.actions.filter((a) => a.primary);
}

/** The distinct labels of the sets, in first-seen order: what a page that shows several objects' actions lists. */
export function mergedActions(...sets: ObjectActions[]): ActionDef[] {
  const seen = new Set<string>();
  return sets.flatMap((s) => s.actions).filter((a) => !seen.has(a.label) && seen.add(a.label));
}

/** The set of a leaf object of one kind: the copy action stands for that kind's Copy Name command and title. */
export function withCopyName(set: ObjectActions, copy: { id: string; title: string }): ActionDef[] {
  return set.actions.map((a) => (a.command === COPY_NAME_OF_KIND ? { ...a, command: copy.id, label: copy.title } : a));
}

/** The context value of a Moot memory row and of a crew memory row. */
export const MEMORY_CONTEXT = { moot: 'memory-moot', crew: 'memory-crew' } as const;

/** The actions in the order the page lists them: the primary buttons first, then the rest, which More separates by group. */
export function pageOrder(actions: ActionDef[]): ActionDef[] {
  const onPage = actions.filter((a) => !a.menuOnly);
  return [...onPage.filter((a) => a.primary), ...onPage.filter((a) => !a.primary)];
}

/** The groups a menu or More shows, in order, with the actions of each; used to place the separators. */
export function inGroups(actions: ActionDef[]): ActionDef[][] {
  const groups: ActionDef[][] = [];
  for (const a of actions) {
    const last = groups.at(-1);
    if (last?.[0].group === a.group) last.push(a);
    else groups.push([a]);
  }
  return groups;
}
