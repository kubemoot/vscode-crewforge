import { LAYER_TITLE, LEGACY_PREFIX, SYSTEM_USE, USES, type PromptFile } from './model';
import { effectiveFor, replacedBy, type Effective } from './merge';
import { systemOrder, type OperatorOrder, type OrderState } from './order';

/** Four characters to a token: the one estimate every number of the prompt views comes from. */
export const CHARS_PER_TOKEN = 4;

/** The tokens a text of this many characters is about; an estimate, never a count. */
export function estimateTokens(characters: number): number {
  return Math.ceil(Math.max(0, characters) / CHARS_PER_TOKEN);
}

/** Why every number is an estimate, for the tooltip of the top line. */
export const ESTIMATE_NOTE = 'Estimated at four characters per token. The exact count depends on the model Kubemoot picks for each call.';

/** The estimated tokens of a file: what the agent gets of it, the body without its frontmatter. */
export const fileTokens = (f: PromptFile): number => estimateTokens(f.body.length);

type Use = (typeof USES)[number];

/** A file in a group of the "As sent" view. */
export interface SentFile {
  file: PromptFile;
  /** The place in the system prompt, from 1, as the operator recorded it; only for a system file whose order is verified. */
  number: number | null;
  /** What kind of turn uses the file, from its name; only for a turn file. */
  turnKind: string | null;
  /** The file of a lower layer it replaces, when it replaces one. */
  replaces?: PromptFile;
  tokens: number;
}

/** When the files of a group are sent. */
export interface SentGroup {
  use: Use;
  title: string;
  /** Said plainly under the title; empty for the system prompt. */
  note: string;
  files: SentFile[];
  tokens: number;
  /** For the system group: whether the order is the operator's recorded and verified one, unknown, or unverified. */
  order?: OrderState;
  /** What to say about the order when it is not numbered. */
  orderNote?: string;
}

const TITLES: Record<Use, { title: string; note: string }> = {
  system: { title: 'Every call: the system prompt', note: '' },
  turn: { title: 'One per turn: the runtime uses the file for the kind of turn it builds', note: 'These files are not part of the system prompt.' },
  tool: { title: 'With a tool', note: 'These files are not part of the system prompt; they go with a call that uses a tool.' },
  schema: { title: 'With an answer (schema)', note: 'These files are not part of the system prompt; they go with a call that must answer in a shape.' },
};

/** The turn a file is for, from its name without its extension ("recheck.md" is "recheck"); null when the name gives none. */
export function turnKindOf(f: PromptFile): string | null {
  const dot = f.file.lastIndexOf('.');
  const stem = dot > 0 ? f.file.slice(0, dot) : f.file;
  return stem === '' || f.file.startsWith(LEGACY_PREFIX) ? null : stem;
}

/** A file's layer as a row says it: "Crew archetype, role coordinator". */
export const layerOfFile = (f: PromptFile): string => (f.role ? `${LAYER_TITLE[f.layer]}, role ${f.role}` : LAYER_TITLE[f.layer]);

function sentGroup(use: Use, effective: Effective, all: PromptFile[], recorded?: OperatorOrder): SentGroup {
  const order = use === SYSTEM_USE ? systemOrder(effective.system, recorded) : undefined;
  const files = order?.files ?? effective.lookups.filter((f) => f.use === use);
  const rows = files.map(
    (file): SentFile => ({ file, number: order?.numbers.get(file) ?? null, turnKind: use === 'turn' ? turnKindOf(file) : null, replaces: replacedBy(all, file), tokens: fileTokens(file) }),
  );
  return { use, ...TITLES[use], files: rows, tokens: estimateTokens(files.reduce((n, f) => n + f.body.length, 0)), ...(order ? { order: order.state, orderNote: order.note } : {}) };
}

/**
 * An agent's files grouped by when they are sent, in the order a call reads them; a group with no file is left out. The system
 * files are numbered with the place the operator recorded for each in layers.json, and only when the files joined in that
 * order equal system.txt; without a record they are listed unnumbered and the group says the order is unknown.
 */
export function asSent(effective: Effective, all: PromptFile[], recorded?: OperatorOrder): SentGroup[] {
  return USES.map((use) => sentGroup(use, effective, all, recorded)).filter((g) => g.files.length > 0);
}

