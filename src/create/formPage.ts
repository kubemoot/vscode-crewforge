import * as vscode from 'vscode';
import { escape, formBar, heading } from '../dashboard/html';
import { PagePanel, type PageModel } from '../dashboard/pagePanel';
import { textField } from './addCrewPage';

/** One control of a form: a line of text, one choice among radio buttons, or any number of checkboxes. */
export type FormField =
  | { key: string; type: 'text'; label: string; hint?: string; value?: string; check?: (value: string) => string | undefined }
  | { key: string; type: 'area'; label: string; hint?: string; value?: string; check?: (value: string) => string | undefined }
  | { key: string; type: 'note'; label: string; value: string; reason: string; hint?: undefined; /** What the form answers for it; its value when not given. */ answer?: string; /** A command the note offers as a link. */ link?: { label: string; command: string } }
  | { key: string; type: 'select'; label: string; hint?: string; items: { value: string; label: string }[]; value?: string }
  | { key: string; type: 'pick'; label: string; hint?: string; items: { value: string; label: string; says?: string }[]; value?: string }
  | { key: string; type: 'many'; label: string; hint?: string; items: { value: string; label: string; says?: string }[]; values?: string[] };

/** What Save does with the answers: a problem in plain words, or nothing when it worked. */
export type FormApply = (answers: FormAnswers) => Promise<string | undefined>;

/** What a form asks and says. */
export interface FormSpec {
  /** The tab's title and the page's heading. */
  title: string;
  /** A sentence or two at the top, in plain words. */
  intro?: string;
  /** The primary button's label. */
  submit: string;
  fields: FormField[];
  /** What Save does with the answers, while the form stays open: a problem in plain words keeps the form open with the input intact and shows it inline; nothing means it worked and the form closes. */
  apply?: FormApply;
  /** A problem that spans fields, checked after each field is; undefined when the answers are fine. */
  validate?: (answers: FormAnswers) => string | undefined;
  /** A form that changes something that exists: its primary button stays off, saying so, until an answer differs from what the form opened with. */
  needsChange?: boolean;
}

/** The answers: a string for text and pick fields, a list for many. */
export type FormAnswers = Record<string, string | string[]>;

/** What a field holds before the person touches it. */
function initial(f: FormField): string | string[] {
  if (f.type === 'many') return [...(f.values ?? [])];
  if (f.type === 'note') return f.answer ?? f.value;
  return f.type === 'pick' || f.type === 'select' ? chosenOf(f) : (f.value ?? '');
}

/** The item a pick or a dropdown starts on: its value, else its first. */
function chosenOf(f: Extract<FormField, { type: 'pick' | 'select' }>): string {
  return f.value ?? f.items[0]?.value ?? '';
}

/**
 * A form page for any list of questions. The page reports what is typed or ticked; this model checks it as the
 * person types, keeps the primary button off with its reason until every answer passes, and hands the answers to
 * `done` when the person presses it (Enter does the same). Cancel and closing the tab hand it nothing.
 */
export class FormPage implements PageModel {
  readonly answers: FormAnswers = {};
  private finished = false;
  private busy = false;
  error?: string;

  constructor(
    private readonly spec: FormSpec,
    private readonly done: (answers: FormAnswers | undefined) => void,
    private readonly close: () => Thenable<unknown>,
  ) {
    for (const f of spec.fields) this.answers[f.key] = initial(f);
    this.opened = JSON.stringify(this.answers);
  }

  /** The answers the form opened with, to tell whether anything changed. */
  private readonly opened: string;

  title(): string {
    return this.spec.title;
  }

  refreshMs(): undefined {
    return undefined;
  }

  closed(): void {
    this.finish(undefined);
  }

  private finish(answers: FormAnswers | undefined): void {
    if (this.finished) return;
    this.finished = true;
    this.done(answers);
  }

  /** What is wrong with one field now, or undefined. */
  problemOf(f: FormField): string | undefined {
    const value = this.answers[f.key];
    if (f.type === 'text' || f.type === 'area') return f.check?.(String(value));
    if (f.type === 'pick' || f.type === 'select') return f.items.some((i) => i.value === value) ? undefined : 'Choose one.';
    return undefined;
  }

  /** Why the primary button cannot be pressed, or undefined when it can. */
  get blocked(): string | undefined {
    for (const f of this.spec.fields) {
      const problem = this.problemOf(f);
      if (problem) return `${f.label}: ${problem}`;
    }
    if (this.spec.needsChange && JSON.stringify(this.answers) === this.opened) return 'Nothing has changed yet.';
    return this.spec.validate?.(this.answers);
  }

  async render(): Promise<string> {
    const first = this.spec.fields.find((f) => f.type === 'text' || f.type === 'area')?.key;
    const fields = this.spec.fields.map((f) => this.control(f, f.key === first)).join('');
    const blocked = this.blocked;
    // A problem already shown under its field is not said a second time beside the button.
    const shown = this.spec.fields.some((f) => (f.type === 'text' || f.type === 'area') && String(this.answers[f.key]).trim() !== '' && this.problemOf(f));
    const submit = formBar({ action: 'submit', label: this.spec.submit, title: '', disabled: blocked && shown ? 'Fix the problem above.' : blocked });
    const intro = this.spec.intro ? `<p>${escape(this.spec.intro)}</p>` : '';
    const error = this.error ? `<p class="error" role="alert">${escape(this.error)}</p>` : '';
    return `<div class="form">${heading('h1', escape(this.spec.title), undefined)}${intro}${fields}${error}${submit}</div>`;
  }

