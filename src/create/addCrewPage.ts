import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import type { Connection } from '../connection';
import { crewNameProblem, deriveCrewName, displayNameProblem, MAX_CREW_NAME } from '../crew/displayName';
import { badge, button, escape, formBar, heading, note, type ButtonSpec } from '../dashboard/html';
import { redact } from '../redact';
import { said } from '../views/said';
import type { PageModel } from '../dashboard/pagePanel';
import { NAMES_URL, nameProblem } from '../k8s/paths';
import type { CrewSource } from '../source/discover';
import type { Exec } from '../source/render';
import type { SourceNode } from '../views/sourceTree';
import { logOutput, showErrorText, showOutput } from '../views/notify';
import { DEFAULT_CREW_ARCHETYPE, KMOOT_RELEASES, kmootProblem, ScaffoldError, scaffoldCrew } from './scaffold';

/** Where the Open dialog was last pointed, kept so the next one starts there. */
export const LAST_FOLDER_KEY = 'crewforge.lastFolder';

/** The two things Add Crew does. */
export type Mode = 'create' | 'add';

/** One crew found in a folder: its source, and whether Crew Sources lists it already. */
export interface Found {
  source: CrewSource;
  added: boolean;
}

/** Everything the page shows and the person has typed or ticked. */
export interface FormState {
  mode: Mode;
  display: string;
  name: string;
  /** True once the person typed in the Kubernetes name, so it stops following the display name. */
  nameEdited: boolean;
  folder: string;
  /** The CrewArchetype the new crew runs on, as `Crew.spec.archetype`. */
  archetype: string;
  /** The CrewArchetypes the cluster has, when it could be read; the field is text when it could not. */
  archetypes?: string[];
  found?: Found[];
  /** The roots of the found crews that are ticked. */
  ticked: Set<string>;
  busy: boolean;
  error?: string;
  /** Whether the error is kmoot's, which has a way out: its releases page. */
  kmootError: boolean;
  /** Whether kmoot's own words went to the output channel, which the error then offers to show. */
  hasOutput?: boolean;
  info?: string;
  /** Set when the page was opened on a Moot: the crew is made for it and deployed to it. */
  moot?: { name: string; namespace: string };
}

/** Why a CrewArchetype name is not a Kubernetes name, or undefined when it is. */
const archetypeProblem = (name: string): string | undefined => {
  const problem = nameProblem('CrewArchetype', name);
  return problem && `CrewArchetype: ${problem}`;
};

/** The first thing wrong with a Create form, in plain words, or undefined when it can be created. */
export function createProblem(state: Pick<FormState, 'display' | 'name' | 'folder'> & { archetype?: string }, isFolder: (dir: string) => boolean, exists: (target: string) => boolean): string | undefined {
  if (state.display.trim() !== '') {
    const shown = displayNameProblem(state.display);
    if (shown) return `Display name: ${shown}`;
  }
  const named = crewNameProblem(state.name);
  if (named) return `Kubernetes name: ${named}`;
  const archetype = state.archetype === undefined ? undefined : archetypeProblem(state.archetype);
  if (archetype) return archetype;
  if (state.folder.trim() === '') return 'Choose a folder.';
  if (!isFolder(state.folder.trim())) return `The folder ${state.folder.trim()} does not exist.`;
  const target = path.join(state.folder.trim(), state.name.trim());
  return exists(target) ? `${target} already exists.` : undefined;
}

/** The crew's name in the words of the page: the display name, with the Kubernetes name beside it when they differ. */
function crewLabel(source: CrewSource): string {
  return source.title ?? source.label;
}

/** What to count in a button: "Add 1 crew", "Add 2 crews". */
function addLabel(n: number): string {
  if (n === 0) return 'Add crews';
  return `Add ${n} ${n === 1 ? 'crew' : 'crews'}`;
}

