import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import type { Connection } from '../connection';
import { KubeError } from '../k8s/request';
import { mootNameProblem } from '../k8s/paths';
import { askMootName } from './choose';
import { crewCount, listMoots, mootsServed, originOf, NO_MOOTS, readMootByName, type MootObject } from '../k8s/moot';
import type { CrewSummary } from '../k8s/crews';
import { deleteMoot, patternProblem } from './newMoot';
import { LOOK_PAUSE_MS, renameBlocked, renameMoot, type MemoryCarry, type RenameResult } from './rename';
import type { MemoryRelay } from '../memory/relay';
import { KubeTools, toDocuments } from '../deploy/deployer';
import type { Exec } from '../source/render';
import type { Manifest, YamlFormat } from '../source/manifests';
import { allowsAnonymous, ANONYMOUS_LABEL, ANONYMOUS_WARNING, audienceProblem, editableMootYaml, editsOf, issuerProblem, mootObject, mootProblem, withEdits, type MootEdits } from './manifest';
import type { FormAnswers, FormApply, FormField, FormSpec } from '../create/formPage';
import { said } from '../views/said';
import { plainServerText } from '../redact';
import { showErrorText, showWarningText } from '../views/notify';

const DELETE = 'Delete Moot and Its Data';
/** A safety net, not flow control: the delete is followed by state (the Moot is gone), and this only ends the wait. */
const GONE_POLLS = 90;
const EXPORT_FIRST = 'Export Memory First...';

/** A context name as a folder name. */
const safe = (text: string): string => text.replaceAll(/[^A-Za-z0-9._-]/g, '_');

export interface MootCommandDeps {
  /** Where the Moot files being edited live; the temporary folder when not given. */
  editDir?: string;
  connection: () => Connection;
  exec: Exec;
  yamlFormat: () => YamlFormat;
  /** Redraws the views that show Moots, after one is applied or deleted. */
  refresh: () => void;
  /** The crews the Moots view knows in a namespace, so Delete Moot can offer their memory first. */
  crewsIn?: (namespace: string) => CrewSummary[];
  /** Opens the New Moot form for a cluster; `create` is what Create runs. */
  openForm?: (context: string, create: (name: string, anonymous: boolean) => Promise<{ name?: string; problem?: string }>) => void;
  /** Opens a Moot's page, as New Moot does once the Moot is applied. */
  openPage?: (name: string) => void;
  /** Milliseconds between looks at a Moot being deleted; two seconds when not given. */
  pollMs?: number;
  /** Shows a form and resolves with its answers; when given, Edit Moot is a form page and not a file. */
  askForm?: (key: string, spec: FormSpec) => Promise<FormAnswers | undefined>;
  /** The names of the Secrets in the Moot's own space that can be its hash key, for the sign-in secret pick. */
  secrets?: (space: string | undefined, key: string | undefined) => Promise<string[]>;
  /** Opens a crew's memory page, where it can be exported. */
  openMemory?: (crew: CrewSummary) => void;
  /** The relay the Moot memory is exported and imported through when a Moot is renamed. */
  memoryRelay?: () => MemoryRelay;
  /** Opens the Rename form; `run` is what Rename runs, and `done` is told the new Moot's name once it is Ready and the old one is gone. */
  openRename?: (old: string, context: string, run: (name: string, progress: (message: string) => void) => Promise<RenameResult>, done: (name: string) => void) => void;
  /** Selects a Moot in the Moots view and opens its page. */
  select?: (name: string) => void;
}

/** "crew" for one, "crews" for more. */
const plural = (n: number, word: string): string => (n === 1 ? word : `${word}s`);