  private areaControl(f: FormField, hint: string, autofocus: boolean): string {
    const value = String(this.answers[f.key]);
    const problem = value.trim() === '' ? undefined : this.problemOf(f);
    const shown = problem ? `<p class="problem" id="f-${f.key}-problem" role="alert">${escape(problem)}</p>` : '';
    const area = `<textarea id="f-${f.key}" rows="6" data-field="${escape(f.key)}" aria-describedby="f-${f.key}-hint"${problem ? ' aria-invalid="true"' : ''}${autofocus ? ' data-autofocus' : ''}>${escape(value)}</textarea>`;
    return `<div class="field"><label for="f-${f.key}">${escape(f.label)}</label>${area}${shown}<p class="muted" id="f-${f.key}-hint">${hint}</p></div>`;
  }

  private control(f: FormField, autofocus: boolean): string {
    const hint = f.hint ? escape(f.hint) : '';
    if (f.type === 'area') return this.areaControl(f, hint, autofocus);
    if (f.type === 'text') {
      const value = String(this.answers[f.key]);
      const problem = value.trim() === '' ? undefined : this.problemOf(f);
      return textField(`f-${f.key}`, f.label, f.key, value, hint, problem, autofocus);
    }
    if (f.type === 'note') {
      const link = f.link ? `<p><button type="button" class="link" data-action="open" data-arg="${escape(f.link.command)}">${escape(f.link.label)}</button></p>` : '';
      return `<div class="field"><label>${escape(f.label)}</label><p>${escape(f.value)}</p><p class="muted">${escape(f.reason)}</p>${link}</div>`;
    }
    if (f.type === 'select') {
      const chosen = this.answers[f.key];
      const options = f.items.map((i) => `<option value="${escape(i.value)}"${i.value === chosen ? ' selected' : ''}>${escape(i.label)}</option>`).join('');
      return `<div class="field"><label for="f-${f.key}">${escape(f.label)}</label><select id="f-${f.key}" data-field="${escape(f.key)}" aria-describedby="f-${f.key}-hint">${options}</select><p class="muted" id="f-${f.key}-hint">${hint}</p></div>`;
    }
    const id = (v: string) => `f-${f.key}-${escape(v)}`;
    const chosen = this.answers[f.key];
    const control = (i: { value: string; label: string; says?: string }) => {
      const on = f.type === 'pick' ? chosen === i.value : (chosen as string[]).includes(i.value);
      const input = f.type === 'pick' ? 'radio' : 'checkbox';
      const name = f.type === 'pick' ? ` name="${escape(f.key)}"` : '';
      const field = f.type === 'pick' ? f.key : `${f.key}:${i.value}`;
      const says = i.says ? `<span class="hint muted">${escape(i.says)}</span>` : '';
      return `<label class="choice"><input type="${input}"${name} id="${id(i.value)}" value="${escape(i.value)}" data-field="${escape(field)}"${on ? ' checked' : ''}> ${escape(i.label)}${says}</label>`;
    };
    const note = hint ? `<p class="muted">${hint}</p>` : '';
    return `<fieldset><legend>${escape(f.label)}</legend>${note}${f.items.map(control).join('')}</fieldset>`;
  }

  readonly actions: PageModel['actions'] = {
    field: async (arg) => this.field(arg),
    submit: async () => this.submit(),
    open: async (arg) => {
      const offered = this.spec.fields.some((f) => f.type === 'note' && f.link?.command === arg);
      if (offered && arg) await vscode.commands.executeCommand(arg);
    },
    cancel: async () => {
      this.finish(undefined);
      await this.close();
    },
  };

  /** A typed, picked or ticked control, as the page reports it; anything else is ignored. */
  field(arg?: string): void {
    let parsed: { field?: unknown; value?: unknown };
    try {
      parsed = JSON.parse(arg ?? '') as { field?: unknown; value?: unknown };
    } catch {
      return;
    }
    const { field, value } = parsed;
    if (typeof field !== 'string' || typeof value !== 'string') return;
    this.error = undefined;
    const [key, item] = field.split(/:(.*)/s);
    const spec = this.spec.fields.find((f) => f.key === key);
    if (spec) this.accept(spec, item, value);
  }

  /** Takes a reported value into the answers when the field offers it: any text for a text field, a listed item for a pick or a tick. */
  private accept(spec: FormField, item: string | undefined, value: string): void {
    if (spec.type === 'note') return;
    if (spec.type === 'text' || spec.type === 'area') this.answers[spec.key] = value;
    else if (spec.type === 'many') {
      if (spec.items.some((i) => i.value === item)) this.tick(spec.key, item, value === 'true');
    } else if (spec.items.some((i) => i.value === value)) this.answers[spec.key] = value;
  }

  private tick(key: string, item: string | undefined, on: boolean): void {
    const now = (this.answers[key] as string[]).filter((v) => v !== item);
    this.answers[key] = on && item !== undefined ? [...now, item] : now;
  }

  private async submit(): Promise<void> {
    if (this.blocked) {
      this.error = this.blocked;
      return;
    }
    const answers = { ...this.answers };
    if (this.spec.apply) {
      if (this.busy) return;
      this.busy = true;
      this.error = undefined;
      try {
        this.error = await this.spec.apply(answers);
      } finally {
        this.busy = false;
      }
      if (this.error) return;
    }
    this.finish(answers);
    await this.close();
  }
}

/**
 * Shows a form and resolves with the answers when the person submits, or undefined when the person cancels or closes
 * the tab. The tab closing always answers, so nothing waits on a form that is gone.
 */
export function askForm(extensionUri: vscode.Uri, key: string, spec: FormSpec): Promise<FormAnswers | undefined> {
  PagePanel.find(key)?.close();
  return new Promise((resolve) => {
    PagePanel.show(extensionUri, key, new FormPage(spec, resolve, async () => PagePanel.find(key)?.close()));
  });
}