/** The effects the page needs; each is replaceable so a test answers what a dialog or a cluster would. */
export interface AddCrewDeps {
  exec: Exec;
  connection: () => Pick<Connection, 'source' | 'context'> | undefined;
  /** The names of the CrewArchetypes the cluster has; rejects or is absent when it cannot be read. */
  archetypes?: () => Promise<string[]>;
  list: { add(roots: string[]): Promise<void>; roots(): string[] };
  find: (folder: string) => Promise<CrewSource[]>;
  reload: () => Promise<SourceNode[]>;
  reveal: (node: SourceNode) => Thenable<void>;
  openCrew: (node: SourceNode) => void;
  memory?: { get<T>(key: string): T | undefined; update(key: string, value: unknown): Thenable<void> };
  workspaceFolders: () => string[];
  /** The folder dialog, starting at `start`; the folder picked, or undefined when cancelled. */
  browse?: (start: string | undefined) => Promise<string | undefined>;
  /** Runs after a crew is created and listed, with its folder. */
  created?: (root: string) => Promise<void>;
  /** Deploys a crew just created to the Moot the page was opened on (its namespace). */
  deployHere?: (root: string, namespace: string) => Promise<void>;
  /** Closes the page. */
  close?: () => Thenable<unknown>;
  isFolder?: (dir: string) => boolean;
  exists?: (target: string) => boolean;
  /** Shows progress while `task` runs. */
  progress?: <T>(title: string, task: () => Promise<T>) => Thenable<T>;
}

const isFolderOnDisk = (dir: string): boolean => {
  try {
    return fs.statSync(dir).isDirectory();
  } catch {
    return false;
  }
};

export async function browseDialog(start: string | undefined): Promise<string | undefined> {
  const picked = await vscode.window.showOpenDialog({
    canSelectFolders: true,
    canSelectFiles: false,
    canSelectMany: false,
    openLabel: 'Choose Folder',
    title: 'Add Crew: the folder',
    ...(start ? { defaultUri: vscode.Uri.file(start) } : {}),
  });
  return picked?.[0]?.fsPath;
}

/**
 * The Add Crew page: one form with two choices, Create a new crew and Add an existing crew. The state lives here, the
 * markup is rendered from it, and the page only reports what was typed or pressed, so validation and every effect
 * stay in the extension. Problems show on the page, never as notifications.
 */
export class AddCrewPage implements PageModel {
  readonly state: FormState;

  constructor(private readonly deps: AddCrewDeps) {
    const folder = deps.memory?.get<string>(LAST_FOLDER_KEY) ?? deps.workspaceFolders()[0] ?? '';
    this.state = { mode: 'create', display: '', name: '', nameEdited: false, folder, archetype: DEFAULT_CREW_ARCHETYPE, ticked: new Set(), busy: false, kmootError: false };
  }

  title(): string {
    return this.state.moot ? `New crew in Moot ${this.state.moot.name}` : 'Add Crew';
  }

  refreshMs(): undefined {
    return undefined;
  }

  private get isFolder(): (dir: string) => boolean {
    return this.deps.isFolder ?? isFolderOnDisk;
  }

  private get exists(): (target: string) => boolean {
    return this.deps.exists ?? fs.existsSync;
  }

  /** Points the form at a folder (Create Crew Here) and a step to run once the crew is created. */
  use(here?: { folder?: string; created?: (root: string) => Promise<void>; moot?: { name: string; namespace: string } }): void {
    if (here?.folder) this.state.folder = here.folder;
    this.state.moot = here?.moot;
    if (here?.moot) this.state.mode = 'create';
    this.created = here?.created;
  }

  private created?: (root: string) => Promise<void>;

  /** Why Create cannot be pressed, or undefined when it can. */
  get createBlocked(): string | undefined {
    return createProblem(this.state, this.isFolder, this.exists);
  }

  /** The crews of the found list the person ticked and Crew Sources does not list yet. */
  get chosen(): Found[] {
    return (this.state.found ?? []).filter((f) => !f.added && this.state.ticked.has(f.source.root));
  }

  async render(): Promise<string> {
    if (this.state.mode === 'create' && this.state.archetypes === undefined) this.state.archetypes = await this.deps.archetypes?.().catch(() => []) ?? [];
    return renderForm(this.state, this.createBlocked, this.chosen.length);
  }

  /** What the page's controls do, by name. */
  readonly actions: PageModel['actions'] = {
    field: async (arg) => this.field(arg),
    browse: async () => this.browse(),
    create: async () => this.create(),
    search: async () => this.search(),
    add: async () => this.addChosen(),
    cancel: async () => {
      await this.close();
    },
    learnNames: async () => {
      await vscode.env.openExternal(vscode.Uri.parse(NAMES_URL));
    },
    showOutput: async () => showOutput(),
    openReleases: async () => {
      await vscode.env.openExternal(vscode.Uri.parse(KMOOT_RELEASES));
    },
  };