/** What the confirmation says: the crews that go, and that the data and the namespace go with the Moot. */
export function deleteDetail(name: string, crews: string[]): string {
  const crewLine = crews.length ? `Its ${plural(crews.length, 'crew')} will be deleted: ${crews.join(', ')}.` : 'It has no crews.';
  return `${crewLine} Everything the Moot stored (conversations, memory) is deleted with it, and so is everything in it. There is no way back: export the memory you want to keep first.\n\nThe operator carries the deletion out; CrewForge deletes only the Moot ${name}.`;
}

/** What is wrong with the namespace pattern or the sign-in an edited Moot sets, or undefined; the questions New Moot no longer asks are checked here. */
function specProblem(moot: Manifest): string | undefined {
  const spec = (moot.spec ?? {}) as { namespacePattern?: unknown; door?: { access?: { oidc?: { issuerURL?: unknown; audience?: unknown } } } };
  if (typeof spec.namespacePattern === 'string') {
    const bad = patternProblem(spec.namespacePattern, moot.metadata.name);
    if (bad) return bad;
  }
  const oidc = spec.door?.access?.oidc;
  if (!oidc) return undefined;
  const text = (value: unknown): string => (typeof value === 'string' ? value : '');
  return issuerProblem(text(oidc.issuerURL)) ?? audienceProblem(text(oidc.audience));
}

/** A server's field names in the words of the form's labels. */
export function formWords(text: string): string {
  return text
    .replaceAll(/\b(?:spec\.door\.access\.oidc\.)?issuerURL\b/g, 'Sign-in address')
    .replaceAll(/\b(?:spec\.door\.access\.oidc\.)?audience\b/g, 'Sign-in client id')
    .replaceAll(/\b(?:spec\.door\.)?hashKeySecretRef\b/g, 'Sign-in secret')
    .replaceAll(/\bspec\.namespacePattern\b/g, 'Name pattern for its space')
    .replaceAll(/\bissuer URL\b/gi, 'Sign-in address');
}

/** What the Edit Moot form knows beyond the answers: the Moot's space exists, the Secrets to pick the hash key from, anonymous access, and what Save does. */
export interface EditContext {
  /** The name of the Moot's space once the operator made it; the pattern cannot change after that. */
  space?: string;
  secrets?: string[];
  anonymous?: boolean;
  /** Where the Moot came from, which says where its anonymous access is set. */
  origin?: 'git' | 'crewforge' | 'kmctl';
  apply?: FormApply;
}

/** The pattern field: a text field while the Moot has no space yet, else its value read-only with the reason. */
function patternField(name: string, now: MootEdits, space: string | undefined): FormField {
  if (space) return { key: 'pattern', type: 'note', label: 'Name pattern for its space', value: now.pattern || `The install's default (${space})`, reason: 'It cannot change now that the Moot has its space. To use another pattern, delete the Moot and make a new one.' };
  return { key: 'pattern', type: 'text', label: 'Name pattern for its space', value: now.pattern, hint: "Where the Moot's crews run: the name of the space with one * for the Moot's name (for example moot-*). Leave it empty for the install's default.", check: (v) => patternProblem(v, name) };
}

/** The hash key field: one of the Secrets in the Moot's own space that hold the key, or a plain note when there is none to pick. */
function hashKeyField(now: MootEdits, secrets: string[]): FormField {
  const hint = "The Secret that holds the key the door signs its tokens with. A sign-in needs one. Pick from the Secrets in the Moot's own space.";
  const names = [...new Set([...secrets, ...(now.hashKey ? [now.hashKey] : [])])].sort((a, b) => a.localeCompare(b));
  return { key: 'hashKey', type: 'select', label: 'Sign-in secret', hint: names.length ? hint : `${hint} There is none there yet, or the Moot has no space yet: make the Secret in the space, with the key hash-key, then edit the Moot again.`, items: [{ value: '', label: 'None (no sign-in)' }, ...names.map((n) => ({ value: n, label: n }))], value: now.hashKey };
}

