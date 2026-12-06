import type { SourceEntry } from '../source/service';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { crewTitle } from '../crew/displayName';
import type { CrewSummary } from '../k8s/crews';
import { isConnectionProblem } from '../k8s/request';
import { memoryConnection, type MemoryConnection } from '../memory/connect';
import { TOKEN_SECONDS } from '../discussion/gateway';
import { exportSummary, factName, factOf, mayChange, protocolProblem, unchangeable, type FactFilter } from '../memory/inspect';
import { parseExport, type MemoryFact, type ParsedExport } from '../memory/ompi';
import { FACT_NAME, MemoryError, parseImportReport, type ImportCounts, type MemoryChange, type MemoryRead, type MemoryScope } from '../memory/relay';
import type { FormAnswers, FormApply, FormSpec } from '../create/formPage';
import { confirmModal } from '../views/confirm';
import { redact } from '../redact';
import { showError } from '../views/notify';
import { findMintableAccounts, noAccountsMessage, TOKEN_SETTING } from '../memory/serviceAccounts';
import { errorDetail, errorText, SELECT_CONTEXT } from '../views/errors';
import { renderMemoryPage, type MemoryView } from './memoryPage';
import type { PageModel } from './pagePanel';
import { said } from '../views/said';

/** The file name of the saved export. */
/** The file name of the saved export: the crew's or the Moot's name, then memory-ompi.zip. */
export function exportFileName(name: string): string {
  return `${name}-memory-ompi.zip`;
}

/** The most the operator takes in one import. */
export const IMPORT_LIMIT_BYTES = 16 * 1024 * 1024;

/** What the memory page needs beyond the crew: the Moot's name, and the form that asks for a fact's new text. */
export interface MemoryPageDeps {
  /** The Moot's name, for the Moot's own memory and for the words of confirmations. */
  mootName?: string;
  askForm?: (spec: FormSpec) => Promise<FormAnswers | undefined>;
  /** The crew's source now, whose display name a rename changes; read each time the page names the crew. */
  entry?: () => SourceEntry | undefined;
}

/**
 * The memory page of one crew, or of its Moot: an inspector of the facts (search, filter by topic or agent, copy, edit,
 * delete), with Export, Import and Clear All. It reads on open and on Refresh and after a change; the operator is asked
 * nothing in between, and typing in the search only narrows what was read.
 */
export class MemoryDashboard implements PageModel {
  /** The connection of the last read, to look up ServiceAccounts through; unset until the page has read. */
  private connection?: MemoryConnection;
  private last?: MemoryRead;
  private view: MemoryView;
  /** Whether the next render reads again: at first, after Refresh, and after a change. */
  private stale = true;
  private readOnly?: string;
  private filter: FactFilter = { search: '', topic: '', agent: '' };
  /** What has been typed so far in Clear All's confirmation, while it is open. */
  private clearing?: string;

  constructor(
    private readonly crew: CrewSummary,
    private readonly connect: () => MemoryConnection = memoryConnection,
    private readonly scope: MemoryScope = 'crew',
    private readonly deps: MemoryPageDeps = {},
  ) {
    this.view = { ...this.base(), title: this.name(), context: '' };
  }

  /** The Moot's name for words and file names: the one given, else its namespace. */
  private mootLabel(): string {
    return this.deps.mootName ?? this.crew.namespace;
  }

  /** What the memory belongs to, as the person names it: the crew's display name, or the Moot's name. */
  private name(): string {
    return this.scope === 'moot' ? `${this.mootLabel()} Moot` : crewTitle({ entry: this.deps.entry?.(), crew: this.crew });
  }

  /** The owner of the memory in a sentence. */
  private owner(): string {
    return this.scope === 'moot' ? `the Moot ${this.mootLabel()}, which every crew in it shares` : `crew ${crewTitle({ crew: this.crew })}`;
  }

  private base(): MemoryView {
    return { crew: this.crew.name, title: this.view?.title ?? this.name(), namespace: this.crew.namespace, context: '', scope: this.scope };
  }