  private close(): Thenable<unknown> {
    return (this.deps.close ?? (() => vscode.commands.executeCommand('workbench.action.closeActiveEditor')))();
  }

  /** A typed or ticked control: its name and value, as the page reports them. Anything else is ignored: the page is untrusted. */
  field(arg?: string): void {
    let parsed: { field?: unknown; value?: unknown };
    try {
      parsed = JSON.parse(arg ?? '') as { field?: unknown; value?: unknown };
    } catch {
      return;
    }
    if (typeof parsed.field !== 'string' || typeof parsed.value !== 'string') return;
    this.apply(parsed.field, parsed.value);
  }

  private apply(field: string, value: string): void {
    const s = this.state;
    s.error = undefined;
    s.kmootError = false;
    s.hasOutput = false;
    if (field.startsWith('pick:')) (value === 'true' ? this.tickOn : this.tickOff).call(this, field.slice('pick:'.length));
    else if (field === 'mode') s.mode = value === 'add' ? 'add' : 'create';
    else if (field === 'display') this.typeDisplay(value);
    else if (field === 'archetype') s.archetype = value;
    else if (field === 'name') {
      s.name = value;
      s.nameEdited = value.trim() !== '';
    } else if (field === 'folder') {
      s.folder = value;
      s.found = undefined;
    }
  }

  private tickOn(root: string): void {
    this.state.ticked.add(root);
  }

  private tickOff(root: string): void {
    this.state.ticked.delete(root);
  }

  /** The display name was typed: the Kubernetes name follows it until the person edits that one. */
  private typeDisplay(value: string): void {
    this.state.display = value;
    if (!this.state.nameEdited) this.state.name = value.trim() === '' ? '' : deriveCrewName(value);
  }

  private async browse(): Promise<void> {
    const start = this.state.folder.trim() || this.deps.workspaceFolders()[0];
    const picked = await (this.deps.browse ?? browseDialog)(start);
    if (!picked) return;
    this.state.folder = picked;
    this.state.found = undefined;
    this.state.error = undefined;
    await this.deps.memory?.update(LAST_FOLDER_KEY, picked);
  }

  /** Runs a step with the page marked busy; a failure shows on the page, never as a notification. */
  private async guarded(step: () => Promise<void>): Promise<void> {
    if (this.state.busy) return;
    this.state.busy = true;
    this.state.error = undefined;
    this.state.kmootError = false;
    this.state.hasOutput = false;
    try {
      await step();
    } catch (err) {
      this.state.error = err instanceof Error ? err.message : String(err);
      if (err instanceof ScaffoldError) {
        logOutput(`kmoot failed: ${err.detail}`);
        this.state.hasOutput = true;
      }
    } finally {
      this.state.busy = false;
    }
  }

  private create(): Promise<void> {
    return this.guarded(async () => {
      const blocked = this.createBlocked;
      if (blocked) {
        this.state.error = blocked;
        return;
      }
      const problem = await kmootProblem(this.deps.exec);
      if (problem) {
        this.state.error = problem;
        this.state.kmootError = true;
        return;
      }
      const parent = this.state.folder.trim();
      const name = this.state.name.trim();
      const displayName = this.state.display.trim() || name;
      const created = await scaffoldCrew(this.deps.exec, { name, displayName, parent, members: 1, archetype: this.state.archetype.trim() }, this.deps.connection());
      if (created.warnings) logOutput(`kmoot: ${created.warnings}`);
      await this.deps.memory?.update(LAST_FOLDER_KEY, parent);
      await this.deps.list.add([created.root]);
      await (this.created ?? this.deps.created)?.(created.root);
      const node = (await this.deps.reload()).find((n) => n.kind === 'source' && n.entry.source.root === created.root);
      if (!node) {
        this.state.error = `Created ${created.root}, but Crew Sources does not list it.`;
        return;
      }
      await this.deps.reveal(node);
      this.deps.openCrew(node);
      await this.close();
      this.deployHere(created.root, name);
    });
  }

  /** On a Moot's page: says the crew goes to the Moot, and deploys it there; a failure is said as the deploy says it. */
  private deployHere(root: string, name: string): void {
    const moot = this.state.moot;
    if (!moot || !this.deps.deployHere) return;
    said(`Created ${name}. Deploying it to the Moot ${moot.name}.`);
    void this.deps.deployHere(root, moot.namespace).catch((err: unknown) => {
      void showErrorText(`CrewForge: ${name} was created, but deploying it to the Moot ${moot.name} failed: ${redact(err instanceof Error ? err.message : String(err))}`);
    });
  }