/** The words under the anonymous access box: the try-out warning, and for a Moot Flux applies, that git decides. */
function anonymousHint(origin?: 'git' | 'crewforge' | 'kmctl'): string {
  const git = origin === 'git' ? ' Flux applies this Moot from git and sets it back, so change the manifest in git instead.' : '';
  return `${ANONYMOUS_WARNING}${git}`;
}

/** The Edit Moot form: plain labels, plain help, and the checks the file editor made, as the person types. */
export function editMootSpec(name: string, context: string, now: MootEdits, more: EditContext = {}): FormSpec {
  return {
    title: `Edit Moot ${name}`,
    intro: `A Moot is a shared space in the cluster where crews run and keep their memory. This changes ${name} on ${context}; its name stays ${name}.`,
    submit: 'Save',
    needsChange: true,
    fields: [
      patternField(name, now, more.space),
      { key: 'issuer', type: 'text', label: 'Sign-in address', value: now.issuer, hint: 'The https address of the provider people sign in with. Leave it empty and the door takes Kubernetes tokens.', check: (v) => (v.trim() ? issuerProblem(v) : undefined) },
      { key: 'audience', type: 'text', label: 'Sign-in client id', value: now.audience, hint: 'The client id the door checks sign-ins for. Needed when there is a sign-in address.', check: () => undefined },
      hashKeyField(now, more.secrets ?? []),
      { key: 'anonymous', type: 'many', label: 'Asking without signing in', hint: anonymousHint(more.origin), items: [{ value: 'allow', label: ANONYMOUS_LABEL }], values: more.anonymous ? ['allow'] : [] },
    ],
    validate: editProblem,
    apply: more.apply,
  };
}

/** What is wrong across the sign-in answers: an address needs a client id and a secret, and either of those needs an address. */
function editProblem(a: FormAnswers): string | undefined {
  if (String(a.issuer).trim()) {
    return audienceProblem(String(a.audience)) ?? (String(a.hashKey).trim() ? undefined : 'Pick the sign-in secret: a sign-in address needs one.');
  }
  return String(a.audience).trim() ? 'Enter the sign-in address too, or empty the client id.' : undefined;
}

/** What kubectl said when it failed: its error, else its output, else its exit code. */
function failureText(result: { code: number; stdout: string; stderr: string }): string {
  return result.stderr.trim() || result.stdout.trim() || `exit ${result.code}`;
}

/** True when kubectl refused because another manager (Flux, for one) owns a field the apply sets. */
const OWNED_FIELD = /Apply failed with \d+ conflicts?|conflict with "[^"]+" using/i;

/** What an apply failure says: kubectl's own words, and the hint about Flux only when the error is about a field another manager owns. */
export function applyFailure(result: { code: number; stdout: string; stderr: string }): string {
  const text = failureText(result);
  const hint = OWNED_FIELD.test(text) ? '\nA field that another tool manages (Flux, for one) is not taken from it; the change belongs in git.' : '';
  return `kubectl apply failed: ${text}${hint}`;
}

/** What a node of the Moots view says of a Moot: the Moot, or a namespace with crews and no Moot object yet. */
export type MootTarget = { kind: string; moot?: { name: string }; group?: { namespace?: string; moot?: { name: string } } } | undefined;

/** The name of the Moot a tree node stands for, when it stands for one. */
export function mootNameOf(node: MootTarget): string | undefined {
  if (node?.kind === 'moot') return node.moot?.name;
  return node?.kind === 'namespace' ? node.group?.moot?.name : undefined;
}

/**
 * Create, edit and apply a Moot manifest. CrewForge only writes the Moot object, as it does the
 * other Kubemoot kinds; the operator owns what the Moot does, and a crew chart never renders one.
 */
export class MootCommands {
  constructor(private readonly deps: MootCommandDeps) {}