  title(): string {
    return `${this.name()} memory`;
  }

  /** True when the connection now is not the one the memory was read through: read-only was decided for the other cluster and is decided again. */
  private contextMoved(): boolean {
    try {
      return this.connection !== undefined && this.connect().context !== this.connection.context;
    } catch {
      return false;
    }
  }

  async render(): Promise<string> {
    if (this.contextMoved()) this.stale = true;
    if (this.stale) {
      this.stale = false;
      this.view = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `Reading the memory of ${this.name()}...` }, () => this.read());
    }
    return renderMemoryPage({ ...this.view, filter: this.filter, readOnly: this.readOnly, clearing: this.clearing === undefined ? undefined : { name: this.confirmName(), typed: this.clearing } });
  }

  /** The memory is read when the person asks (open, Refresh) or changes it, not on a timer. */
  refreshMs(): undefined {
    return undefined;
  }

  private async read(): Promise<MemoryView> {
    const base = this.base();
    try {
      const connection = this.connect();
      this.connection = connection;
      base.context = connection.context;
      this.last = await connection.relay.read(this.crew.namespace, this.crew.name, this.scope);
      this.readOnly = await this.readOnlyReason(connection);
      return { ...base, parsed: this.last.parsed, report: this.last.report };
    } catch (err) {
      this.last = undefined;
      const failed = this.viaCrew(err);
      const needsToken = failed instanceof MemoryError && failed.needsToken;
      return { ...base, error: redact(needsToken ? errorText(failed) : errorDetail(failed)), contextProblem: isConnectionProblem(err), needsToken };
    }
  }

  /** A refusal of the Moot's memory says which crew it was read through, since that crew's access decides. */
  private viaCrew(err: unknown): unknown {
    if (this.scope !== 'moot' || !(err instanceof MemoryError) || err.status !== 403) return err;
    return new MemoryError(`${err.message} The Moot's memory is read through crew ${this.crew.name}.`, err.status, err.detail, err.needsToken);
  }

  /** Why the account may not change this memory, said when the cluster answers that it may not; nothing when it may or does not answer. */
  private async readOnlyReason(connection: MemoryConnection): Promise<string | undefined> {
    if ((await mayChange(connection.client, this.crew.namespace, this.crew.name, this.scope, this.deps.mootName)) !== false) return undefined;
    const right = this.scope === 'moot' ? `update on the Moot ${this.deps.mootName}` : `update on the Crew ${this.crew.name} in ${this.crew.namespace}`;
    return `Your account cannot change this memory: it needs ${right}.`;
  }

  readonly actions: PageModel['actions'] = {
    refresh: async () => {
      this.stale = true;
    },
    field: async (arg) => this.typed(arg),
    clearFilters: async () => {
      this.filter = { search: '', topic: '', agent: '' };
    },
    topic: async (arg) => {
      this.filter = { ...this.filter, topic: arg ?? '' };
    },
    agent: async (arg) => {
      this.filter = { ...this.filter, agent: arg ?? '' };
    },
    exportZip: () => this.exportZip(),
    importZip: () => this.importZip(),
    clearAll: async () => this.clearAll(),
    clearConfirm: () => this.clearConfirm(),
    clearCancel: async () => {
      this.clearing = undefined;
    },
    addFact: () => this.addFact(),
    copyFact: (arg) => this.copyFact(arg),
    editFact: (arg) => this.editFact(arg),
    deleteFact: (arg) => this.deleteFact(arg),
    chooseAccount: () => this.chooseAccount(),
    openTokenSetting: async () => {
      await vscode.commands.executeCommand('workbench.action.openSettings', TOKEN_SETTING);
    },
    selectContext: async () => {
      await vscode.commands.executeCommand(SELECT_CONTEXT.command);
    },
  };

  private typed(arg?: string): void {
    try {
      const { field, value } = JSON.parse(arg ?? '') as { field?: unknown; value?: unknown };
      if (field === 'search' && typeof value === 'string') this.filter = { ...this.filter, search: value };
      if (field === 'clearName' && typeof value === 'string' && this.clearing !== undefined) this.clearing = value;
    } catch {
      // not a field report: nothing to narrow
    }
  }

  private fact(arg?: string): MemoryFact | undefined {
    return factOf(arg, this.last?.parsed.facts ?? []);
  }

  private async copyFact(arg?: string): Promise<void> {
    const fact = this.fact(arg);
    if (!fact) return;
    await vscode.env.clipboard.writeText(fact.value);
    said(`Copied the text of the fact ${factName(fact)}.`);
  }

  /** Asks for the fact's new text on a form, then for a confirmation naming whose memory it is, and writes it. */
  private async editFact(arg?: string): Promise<void> {
    const fact = this.fact(arg);
    const ask = this.deps.askForm;
    if (!fact || !ask || this.readOnly || unchangeable(fact)) return;
    // The confirmation is asked while the form is open: Cancel there leaves the form, and the text typed, as it was.
    const apply: FormApply = async (a) => {
      const text = withoutTrailingNewlines(String(a.text));
      if (!(await confirmModal(`Change the fact ${factName(fact)} of ${this.owner()}?`, 'Change', 'The old text is replaced; this cannot be undone.'))) return 'Nothing was changed. Press Save to change the fact, or close this tab.';
      const done = await this.change({ kind: 'put', mode: 'edit', topic: fact.topic, key: fact.key, text }, `Changed the fact ${factName(fact)} of ${this.owner()}.`);
      return done ? undefined : 'The change was not made; the message shown says why. Your text is still here.';
    };
    await ask({
      title: `Edit ${factName(fact)}`,
      intro: `The text of this fact in the memory of ${this.owner()}. Agents read and trust it, and a value that holds a credential is refused.`,
      submit: 'Save',
      fields: [{ key: 'text', type: 'area', label: 'Text', value: fact.value }],
      validate: (a) => editProblem(String(a.text), fact.value),
      apply,
    });
  }

  private async deleteFact(arg?: string): Promise<void> {
    const fact = this.fact(arg);
    if (!fact || this.readOnly || unchangeable(fact)) return;
    if (!(await confirmModal(`Delete the fact ${factName(fact)} from ${this.owner()}?`, 'Delete', 'This cannot be undone. Export the memory first to keep a copy.'))) return;
    await this.change({ kind: 'delete', topic: fact.topic, key: fact.key }, `Deleted the fact ${factName(fact)} from ${this.owner()}.`);
  }

  /** The name Clear All asks to be typed: the Moot's, or the crew's Kubernetes name. */
  private confirmName(): string {
    return this.scope === 'moot' ? this.mootLabel() : this.crew.name;
  }

  /** Opens Clear All's confirmation on the page; nothing is deleted until its Clear button is pressed with the name typed. */
  private clearAll(): void {
    if (this.readOnly || !this.last?.parsed.facts.length) return;
    this.clearing = '';
  }

  private async clearConfirm(): Promise<void> {
    if (this.clearing === undefined || this.clearing !== this.confirmName() || this.readOnly) return;
    this.clearing = undefined;
    await this.change({ kind: 'clear' }, `Cleared the memory of ${this.owner()}.`);
  }

  /** Asks for the topic, key and text of a new fact on a form and writes it; a topic and key already in use are refused there, in words. */
  private async addFact(): Promise<void> {
    const ask = this.deps.askForm;
    if (!ask || this.readOnly || !this.last) return;
    const have = new Set(this.last.parsed.facts.map((f) => `${f.topic}/${f.key}`));
    const answers = await ask({
      title: `Add a fact to ${this.name()}`,
      intro: `A fact agents read and trust in the memory of ${this.owner()}. A value that holds a credential is refused.`,
      submit: 'Add',
      fields: [
        { key: 'topic', type: 'text', label: 'Topic', hint: 'What it is about: letters, digits, dots, hyphens and underscores.', check: nameProblem },
        { key: 'key', type: 'text', label: 'Key', hint: 'The fact within its topic, in the same characters.', check: nameProblem },
        { key: 'text', type: 'area', label: 'Text', hint: 'At most 64 KiB.', check: (v) => (v.trim() === '' ? 'The text is empty.' : undefined) },
      ],
      validate: (a) => (have.has(`${String(a.topic)}/${String(a.key)}`) ? 'That topic and key already hold a fact. Use Edit on it to change the text.' : editProblem(String(a.text), '')),
    });
    if (!answers) return;
    const fact = { topic: String(answers.topic), key: String(answers.key) };
    await this.change({ kind: 'put', mode: 'add', ...fact, text: withoutTrailingNewlines(String(answers.text)) }, `Added the fact ${factName(fact)} to ${this.owner()}.`);
  }

  /** Sends one change, says what it did, and reads the memory again; a refusal is said in plain words and the memory is read again too. */
  private async change(change: MemoryChange, done: string): Promise<boolean> {
    try {
      const connection = this.connection ?? this.connect();
      await connection.relay.change(this.crew.namespace, this.crew.name, this.scope, change);
      said(done);
      return true;
    } catch (err) {
      void showError(this.viaCrew(err));
      return false;
    } finally {
      this.stale = true;
    }
  }

  /**
   * Picks a memory export zip, shows what it holds (facts, topics, protocol version) and asks, naming whose memory it goes
   * into, then sends it as `kmctl memory import` does and says what was added. Nothing is sent when the file is not an
   * OMPI export, names an unsupported protocol version, or the person declines.
   */
  private async importZip(): Promise<void> {
    if (this.readOnly) return;
    const picked = await vscode.window.showOpenDialog({ canSelectMany: false, canSelectFolders: false, openLabel: 'Choose Export', title: `Import memory into ${this.name()}`, filters: { 'Memory export': ['zip'] } });
    const file = picked?.[0]?.fsPath;
    if (!file) return;
    const loaded = readExport(file);
    if (typeof loaded === 'string') {
      void showError(new Error(loaded));
      return;
    }
    const detail = `${exportSummary(loaded.parsed)}. Memory export version ${loaded.parsed.manifest.protocolVersion}.\n\nA fact the memory holds under the same topic and key is merged or replaced; nothing else is deleted.`;
    if (await confirmModal(`Import ${path.basename(file)} into ${this.owner()}?`, 'Import', detail)) await this.sendImport(loaded.zip);
  }

  /** Sends the confirmed export and says what the operator did with it. */
  private async sendImport(zip: Buffer): Promise<void> {
    try {
      const connection = this.connection ?? this.connect();
      const answer = await connection.relay.change(this.crew.namespace, this.crew.name, this.scope, { kind: 'import', zip, dryRun: false });
      const counts = parseImportReport(answer);
      said(`Imported into ${this.owner()}: ${counts.accepted} ${counts.accepted === 1 ? 'fact' : 'facts'} added, ${counts.merged} merged, ${counts.replaced} replaced, ${counts.refused} refused.`);
      if (counts.refused > 0) void vscode.window.showWarningMessage(redact(`CrewForge: the operator refused ${counts.refused} ${counts.refused === 1 ? 'fact' : 'facts'}. ${refusalWords(counts)}`));
    } catch (err) {
      void showError(this.viaCrew(err));
    } finally {
      this.stale = true;
    }
  }

  /**
   * Offers the ServiceAccounts the caller may create a token for, and keeps the one picked
   * in the setting the chat uses too. The page reads again once the action ends.
   */
  private async chooseAccount(): Promise<void> {
    const connection = this.connection;
    if (!connection) {
      void vscode.window.showInformationMessage('The memory page has not read yet. Refresh it, then choose a ServiceAccount.');
      return;
    }
    const namespaces = [this.crew.namespace, connection.operatorNamespace];
    const search = await findMintableAccounts(connection.client, namespaces);
    const found = search.accounts;
    if (found.length === 0) {
      void vscode.window.showInformationMessage(noAccountsMessage(search, namespaces));
      return;
    }
    const picked = await vscode.window.showQuickPick(found, { placeHolder: `Read the memory as which ServiceAccount? CrewForge mints a ${TOKEN_SECONDS / 60}-minute token for it.` });
    if (!picked) return;
    await vscode.workspace.getConfiguration('crewforge').update('tokenServiceAccount', picked, vscode.ConfigurationTarget.Global);
  }

  /** The folder the export dialog starts in: the first folder of the workspace, when there is one. */
  private workspaceStart(): { defaultUri?: vscode.Uri } {
    const folder = vscode.workspace.workspaceFolders?.[0]?.uri;
    return folder ? { defaultUri: folder } : {};
  }

  /** Asks for a folder and saves the zip as read on the page there. */
  private async exportZip(): Promise<void> {
    if (!this.last) this.view = await this.read();
    const read = this.last;
    if (!read) return;
    const picked = await vscode.window.showOpenDialog({ canSelectFolders: true, canSelectFiles: false, canSelectMany: false, openLabel: 'Export Here', title: `Export the memory of ${this.name()}`, ...this.workspaceStart() });
    if (!picked?.[0]) return;
    const target = path.join(picked[0].fsPath, exportFileName(this.scope === 'moot' ? this.mootLabel() : this.crew.name));
    try {
      fs.writeFileSync(target, read.zip, { flag: 'wx' });
    } catch (err) {
      const exists = (err as { code?: string }).code === 'EEXIST';
      const why = exists ? `${target} already exists; pick another folder or move it.` : `could not save ${target}: ${errorText(err)}`;
      void showError(new Error(why));
      return;
    }
    said(`Saved the memory export of ${this.owner()} to ${target}.`);
  }
}

