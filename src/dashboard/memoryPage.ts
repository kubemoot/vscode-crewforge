import { ACTIONS, MEMORY_TOPIC, TERMS } from '../definitions';
import { MEMORY_ACTIONS, pageOrder } from '../actionModel';
import { actionBar, actionSpec, banner, formBar, heading, escape, moment, note, section, SELECT_CONTEXT_BUTTON, table, type ButtonSpec } from './html';
import { leftOutByReason, type MemoryFact, type ParsedExport, type SelectionReport } from '../memory/ompi';
import { factArg, filterChoices, filterFacts, unchangeable, type FactFilter } from '../memory/inspect';
import type { MemoryScope } from '../memory/relay';
import { shortName } from '../crew/displayName';
import { META_SEPARATOR } from '../webview/render';

/** What the memory page shows. */
export interface MemoryView {
  crew: string;
  title: string;
  namespace: string;
  /** The context the memory was read through. */
  context: string;
  /** Whose memory: the crew's own, or the Moot's, which every crew of the Moot shares. */
  scope?: MemoryScope;
  /** What the facts are filtered by; absent shows them all. */
  filter?: FactFilter;
  /** Why the facts cannot be changed (the cluster says the account lacks the right), or absent when they can. */
  readOnly?: string;
  parsed?: ParsedExport;
  report?: SelectionReport;
  /** Why the memory could not be read, in plain words. */
  error?: string;
  /** Set while Clear All waits for the name to be typed, on the page itself. */
  clearing?: { name: string; typed: string };
  /** Whether the failure suggests picking another context. */
  contextProblem?: boolean;
  /** Whether the failure is that the operator wants a bearer token and the kubeconfig has none: a ServiceAccount can be chosen. */
  needsToken?: boolean;
}

const NO_FILTER: FactFilter = { search: '', topic: '', agent: '' };

function when(iso: string, thread: string): string {
  if (!iso) return '<span class="muted">unknown</span>';
  const learned = thread ? ` title="Learned in the Moot ${escape(thread)}"` : '';
  return `<span${learned}>${escape(moment(iso))}</span>`;
}

/** The buttons of one fact: Copy always, Edit and Delete unless the account may not change memory or the fact cannot be named to the operator. */
function factButtons(f: MemoryFact, readOnly: string | undefined): string {
  const arg = escape(factArg(f));
  const why = readOnly ?? unchangeable(f);
  const change = (action: string, label: string, title: string) => {
    const tip = why ? `${label} is off: ${why}` : title;
    return `<button type="button" class="btn" data-action="${action}" data-arg="${arg}" title="${escape(tip)}"${why ? ' disabled' : ''}>${label}</button>`;
  };
  const copy = `<button type="button" class="btn" data-action="copyFact" data-arg="${arg}" title="${escape(ACTIONS.copyFact)}">Copy</button>`;
  return `<span class="row-actions">${copy}${change('editFact', 'Edit', ACTIONS.editFact)}${change('deleteFact', 'Delete', ACTIONS.deleteFact)}</span>`;
}

function factRow(f: MemoryFact, readOnly: string | undefined, crew: string): string[] {
  const by = f.learnedBy ? `<span title="${escape(f.learnedBy)}">${escape(shortName(crew, f.learnedBy))}</span>` : '<span class="muted">unknown</span>';
  return [escape(f.key), `<pre class="memory-value">${escape(f.value)}</pre>`, by, when(f.learnedAt, f.thread), factButtons(f, readOnly)];
}

function options(label: string, action: string, tip: string, all: string, values: string[], chosen: string, shown: (v: string) => string = (v) => v): string {
  const option = (value: string, text: string) => `<option value="${escape(value)}"${value === chosen ? ' selected' : ''}>${escape(text)}</option>`;
  return `<label class="filter">${escape(label)} <select data-action="${action}" aria-label="${escape(label)}" title="${escape(tip)}">${option('', all)}${values.map((v) => option(v, shown(v))).join('')}</select></label>`;
}

/** The search box and the topic and agent filters; the page keeps what was typed across its renders. */
function filters(parsed: ParsedExport, filter: FactFilter, crew: string): string {
  const { topics, agents } = filterChoices(parsed.facts);
  const search = `<label class="filter">Search <input type="text" id="f-search" title="Show only the facts with this text in their topic, key, text or agent" data-field="search" value="${escape(filter.search)}" autocomplete="off" spellcheck="false" placeholder="Text, topic, key or agent"></label>`;
  return `<div class="filters">${search}${options('Topic', 'topic', 'Show only the facts under one topic', 'All topics', topics, filter.topic)}${options('Added by', 'agent', 'Show only the facts one agent added', 'All agents', agents, filter.agent, (v) => shortName(crew, v))}</div>`;
}

function emptyMemory(scope: MemoryScope): string {
  const who = scope === 'moot' ? 'The crews of this Moot share this memory' : 'This crew keeps this memory between discussions';
  return note(`This memory holds no facts yet. ${who}: agents add to it as they work, and Import adds the facts of an export.`);
}

function topics(parsed: ParsedExport, view: MemoryView): string {
  const scope = view.scope ?? 'crew';
  if (parsed.facts.length === 0) return emptyMemory(scope);
  const groups = filterFacts(parsed.facts, view.filter ?? NO_FILTER);
  if (groups.length === 0) return note('No fact matches the search and filters.') + '<p><button type="button" class="btn" data-action="clearFilters" title="Show every fact again">Clear filters</button></p>';
  return groups
    .map((g) => section(`${g.topic || '(no topic)'} (${g.facts.length})`, table(['Key', 'Value', 'Added by', 'When', 'Actions'], g.facts.map((f) => factRow(f, view.readOnly, view.crew))), MEMORY_TOPIC))
    .join('');
}