  /**
   * New Moot: opens the form page that asks for a name and whether anyone who can reach the door may ask (on by default, as kmctl's
   * scaffold has it, for a try-out). The sign-in and the pattern for its space are set later with Edit Moot. The form calls `createMoot` when the person presses Create.
   */
  async newMoot(): Promise<void> {
    // The cluster is the one the form names, whatever the context becomes while the person types.
    const connection = this.deps.connection();
    if (!(await mootsServed(connection.client))) {
      void vscode.window.showInformationMessage(NO_MOOTS);
      return;
    }
    this.deps.openForm?.(connection.context, (name, anonymous) => this.createMoot(name, connection, anonymous));
  }

  /** Applies the Moot with the install's defaults and opens its page; returns the Moot's name, or what is wrong with the name, for the form to show. */
  async createMoot(name: string, connection: Connection = this.deps.connection(), allowAnonymous = false): Promise<{ name?: string; problem?: string }> {
    const bad = mootNameProblem(name);
    if (bad) return { problem: bad };
    const wanted = name.trim();
    if (await this.readOrExplain(wanted, connection)) return { problem: `${wanted} already exists on ${connection.context}. Nothing was changed.` };
    await this.applyMoot(mootObject({ name: wanted, allowAnonymous }), connection);
    this.deps.openPage?.(wanted);
    return { name: wanted };
  }

  /** One Moot by name, or undefined when there is none; a refusal is said in words, not as the raw 403. */
  private readOrExplain(name: string, connection: Connection = this.deps.connection()): Promise<MootObject | undefined> {
    return readMootByName(connection.client, name).catch((err: unknown) => {
      if (err instanceof KubeError && err.status === 403) throw new Error(`Your account may not read the Moot ${name}. It needs get on that Moot.`, { cause: err });
      throw err;
    });
  }

