import * as vscode from 'vscode';
import { escape, heading } from '../dashboard/html';
import type { PageModel } from '../dashboard/pagePanel';
import { NAMES_URL, nameProblem } from '../k8s/paths';

/** What the form's Create does: the Moot's name once it is made, or what is wrong with the name. */
export type CreateMoot = (name: string) => Promise<{ name?: string; problem?: string }>;

/** The New Moot form: the cluster it goes to, a name with live validation, the rules in one line, and Create and Cancel. */
export class NewMootPage implements PageModel {
  name = '';
  error?: string;
  busy = false;

  constructor(
    private readonly context: string,
    private readonly create: CreateMoot,
    private readonly close: () => Thenable<unknown>,
  ) {}

  title(): string {
    return 'New Moot';
  }

  refreshMs(): undefined {
    return undefined;
  }

  /** What is wrong with the name now, or undefined; nothing typed yet is not shown as a problem. */
  get problem(): string | undefined {
    return this.name.trim() === '' ? undefined : nameProblem('Moot name', this.name.trim());
  }

  /** Why Create cannot be pressed, or undefined. */
  get blocked(): string | undefined {
    return this.name.trim() === '' ? 'Enter a name.' : this.problem;
  }

  async render(): Promise<string> {
    const problem = this.problem;
    const invalid = problem ? ' aria-invalid="true"' : '';
    const shown = problem ? `<p class="problem" id="f-name-problem" role="alert">${escape(problem)}</p>` : '';
    const rules = `Lowercase letters, digits and '-', up to 63 characters; it cannot be changed later. <button type="button" class="link" data-action="learnNames">Kubernetes naming rules</button>`;
    const field = `<div class="field"><label for="f-name">Name</label><input type="text" id="f-name" data-field="name" value="${escape(this.name)}" aria-describedby="f-name-rules" autocomplete="off" spellcheck="false" data-autofocus${invalid}>${shown}<p class="muted" id="f-name-rules">${rules}</p></div>`;
    const blocked = this.blocked;
    const title = `New Moot in ${this.context}`;
    const make = blocked && !this.busy
      ? `<span class="action"><button type="button" class="btn primary" data-action="make" aria-describedby="why-make" disabled>Create</button><span class="reason" id="why-make">${escape(blocked)}</span></span>`
      : '<button type="button" class="btn primary" data-action="make">Create</button>';
    const error = this.error ? `<p class="error" role="alert">${escape(this.error)}</p>` : '';
    return `<div class="form">${heading('h1', escape(title), undefined)}${field}${error}<div class="actions">${make}<button type="button" class="btn" data-action="cancel" data-cancel>Cancel</button></div></div>`;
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
    try {
      const { field, value } = JSON.parse(arg ?? '') as { field?: unknown; value?: unknown };
      if (field === 'name' && typeof value === 'string') {
        this.name = value;
        this.error = undefined;
      }
    } catch {
      // Not a field report from the page: ignored.
    }
  }

  private async make(): Promise<void> {
    if (this.busy || this.blocked) return;
    this.busy = true;
    this.error = undefined;
    try {
      const made = await this.create(this.name);
      if (made.problem) this.error = made.problem;
      else await this.close();
    } catch (err) {
      this.error = err instanceof Error ? err.message : String(err);
    } finally {
      this.busy = false;
    }
  }
}