/**
 * The entries the export left out, as reasons with counts. The report carries no fact text
 * and this page shows no key either: an entry whose key held a credential has only an opaque id.
 */
export function leftOutSection(parsed: ParsedExport, report: SelectionReport | undefined): string {
  const reasons = leftOutByReason(report);
  const total = report ? report.leftOut.length : parsed.manifest.skipped;
  if (total === 0) return note('Nothing was left out of the export.');
  const head = `${total} ${total === 1 ? 'entry' : 'entries'} left out of the export. Credentials are never exported as memory.`;
  if (reasons.length === 0) return note(head);
  return note(head) + table(['Reason', 'Entries'], reasons.map((r) => [escape(r.reason), String(r.count)]));
}

/** What the page offers when the operator wants a bearer token the kubeconfig does not have. */
const TOKEN_BUTTONS: ButtonSpec[] = [
  { action: 'chooseAccount', label: 'Choose a ServiceAccount...', title: ACTIONS.chooseAccount, primary: true },
  { action: 'openTokenSetting', label: 'Open Setting', title: ACTIONS.openTokenSetting, primary: true },
];

/** What Refresh says it does, for the memory it is on. */
function refreshTip(scope?: MemoryScope): string {
  return scope === 'moot' ? 'Read the Moot memory again' : ACTIONS.refreshMemory;
}

/** Why a memory action is greyed now, or undefined: the memory was not read, the account may not change it, or there is nothing to clear. */
function greyed(view: MemoryView, page: string): string | undefined {
  const facts = view.parsed?.facts.length ?? 0;
  const byPage: Record<string, string | undefined> = {
    exportZip: view.parsed ? undefined : 'Nothing was read to export',
    addFact: view.readOnly ?? (view.parsed ? undefined : 'Nothing was read yet'),
    importZip: view.readOnly,
    clearAll: view.readOnly ?? (facts === 0 ? 'There are no facts to clear' : undefined),
  };
  return byPage[page];
}

/** The buttons of the page: the memory's one action set, then what the failure of a read calls for. */
export function memoryButtons(view: MemoryView): ButtonSpec[] {
  const specs = pageOrder(MEMORY_ACTIONS.actions).map((a) => {
    const spec = actionSpec(a, greyed(view, a.page ?? ''));
    return a.page === 'refresh' ? { ...spec, title: refreshTip(view.scope) } : spec;
  });
  return [...specs, ...(view.contextProblem ? [{ ...SELECT_CONTEXT_BUTTON, primary: true }] : []), ...(view.needsToken ? TOKEN_BUTTONS : [])];
}

function pageActions(view: MemoryView): string {
  return actionBar(memoryButtons(view));
}

/** The confirmation Clear All asks for on the page: the name to type, and Clear (off until it matches) and Cancel. */
function clearPanel(view: MemoryView): string {
  const c = view.clearing;
  if (!c || !view.parsed) return '';
  const n = view.parsed.facts.length;
  const match = c.typed === c.name;
  const why = match ? undefined : `Type ${c.name} exactly.`;
  const prompt = `This deletes all ${n} ${n === 1 ? 'fact' : 'facts'} permanently. Importing an export does not bring them back. Type ${c.name} to confirm.`;
  const field = `<div class="field"><label for="f-clear">Type ${escape(c.name)} to clear all memory</label><input type="text" id="f-clear" data-field="clearName" value="${escape(c.typed)}" autocomplete="off" spellcheck="false" data-autofocus aria-describedby="f-clear-hint"><p class="muted" id="f-clear-hint">${escape(prompt)}</p></div>`;
  return `<div class="form clear-panel" role="group" aria-label="Confirm clearing the memory">${field}${formBar({ action: 'clearConfirm', label: 'Clear', title: ACTIONS.clearMemory, disabled: why }, 'Cancel', 'clearCancel')}</div>`;
}

/** The line under the heading: how many facts show, and when the export was made. */
function countLine(view: MemoryView, parsed: ParsedExport): string {
  const facts = parsed.facts.length;
  const shown = filterFacts(parsed.facts, view.filter ?? NO_FILTER).reduce((n, g) => n + g.facts.length, 0);
  const noun = facts === 1 ? 'fact' : 'facts';
  const count = shown === facts ? `${facts} ${noun}` : `${shown} of ${facts} ${noun}`;
  const detail = `${view.namespace}/${view.crew}, OMPI memory export (open memory interchange format), version ${parsed.manifest.protocolVersion || 'unknown'}, read through context ${view.context}`;
  const line = [escape(count), `exported ${escape(moment(parsed.manifest.exportedAt) ?? 'at an unknown time')}`].join(META_SEPARATOR);
  return `<p class="muted" title="${escape(detail)}" aria-live="polite">${line}</p>`;
}

/** The memory page of one crew or Moot: its facts to search, filter, copy, edit and delete, and what moves it in and out. Every value is escaped. */
export function renderMemoryPage(view: MemoryView): string {
  const head = heading('h1', `${escape(view.title)} memory`, TERMS.memory);
  const actions = pageActions(view);
  const { parsed } = view;
  if (view.error || !parsed) return head + actions + banner(view.error ?? 'The memory could not be read.');
  const why = view.readOnly ? `<p class="muted" id="why-readonly">${escape(view.readOnly)}</p>` : '';
  const list = parsed.facts.length ? filters(parsed, view.filter ?? NO_FILTER, view.crew) : '';
  return head + actions + clearPanel(view) + why + countLine(view, parsed) + list + topics(parsed, view) + section('Left out', leftOutSection(parsed, view.report));
}