  /**
   * Opens a live Moot's spec in a file of its own (never an untitled buffer): saving the file applies it to the cluster.
   * metadata.name is the Moot's own and stays what it is, since a Kubernetes name cannot change. Returns the Moot's name once it is open.
   */
  async edit(target?: MootTarget): Promise<string | undefined> {
    const connection = this.deps.connection();
    const name = mootNameOf(target) ?? (await askMootName());
    if (!name) return undefined;
    const moot = await this.readOrExplain(name, connection);
    if (!moot) {
      void vscode.window.showInformationMessage(`There is no Moot named ${name} on this cluster. New Moot makes one.`);
      return undefined;
    }
    if (this.deps.askForm) {
      await this.editInForm(name, moot, connection);
      return name;
    }
    const file = path.join(this.editRoot, safe(connection.context), `${name}.yaml`);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, editableMootYaml(moot, this.deps.yamlFormat()), 'utf8');
    this.editing.set(path.resolve(file), { name, connection });
    await vscode.window.showTextDocument(vscode.Uri.file(file), { preview: false });
    void vscode.window.showInformationMessage(`Edit the Moot ${name}, then save to apply it to ${connection.context}. metadata.name stays ${name}.`);
    return name;
  }

  /** Edit Moot as a form: what the Moot's door asks, the pattern for its space; Save applies it, Cancel changes nothing. */
  private async editInForm(name: string, moot: MootObject, connection: Connection): Promise<void> {
    const now = editsOf(moot);
    const secrets = await this.deps.secrets?.(moot.status?.namespace, moot.spec?.door?.hashKeySecretRef?.key).catch((): string[] => []);
    const apply = async (a: FormAnswers): Promise<string | undefined> => {
      const edits: MootEdits = { pattern: String(a.pattern ?? now.pattern), issuer: String(a.issuer), audience: String(a.audience), hashKey: String(a.hashKey), anonymous: (a.anonymous as string[] | undefined)?.includes('allow') ?? false };
      try {
        await this.applyMoot(withEdits(moot, name, edits), connection);
        return undefined;
      } catch (err) {
        return formWords(plainServerText(err instanceof Error ? err.message : String(err)));
      }
    };
    await this.deps.askForm?.(`edit-moot:${name}`, editMootSpec(name, connection.context, now, { space: moot.status?.namespace, secrets, anonymous: allowsAnonymous(moot), origin: originOf(moot), apply }));
  }

  /** The Moot files open for editing, by path, with the cluster each one was read from. */
  private readonly editing = new Map<string, { name: string; connection: Connection }>();

  private get editRoot(): string {
    return path.resolve(this.deps.editDir ?? path.join(os.tmpdir(), 'crewforge-moots'));
  }

  /** A Moot file was closed: forgets it and deletes the temporary file, so a later save of a file like it applies nothing by surprise. */
  async closed(file: string): Promise<boolean> {
    const key = path.resolve(file);
    if (!this.editing.delete(key)) return false;
    await fs.rm(key, { force: true });
    return true;
  }

  /**
   * A file was saved: when it is a Moot being edited, applies it to the cluster it was read from. A file of the Moot folder with no live
   * entry (its editor was closed, or the window restarted) says so and applies nothing. Any other file is none of this command's business.
   */
  async saved(file: string): Promise<boolean> {
    const key = path.resolve(file);
    const open = this.editing.get(key);
    if (!open) {
      if (!key.startsWith(this.editRoot + path.sep)) return false;
      void showErrorText('CrewForge: this Moot file is no longer open for editing, so nothing was applied. Run Edit Moot again to change the Moot.');
      return true;
    }
    const text = await fs.readFile(file, 'utf8');
    const { problem, moot } = this.problemWith(text, open.name);
    if (!moot) {
      void showErrorText(`CrewForge: ${problem} Nothing was applied.`);
      return true;
    }
    await this.applyMoot(moot, open.connection);
    return true;
  }

  /** What is wrong with the edited text as a manifest for this Moot, or the Moot to apply. */
  private problemWith(text: string, keepName: string): { problem?: string; moot?: Manifest } {
    const read = mootProblem(text);
    if ('problem' in read) return { problem: read.problem };
    if (read.moot.metadata.name !== keepName) {
      return { problem: `Edit changes the Moot ${keepName}, so metadata.name stays ${keepName}. Applying ${read.moot.metadata.name} would make a different Moot; use New Moot for that.` };
    }
    const wrong = specProblem(read.moot);
    return wrong ? { problem: wrong } : { moot: read.moot };
  }

  /**
   * Deletes a Moot after the person confirms. The confirmation names its crews and says its crews and data go with it, and
   * offers the crews' memory first. CrewForge deletes only the Moot resource: the operator removes the rest.
   */
  async delete(target?: MootTarget): Promise<boolean> {
    const connection = this.deps.connection();
    const name = mootNameOf(target) ?? (await this.pickMoot());
    if (!name) return false;
    const moot = await this.readOrExplain(name);
    if (!moot) {
      void vscode.window.showInformationMessage(`There is no Moot named ${name} on this cluster.`);
      return false;
    }
    const choice = await this.confirmDelete(moot, name);
    if (choice === EXPORT_FIRST) return this.exportFirst(name, moot.status?.namespace);
    if (choice !== DELETE) return false;
    await deleteMoot(connection.client, name);
    this.deps.refresh();
    await this.untilGone(name, connection);
    return true;
  }

  /**
   * Rename Moot: Kubernetes cannot rename an object, so this copies the Moot under the new name, waits until the copy is Ready, then
   * deletes the old one. Only a Moot with no crews can be renamed; the form opens with the current name selected.
   */
  async rename(target?: MootTarget): Promise<boolean> {
    const connection = this.deps.connection();
    const name = mootNameOf(target) ?? (await this.pickMoot('Rename which Moot?'));
    if (!name) return false;
    const blocked = await this.renameBlock(name, connection);
    if (blocked) {
      void vscode.window.showInformationMessage(blocked);
      return false;
    }
    this.deps.openRename?.(name, connection.context, (wanted, progress) => this.renameRun(name, wanted, connection, progress), (renamed) => this.deps.select?.(renamed));
    return true;
  }

  /** Why a Moot cannot be renamed, in words, or undefined when it can: it is not on the cluster, it is being deleted, or it has crews. */
  private async renameBlock(name: string, connection: Connection): Promise<string | undefined> {
    const moot = await this.readOrExplain(name, connection);
    if (!moot) return `There is no Moot named ${name} on this cluster.`;
    const why = renameBlocked(crewCount(moot, (space) => (this.deps.crewsIn?.(space) ?? []).length), moot.metadata?.deletionTimestamp !== undefined);
    return why ? `${name} cannot be renamed: ${why}.` : undefined;
  }

  /** Runs the rename on one cluster; each step reads the cluster's state, and the pause between two reads is only the wait. */
  private async renameRun(old: string, wanted: string, connection: Connection, progress: (message: string) => void): Promise<RenameResult> {
    const crewsOf = (namespace: string) => (this.deps.crewsIn?.(namespace) ?? []).length;
    const result = await renameMoot(old, wanted, {
      read: (n) => readMootByName(connection.client, n),
      create: (moot) => this.createOnly(moot, connection),
      remove: (n) => deleteMoot(connection.client, n),
      crewsOf,
      progress: (message) => {
        progress(message);
        this.deps.refresh();
      },
      pause: () => new Promise((r) => setTimeout(r, this.deps.pollMs ?? LOOK_PAUSE_MS)),
      memory: this.memoryCarry(),
    });
    return !result.ok && result.newLeft ? this.offerCleanup(result, wanted, connection) : result;
  }

  /** The copy a failed rename left behind: offers to delete it, and says in the result what was done. */
  private async offerCleanup(result: Extract<RenameResult, { ok: false }>, name: string, connection: Connection): Promise<RenameResult> {
    const remove = `Delete ${name}`;
    if ((await showWarningText(`${name} was made but the rename stopped. Delete the copy ${name}?`, { detail: result.problem }, remove)) !== remove) return result;
    try {
      await deleteMoot(connection.client, name);
      this.deps.refresh();
      return { ...result, problem: `${result.problem} The copy ${name} was deleted.` };
    } catch (err) {
      return { ...result, problem: `${result.problem} The copy ${name} could not be deleted: ${err instanceof Error ? err.message : String(err)}` };
    }
  }

  /** Carries the Moot memory through the report relay, which reads and changes it through a crew of the Moot; none without a relay. */
  private memoryCarry(): MemoryCarry | undefined {
    const relay = this.deps.memoryRelay;
    if (!relay) return undefined;
    const through = (moot: MootObject): { namespace: string; name: string } | undefined => {
      const space = moot.status?.namespace;
      const crew = space ? (this.deps.crewsIn?.(space) ?? [])[0] : undefined;
      return crew && { namespace: crew.namespace, name: crew.name };
    };
    const need = (moot: MootObject) => through(moot) ?? Promise.reject(new Error('the Moot has no crew to read its memory through'));
    return {
      read: async (old) => {
        const crew = through(old);
        if (!crew) return undefined;
        const read = await relay().read(crew.namespace, crew.name, 'moot');
        return { zip: read.zip, facts: read.parsed.facts.length };
      },
      import: async (fresh, memory) => {
        const crew = await need(fresh);
        await relay().change(crew.namespace, crew.name, 'moot', { kind: 'import', zip: memory.zip, dryRun: false });
      },
      count: async (fresh) => {
        const crew = await need(fresh);
        return (await relay().read(crew.namespace, crew.name, 'moot')).parsed.facts.length;
      },
      acceptUnreadable: async (name) => {
        const go = 'Rename Without Memory';
        const detail = `The memory of ${name} is read through a crew of the Moot, and it has none, so CrewForge cannot check whether it holds facts or carry them over. If it holds facts they are deleted with ${name}. Export them first if you may have any.`;
        return (await showWarningText(`Rename ${name} without carrying its memory over?`, { modal: true, detail }, go)) === go;
      },
    };
  }

  /** Creates a Moot and nothing else: a name that exists is refused by the cluster, never merged into; a failure throws. */
  private async createOnly(moot: Manifest, connection: Connection): Promise<void> {
    const tools = new KubeTools(this.deps.exec, connection.source, connection.context);
    const result = await tools.kubectl(['create', '--field-manager=crewforge', '-f', '-'], toDocuments([moot]));
    if (result.code !== 0) throw new Error(`kubectl create failed: ${failureText(result)}`);
    this.deps.refresh();
  }

  /** Shows "Deleting" with progress until the cluster no longer holds the Moot (the operator removes its crews and data first), then says it is gone. */
  private async untilGone(name: string, connection: Connection): Promise<void> {
    const gone = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `Deleting the Moot ${name}: the operator is removing its crews and its data` }, async () => {
      for (let i = 0; i < GONE_POLLS; i++) {
        if (!(await readMootByName(connection.client, name).catch(() => ({})))) return true;
        await new Promise((r) => setTimeout(r, this.deps.pollMs ?? LOOK_PAUSE_MS));
      }
      return false;
    });
    this.deps.refresh();
    said(gone ? `Deleted the Moot ${name}.` : `The Moot ${name} is still being deleted; the operator is removing its crews and its data.`);
  }

  /** Asks the person to confirm: the crews, the data and the namespace named, and the memory export offered first. */
  private confirmDelete(moot: MootObject, name: string): Thenable<string | undefined> {
    const listed = moot.status?.namespace ? (this.deps.crewsIn?.(moot.status.namespace) ?? []).map((c) => c.name) : [];
    const crews = listed.length ? listed : (moot.status?.crews ?? []).map((c) => c.name ?? '').filter(Boolean);
    return showWarningText(
      `Delete the Moot ${name} from ${this.deps.connection().context}?`,
      { modal: true, detail: deleteDetail(name, crews) },
      DELETE,
      ...(this.deps.openMemory && crews.length ? [EXPORT_FIRST] : []),
    );
  }

  /** A Moot picked from the ones the person may view; undefined when cancelled or there are none. */
  private async pickMoot(question = 'Delete which Moot?'): Promise<string | undefined> {
    const moots = await listMoots(this.deps.connection().client, []);
    if (moots.length === 0) {
      void vscode.window.showInformationMessage('No Moots found that you may view on this cluster.');
      return undefined;
    }
    const pick = await vscode.window.showQuickPick(moots.map((m) => ({ label: m.name, description: m.namespace })), { placeHolder: question });
    return pick?.label;
  }

  /** Opens the memory page of each crew of the Moot, so it can be exported, and leaves the Moot as it is. */
  private exportFirst(name: string, namespace?: string): false {
    const crews = namespace ? (this.deps.crewsIn?.(namespace) ?? []) : [];
    for (const crew of crews) this.deps.openMemory?.(crew);
    const each = crews.length === 1 ? 'the crew' : 'each crew';
    const said = crews.length ? `Opened the memory of ${each} of ${name}. Export what you want to keep, then run Delete Moot again.` : `The Moots view lists no crews of ${name} to open.`;
    void vscode.window.showInformationMessage(`${said} Nothing was deleted.`);
    return false;
  }

  private async applyMoot(moot: Manifest, connection: Connection = this.deps.connection()): Promise<void> {
    const name = moot.metadata.name;
    const tools = new KubeTools(this.deps.exec, connection.source, connection.context);
    const result = await tools.kubectl(['apply', '--server-side', '--field-manager=crewforge', '-f', '-'], toDocuments([moot]));
    if (result.code !== 0) throw new Error(applyFailure(result));
    this.deps.refresh();
    said(`Applied the Moot ${name}. The operator reconciles it now.`);
  }
}
