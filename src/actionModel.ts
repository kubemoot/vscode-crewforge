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
  /** The one name of the action, in the right-click menu and on the page. */
  label: string;
  /** Shown as a button on the page, outside More. */
  primary?: boolean;
  /** The context values (a regular expression) on which the action can run; elsewhere it is listed greyed. Absent: always. */
  enabledOn?: string;
  /** The name the page reports when the button is pressed. */
  page?: string;
}

/** What an object kind offers: where it shows, which tree rows are it, and its actions in menu order. */
export interface ObjectActions {
  view: ViewId;
  /** The context values of the rows that stand for the object, as a regular expression. */
  rows: string;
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

const DEPLOYED = '^source-(helm|bundle)-deployed';

const SIGN_IN = 'Sign In to a Crew Identity Provider...';
const SIGN_OUT = 'Sign Out of a Crew Identity Provider...';

export const MOOT_ACTIONS: ObjectActions = {
  view: 'crewforge.crews',
  rows: '^moot(-none)?(-empty)?(-deleting)?$',
  actions: [
    { command: 'crewforge.askCrew', label: ASK, primary: true, enabledOn: '^moot(-none)?$', page: 'ask' },
    { command: 'crewforge.createCrewHere', label: 'Create Crew Here...', page: 'createCrew' },
    { command: 'crewforge.deploySourceHere', label: 'Deploy a Crew Source Here...', page: 'deploySource' },
    { command: 'crewforge.editMoot', label: 'Edit...', enabledOn: '^moot(-empty)?$', page: 'edit' },
    { command: 'crewforge.openCrewMemory', label: MEMORY, enabledOn: '^moot(-none)?$', page: 'memory' },
    { command: 'crewforge.exportMemory', label: EXPORT_MEMORY, enabledOn: '^moot(-none)?$', page: 'exportMemory' },
    { command: 'crewforge.importMemory', label: IMPORT_MEMORY, enabledOn: '^moot(-none)?$', page: 'importMemory' },
    { command: 'crewforge.signIn', label: SIGN_IN, page: 'signIn' },
    { command: 'crewforge.signOut', label: SIGN_OUT, page: 'signOut' },
    { command: 'crewforge.deleteMoot', label: 'Delete...', enabledOn: '^moot(-empty)?$', page: 'delete' },
  ],
};

export const CREW_ACTIONS: ObjectActions = {
  view: 'crewforge.crews',
  rows: '^crew(-flux)?(-running)?$',
  actions: [
    { command: 'crewforge.askCrew', label: ASK, primary: true, page: 'ask' },
    { command: 'crewforge.updateDeployment', label: REDEPLOY, enabledOn: '^crew(-running)?$', page: 'redeploy' },
    { command: 'crewforge.deployRevision', label: 'Deploy a Git Revision...', enabledOn: '^crew(-running)?$', page: 'revision' },
    { command: 'crewforge.followRollout', label: 'Follow Rollout', enabledOn: '^crew-flux', page: 'follow' },
    { command: 'crewforge.runFitness', label: RUN_FITNESS, enabledOn: '^crew(-flux)?$', page: 'fitness' },
    { command: 'crewforge.openFitnessDashboard', label: FITNESS, page: 'fitnessDashboard' },
    { command: 'crewforge.openCrewMemory', label: MEMORY, page: 'memory' },
    { command: 'crewforge.exportMemory', label: EXPORT_MEMORY, page: 'exportMemory' },
    { command: 'crewforge.importMemory', label: IMPORT_MEMORY, page: 'importMemory' },
    { command: 'crewforge.removeDeployment', label: UNDEPLOY, enabledOn: '^crew(-running)?$', page: 'undeploy' },
  ],
};

export const SOURCE_ACTIONS: ObjectActions = {
  view: 'crewforge.sources',
  rows: '^source-(helm|bundle)',
  actions: [
    { command: 'crewforge.deployToNamespace', label: DEPLOY_TO_MOOT, primary: true, page: 'deploy' },
    { command: 'crewforge.redeploy', label: REDEPLOY, enabledOn: DEPLOYED, page: 'redeploy' },
    { command: 'crewforge.runFitness', label: RUN_FITNESS, enabledOn: `${DEPLOYED}(-changed)?$`, page: 'fitness' },
    { command: 'crewforge.lintCrew', label: 'Lint', page: 'lint' },
    { command: 'crewforge.addAgent', label: 'Add Agent...', page: 'addAgent' },
    { command: 'crewforge.renameCrew', label: 'Rename...', page: 'rename' },
    { command: 'crewforge.removeFromList', label: 'Remove from List', page: 'removeFromList' },
    { command: 'crewforge.deleteSource', label: 'Delete Files...', page: 'deleteFiles' },
  ],
};

/** A leaf object of a crew source (an agent, a model, a policy...): its file at the line, and removing it from the source. */
export const SOURCE_OBJECT_ACTIONS: ObjectActions = {
  view: 'crewforge.sources',
  rows: '^declared-object(:|$)',
  actions: [
    { command: 'crewforge.editSource', label: 'Edit Source', enabledOn: '^declared-object(:|$)', page: 'editSource' },
    { command: 'crewforge.removeFromSource', label: 'Remove from Source...', enabledOn: '^declared-object(:|$)', page: 'removeFromSource' },
  ],
};

/** The fitness runs wherever they appear: Pause, Resume and Stop, by what the run allows. */
export const RUN_ACTIONS: ObjectActions = {
  view: 'crewforge.crews',
  rows: '-run',
  actions: [
    { command: 'crewforge.pauseRun', label: 'Pause', enabledOn: '-pause' },
    { command: 'crewforge.resumeRun', label: 'Resume', enabledOn: '-resume' },
    { command: 'crewforge.stopRun', label: 'Stop', enabledOn: '-stop' },
  ],
};

/** Every object kind with an action set. */
export const ACTION_SETS = { moot: MOOT_ACTIONS, crew: CREW_ACTIONS, source: SOURCE_ACTIONS, sourceObject: SOURCE_OBJECT_ACTIONS, run: RUN_ACTIONS } as const;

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