  private search(): Promise<void> {
    return this.guarded(async () => {
      const folder = this.state.folder.trim();
      if (folder === '' || !this.isFolder(folder)) {
        this.state.error = folder === '' ? 'Choose a folder.' : `The folder ${folder} does not exist.`;
        return;
      }
      await this.deps.memory?.update(LAST_FOLDER_KEY, folder);
      const run = this.deps.progress ?? ((title, task) => vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title }, task));
      const sources = await run(`Searching ${folder} for crews`, () => this.deps.find(folder));
      const have = new Set(this.deps.list.roots());
      const found = sources.map((source): Found => ({ source, added: have.has(source.root) })).sort((a, b) => a.source.root.localeCompare(b.source.root));
      this.state.found = found;
      this.state.ticked = new Set(found.filter((f) => !f.added).map((f) => f.source.root));
      this.state.info = found.length === 0 ? `No crews found in this folder (${folder}).` : undefined;
    });
  }

  private addChosen(): Promise<void> {
    return this.guarded(async () => {
      const roots = this.chosen.map((f) => f.source.root);
      if (roots.length === 0) return;
      await this.deps.list.add(roots);
      const nodes = await this.deps.reload();
      for (const root of roots) {
        const node = nodes.find((n) => n.kind === 'source' && n.entry.source.root === root);
        if (node) await this.deps.reveal(node);
      }
      await this.close();
    });
  }
}

/** The radio choices with their one-sentence instructions. */
function modeChoices(mode: Mode): string {
  const choice = (value: Mode, label: string, hint: string) =>
    `<label class="choice"><input type="radio" name="mode" id="mode-${value}" value="${value}" data-field="mode"${mode === value ? ' checked' : ''}> ${escape(label)}<span class="hint muted">${escape(hint)}</span></label>`;
  return `<fieldset><legend>What do you want to do?</legend>${choice('create', 'Create a new crew', 'Scaffold a crew chart in a folder you choose, ready to edit and deploy.')}${choice('add', 'Add an existing crew', 'Find crews you already have in a folder and list them in Crew Sources.')}</fieldset>`;
}

function folderField(state: FormState, id: string): string {
  return `<div class="field"><label for="${id}">Folder</label><div class="row"><input type="text" id="${id}" data-field="folder" value="${escape(state.folder)}" autocomplete="off" spellcheck="false"><button type="button" class="btn" data-action="browse">Browse...</button></div></div>`;
}

export function textField(id: string, label: string, field: string, value: string, hint: string, problem?: string, autofocus = false): string {
  const described = `${id}-hint`;
  const invalid = problem ? ' aria-invalid="true"' : '';
  const shown = problem ? `<p class="problem" id="${id}-problem" role="alert">${escape(problem)}</p>` : '';
  const af = autofocus ? ' data-autofocus' : '';
  return `<div class="field"><label for="${id}">${escape(label)}</label><input type="text" id="${id}" data-field="${field}" value="${escape(value)}" aria-describedby="${described}" autocomplete="off" spellcheck="false"${invalid}${af}>${shown}<p class="muted" id="${described}">${hint}</p></div>`;
}

const ARCHETYPE_HINT = "How the crew's agents work together: its roles, phases and signals (a CrewArchetype). The crew names it in spec.archetype.";

/** The CrewArchetype choice: the cluster's archetypes to pick from when they could be read, a name to type when not. */
function archetypeField(state: FormState): string {
  const names = state.archetypes ?? [];
  if (names.length === 0) {
    const problem = archetypeProblem(state.archetype);
    return textField('f-archetype', 'CrewArchetype', 'archetype', state.archetype, `${ARCHETYPE_HINT} The cluster's archetypes could not be listed.`, problem);
  }
  const all = names.includes(state.archetype) ? names : [state.archetype, ...names];
  const options = all.map((n) => `<option value="${escape(n)}"${n === state.archetype ? ' selected' : ''}>${escape(n)}</option>`).join('');
  return `<div class="field"><label for="f-archetype">CrewArchetype</label><select id="f-archetype" data-field="archetype" aria-describedby="f-archetype-hint">${options}</select><p class="muted" id="f-archetype-hint">${escape(ARCHETYPE_HINT)}</p></div>`;
}