/** What is wrong with a topic or key, or undefined. */
function nameProblem(value: string): string | undefined {
  return FACT_NAME.test(value) ? undefined : 'Use letters, digits, dots, hyphens and underscores, starting with a letter or digit, up to 64 characters.';
}

/** What is wrong with the new text of a fact, or undefined. */
export function editProblem(text: string, old: string): string | undefined {
  if (text.trim() === '') return 'The text is empty.';
  if (text === old) return 'Change the text first.';
  return Buffer.byteLength(text) > 60 * 1024 ? 'The text is too long: the operator takes at most 64 KiB in one write.' : undefined;
}

/** A refused count's reasons, the first few in the operator's words. */
function refusalWords(counts: ImportCounts): string {
  const reasons = [...new Set(counts.refusals.map((r) => r.reason).filter(Boolean))].slice(0, 3);
  return reasons.length ? `Reasons: ${reasons.join('; ')}.` : '';
}

/** The export a file holds, or the plain words saying why it cannot be imported. */
export function readExport(file: string): { zip: Buffer; parsed: ParsedExport } | string {
  const name = path.basename(file);
  let zip: Buffer;
  try {
    if (fs.statSync(file).size > IMPORT_LIMIT_BYTES) return `${name} is larger than the ${IMPORT_LIMIT_BYTES >> 20} MiB the operator takes in one import.`;
    zip = fs.readFileSync(file);
  } catch (err) {
    return `${name} could not be read: ${errorText(err)}`;
  }
  let parsed: ParsedExport;
  try {
    parsed = parseExport(zip);
  } catch (err) {
    return `${name} is not a memory export: ${errorText(err)}`;
  }
  const problem = protocolProblem(parsed.manifest.protocolVersion);
  return problem ? `${name}: ${problem}` : { zip, parsed };
}

/** The text without the line ends the form's last line may carry, as `kmctl memory edit` trims them. */
function withoutTrailingNewlines(text: string): string {
  let end = text.length;
  while (end > 0 && (text[end - 1] === '\n' || text[end - 1] === '\r')) end--;
  return text.slice(0, end);
}
