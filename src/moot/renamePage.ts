import * as vscode from 'vscode';
import { escape, formBar, heading } from '../dashboard/html';
import type { PageModel } from '../dashboard/pagePanel';
import { NAMES_URL, mootNameProblem } from '../k8s/paths';
import type { RenameResult } from './rename';

/** What the form's Rename does: the new name, and a callback for each step it reaches. */
export type RenameRun = (name: string, progress: (message: string) => void) => Promise<RenameResult>;

const RULES = `Lowercase letters, digits and '-', up to 63 characters (RFC 1123). <button type="button" class="link" data-action="learnNames">Kubernetes naming rules</button>`;

/** One step the rename has reached, as a list item. */
const step = (text: string): string => '<li>' + escape(text) + '</li>';

/**
 * The Rename Moot form: the current name prefilled and selected, live validation with the naming rules one click away, a check
 * that the name is free, and the steps shown while the Moot is copied, made Ready and the old one deleted.
 */
export class RenameMootPage implements PageModel {
  name: string;
  error?: string;
  busy = false;
  /** Whether the person ticked that the old Moot's memory is deleted with it. */
  understood = false;
  /** The steps reached so far, in words. */
  steps: string[] = [];

  constructor(
    private readonly old: string,
    private readonly context: string,
    /** The names of the Moots the view knows, to say a name is taken before anything is sent. */
    private readonly known: () => string[],
    private readonly run: RenameRun,
    private readonly close: () => Thenable<unknown>,
    private readonly done: (name: string) => void,
  ) {
    this.name = old;
  }

  title(): string {
    return `Rename ${this.old}`;
  }

  /** Reads while the rename runs, so the steps show; a safety net for the page, the steps themselves follow the cluster. */
  refreshMs(): number | undefined {
    return this.busy ? 500 : undefined;
  }

  /** What is wrong with the name now, or undefined; the name it opened with is not a problem until the person presses Rename. */
  get problem(): string | undefined {
    const wanted = this.name.trim();
    if (wanted === '' || wanted === this.old) return undefined;
    return mootNameProblem(wanted) ?? (this.known().includes(wanted) ? `${wanted} already exists on ${this.context}.` : undefined);
  }

  /** Why Rename cannot be pressed, or undefined. */
  get blocked(): string | undefined {
    if (this.name.trim() === '') return 'Enter a name.';
    if (this.name.trim() === this.old) return 'Type a new name.';
    if (this.problem) return 'Fix the name above.';
    return this.understood ? undefined : 'Tick the box to confirm the memory is deleted.';
  }

  async render(): Promise<string> {
    const problem = this.problem;
    const invalid = problem ? ' aria-invalid="true"' : '';
    const shown = problem ? `<p class="problem" id="f-name-problem" role="alert">${escape(problem)}</p>` : '';
    const rules = RULES;
    const field = `<div class="field"><label for="f-name">New name</label><input type="text" id="f-name" data-field="name" value="${escape(this.name)}" aria-describedby="f-name-rules" autocomplete="off" spellcheck="false" data-autofocus data-select${invalid}${this.busy ? ' disabled' : ''}>${shown}<p class="muted" id="f-name-rules">${rules}</p></div>`;
    const old = escape(this.old);
    const intro = `<p>Kubernetes cannot rename an object, so Rename makes a new Moot with the same settings, waits until it is Ready, then deletes ${old}. ${old} is deleted only when the new Moot is Ready. Moot memory is not carried over; it is deleted with the old Moot, as Delete does.</p>`;
    const confirm = `<div class="field"><label class="choice"><input type="checkbox" id="f-understood" data-field="understood"${this.understood ? ' checked' : ''}${this.busy ? ' disabled' : ''}> I understand the old Moot's memory is deleted</label></div>`;
    const steps = this.steps.length ? `<ol class="steps" aria-live="polite">${this.steps.map(step).join('')}</ol>` : '';
    const error = this.error ? `<p class="error" role="alert">${escape(this.error)}</p>` : '';
    const bar = formBar({ action: 'make', label: 'Rename', title: '', disabled: this.busy ? 'Renaming...' : this.blocked });
    const title = heading('h1', escape('Rename the Moot ' + this.old + ' on ' + this.context), undefined);
    return `<div class="form">${title}${intro}${field}${confirm}${steps}${error}${bar}</div>`;
  }

  readonly actions: PageModel['actions'] = {
    field: async (arg) => this.field(arg),
    learnNames: async () => {
      await vscode.env.openExternal(vscode.Uri.parse(NAMES_URL));
    },
    cancel: async () => {
      await this.close();
    },
    make: async () => this.make(),
  };

  field(arg?: string): void {
    if (this.busy) return;
    try {
      const { field, value } = JSON.parse(arg ?? '') as { field?: unknown; value?: unknown };
      if (field === 'understood' && (value === 'true' || value === 'false')) this.understood = value === 'true';
      if (field === 'name' && typeof value === 'string') {
        this.name = value;
        this.error = undefined;
      }
    } catch {
      // Not a field report from the page: ignored.
    }
  }

  async make(): Promise<void> {
    if (this.busy || this.blocked) return;
    this.busy = true;
    this.error = undefined;
    this.steps = [];
    try {
      const result = await this.run(this.name.trim(), (m) => this.steps.push(m));
      if (result.ok) {
        this.done(result.name);
        await this.close();
      } else this.error = result.problem;
    } catch (err) {
      this.error = err instanceof Error ? err.message : String(err);
    } finally {
      this.busy = false;
    }
  }
}