const NAME_RULE = `Lowercase letters, digits and '-', at most ${MAX_CREW_NAME} characters. <button type="button" class="link" data-action="learnNames" title="Opens the Kubernetes page on names">Learn more about Kubernetes names</button>`;

function createForm(state: FormState): string {
  const displayProblem = state.display.trim() === '' ? undefined : displayNameProblem(state.display);
  const nameProblem = state.name === '' ? undefined : crewNameProblem(state.name);
  const folder = state.folder.trim();
  const preview = state.name.trim() && folder ? `Creates ${path.join(folder, state.name.trim())}${path.sep}` : 'Creates the crew in a folder named after its Kubernetes name.';
  const fields =
    textField('f-display', 'Display name', 'display', state.display, 'The name people read; any text. Optional: the Kubernetes name is used when it is empty.', displayProblem, true) +
    textField('f-name', 'Kubernetes name', 'name', state.name, state.nameEdited ? NAME_RULE : `Follows the display name until you change it. ${NAME_RULE}`, nameProblem) +
    archetypeField(state) +
    folderField(state, 'f-folder');
  return `${fields}<p class="preview" aria-live="polite">${escape(preview)}</p>`;
}

function foundList(state: FormState): string {
  const found = state.found;
  if (!found) return '';
  if (found.length === 0) return note(state.info ?? 'No crews found.');
  const folder = state.folder.trim();
  const item = (f: Found) => {
    const where = path.relative(folder, f.source.root) || '.';
    const checked = f.added || state.ticked.has(f.source.root) ? ' checked' : '';
    const disabled = f.added ? ' disabled' : '';
    const kind = f.source.kind === 'helm' ? 'Helm chart' : 'Bundle';
    const mark = f.added ? ` ${badge('already added', 'good', 'Crew Sources already lists this crew.')}` : '';
    const id = `pick-${escape(f.source.root)}`;
    return `<li><label><input type="checkbox" id="${id}" data-field="pick:${escape(f.source.root)}"${checked}${disabled}> ${escape(crewLabel(f.source))} <span class="muted">(${kind})</span>${mark}</label><span class="where muted">${escape(where)}</span></li>`;
  };
  return `<ul class="found" aria-label="Crews found">${found.map(item).join('')}</ul>`;
}

function addForm(state: FormState): string {
  const folder = folderField(state, 'f-folder');
  const search = button({ action: 'search', label: 'Search', title: 'Look for crews in the folder', disabled: state.folder.trim() === '' ? 'Choose a folder.' : undefined });
  return `${folder}${search}${foundList(state)}`;
}

/** The whole page, from its state. Every value is escaped. */
export function renderForm(state: FormState, blocked: string | undefined, chosen: number): string {
  const body = state.mode === 'create' ? createForm(state) : addForm(state);
  return `<div class="form">${formHead(state)}${body}${formError(state)}${formBar(primaryOf(state, blocked, chosen))}</div>`;
}

/** The error under the form, with the ways out its cause offers; none while a step runs. */
function formError(state: FormState): string {
  if (!state.error || state.busy) return '';
  const releases = state.kmootError ? ' <button type="button" class="link" data-action="openReleases">Open Releases</button>' : '';
  const output = state.hasOutput ? ' <button type="button" class="link" data-action="showOutput">Show Output</button>' : '';
  return `<p class="error" role="alert">${escape(state.error)}${releases}${output}</p>`;
}

/** The primary button of the mode: Create, or Add with the count of ticked crews, off with its reason. */
function primaryOf(state: FormState, blocked: string | undefined, chosen: number): ButtonSpec {
  if (state.mode === 'create') return { action: 'create', label: 'Create', title: 'Scaffold the crew and open it', disabled: blocked && !state.busy ? blocked : undefined };
  const why = state.found ? 'Tick a crew to add.' : 'Search a folder first.';
  return { action: 'add', label: addLabel(chosen), title: 'List the ticked crews in Crew Sources', disabled: chosen === 0 ? why : undefined };
}

/** The heading: Add Crew with its two choices, or, on a Moot, the one thing the form does there. */
function formHead(state: FormState): string {
  const moot = state.moot;
  if (!moot) return `${heading('h1', 'Add Crew', undefined)}${modeChoices(state.mode)}`;
  const name = escape(moot.name);
  const title = heading('h1', 'New crew in Moot ' + name, undefined);
  return title + '<p>The crew is made in a folder you choose, then deployed to the Moot ' + name + '.</p>';
}