/** The agent's files as sent, from the merged layers. */
export const asSentFor = (files: PromptFile[], agent: string, recorded?: OperatorOrder): SentGroup[] => asSent(effectiveFor(files, agent), files, recorded);

const tokensText = (n: number): string => n.toLocaleString('en-US');

/** The top line: what a call carries, as a range over the turn files; `detail` says what is counted and that it is an estimate. */
export function sentTotals(groups: readonly SentGroup[]): { headline: string; detail: string } {
  const system = groups.find((g) => g.use === SYSTEM_USE)?.tokens ?? 0;
  const turns = (groups.find((g) => g.use === 'turn')?.files ?? []).map((f) => f.tokens);
  const tail = 'Tool and schema files attach only to a call that uses them and are not counted.';
  if (turns.length === 0) return { headline: `A call carries about ${tokensText(system)} tokens of instructions`, detail: `The system prompt. ${tail} ${ESTIMATE_NOTE}` };
  const low = Math.min(...turns);
  const high = Math.max(...turns);
  const range = low === high ? tokensText(system + low) : `${tokensText(system + low)} to ${tokensText(system + high)}`;
  const turnRange = low === high ? tokensText(low) : `${tokensText(low)} to ${tokensText(high)}`;
  return { headline: `A call carries about ${range} tokens of instructions`, detail: `The system prompt (${tokensText(system)}) plus one turn file (${turnRange}). ${tail} ${ESTIMATE_NOTE}` };
}

/** Words for a size: "about 120 tokens". */
export const tokensLabel = (tokens: number): string => `about ${tokensText(tokens)} tokens`;

/** What the Use filter offers. */
export type UseFilter = Use | 'all';
export const USE_FILTERS: readonly UseFilter[] = ['all', ...USES];

/** The filters of the prompt views: only the replaced files, only the files whose name holds a text, only one use. */
export interface PromptFilter {
  replacedOnly: boolean;
  name: string;
  use: UseFilter;
}

export const NO_FILTER: PromptFilter = { replacedOnly: false, name: '', use: 'all' };

/** Whether a filter keeps a file: replaced when asked, named as asked (case ignored), of the use asked. */
export function keepsFile(f: PromptFile, all: PromptFile[], filter: PromptFilter): boolean {
  const needle = filter.name.trim().toLowerCase();
  const byUse = filter.use === 'all' || f.use === filter.use;
  return byUse && (!filter.replacedOnly || replacedBy(all, f) !== undefined) && (needle === '' || f.file.toLowerCase().includes(needle));
}

/** Whether any filter is on. */
export const isFiltered = (filter: PromptFilter): boolean => filter.replacedOnly || filter.name.trim() !== '' || filter.use !== 'all';

/** The filter in words, for the view's message: "replaced only, name "ratify", use turn". */
export function filterText(filter: PromptFilter): string {
  return [filter.replacedOnly && 'replaced only', filter.name.trim() !== '' && `name "${filter.name.trim()}"`, filter.use !== 'all' && `use ${filter.use}`].filter(Boolean).join(', ');
}

/** The groups with only the files the filter keeps (the numbers stay); a group with none is left out. */
export function filterSent(groups: readonly SentGroup[], all: PromptFile[], filter: PromptFilter): SentGroup[] {
  return groups.map((g) => ({ ...g, files: g.files.filter((s) => keepsFile(s.file, all, filter)) })).filter((g) => g.files.length > 0);
}

/** The ways to look at an agent's prompt: as a call sends it, by layer, or as the one assembled system prompt. */
export const PROMPT_VIEWS = ['as-sent', 'by-layer', 'assembled'] as const;
export type PromptViewMode = (typeof PROMPT_VIEWS)[number];
export const DEFAULT_PROMPT_VIEW: PromptViewMode = 'as-sent';
export const VIEW_LABEL: Record<PromptViewMode, string> = { 'as-sent': 'As sent', 'by-layer': 'By layer', assembled: 'Assembled system prompt' };
export const VIEW_HINT: Record<PromptViewMode, string> = {
  'as-sent': 'Files in the order and the grouping a call sends them: the numbered system files, then the files of a turn, a tool or an answer.',
  'by-layer': 'Files by the layer they come from, base first, with the files each layer replaces.',
  assembled: 'The one system prompt the operator assembles, as a read-only document per agent.',
};
