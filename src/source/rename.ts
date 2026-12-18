import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { IGNORED_DIRS } from './ignored';
import { byCodeUnits, LINE_BREAK } from '../text';

/** Keys whose value names the crew or an object built on its name, beyond the reference keys. */
const NAME_KEYS = new Set(['name', 'crew', 'kubemoot.ai/crew', 'serviceAccountName']);

/**
 * True for a key whose value names the crew or an object built on its name: `name`, `crew`,
 * `kubemoot.ai/crew`, `serviceAccountName` (an MCPServer runs as `<crew>-kubernetes-mcp`), and
 * any reference key (`crewRef`, `promptRefs`, `coordinatorRef`).
 */
function isNameKey(key: string): boolean {
  if (NAME_KEYS.has(key)) return true;
  const suffix = key.endsWith('Refs') ? 'Refs' : 'Ref';
  return key.endsWith(suffix) && /^[A-Za-z]*$/.test(key.slice(0, -suffix.length));
}

/** A `key: value` line, in parts: `lead`, an optional list `dash`, the key `name` with its `quote`, the `gap`, and the `value`. */
interface KeyLine {
  line: string;
  lead: string;
  dash: string;
  quote: string;
  name: string;
  gap: string;
  value: string;
}

const SPACE = /\s/;
const KEY_CHAR = /[\w./-]/;
const isSpace = (ch: string) => SPACE.test(ch);
const isKeyChar = (ch: string) => KEY_CHAR.test(ch);

/** The index of the first character at or after `from` that `keep` rejects. */
function skip(line: string, from: number, keep: (ch: string) => boolean): number {
  let at = from;
  while (at < line.length && keep(line.charAt(at))) at++;
  return at;
}

/** Where the key starts: past a list item's dash and the whitespace after it, when the line has one. */
function pastDash(line: string, at: number): number {
  return line.charAt(at) === '-' && isSpace(line.charAt(at + 1)) ? skip(line, at + 1, isSpace) : at;
}

/**
 * Reads a `key: value` line: indent, an optional `- `, a key of word characters, dots,
 * slashes, and hyphens (quoted or not), a colon, and the rest of the line as the value.
 * One pass over the line, so the time is linear in its length.
 */
function parseKeyLine(line: string): KeyLine | undefined {
  const leadEnd = skip(line, 0, isSpace);
  const dashEnd = pastDash(line, leadEnd);
  const quote = line.charAt(dashEnd) === '"' || line.charAt(dashEnd) === "'" ? line.charAt(dashEnd) : '';
  const nameStart = dashEnd + quote.length;
  const nameEnd = skip(line, nameStart, isKeyChar);
  if (nameEnd === nameStart || !line.startsWith(`${quote}:`, nameEnd)) return undefined;
  const gapStart = nameEnd + quote.length + 1;
  const gapEnd = skip(line, gapStart, isSpace);
  const value = line.slice(gapEnd);
  if (LINE_BREAK.test(value)) return undefined;
  const name = line.slice(nameStart, nameEnd);
  return { line, lead: line.slice(0, leadEnd), dash: line.slice(leadEnd, dashEnd), quote, name, gap: line.slice(gapStart, gapEnd), value };
}

/** Reads a list item line (`  - value`) into its indent and its value, in linear time. */
function parseListItem(line: string): { lead: string; value: string } | undefined {
  const leadEnd = skip(line, 0, isSpace);
  const valueStart = pastDash(line, leadEnd);
  if (valueStart === leadEnd) return undefined;
  const value = line.slice(valueStart);
  return LINE_BREAK.test(value) ? undefined : { lead: line.slice(0, leadEnd), value };
}

const BLOCK_SCALAR = /^[|>][-+0-9]*\s*(#.*)?$/;

/** The crew name in one value token: the name itself, or a name built on it (`<crew>-coordinator`). */
function renameToken(token: string, from: string, to: string): string {
  if (token === from) return to;
  return token.startsWith(`${from}-`) ? `${to}${token.slice(from.length)}` : token;
}

/**
 * The crew name in a value: a plain or quoted scalar, or each item of a `[a, b]` list;
 * a trailing comment is kept as it is.
 */
function renameValue(value: string, from: string, to: string): string {
  const flow = /^\[(.*)\](\s*(?:#.*)?)$/.exec(value);
  if (flow) return `[${flow[1].split(',').map((item) => renameValue(item, from, to)).join(',')}]${flow[2]}`;
  const m = /^(\s*)(["']?)([^"'#\s]+)\2(\s*(?:#.*)?)$/.exec(value);
  return m ? `${m[1]}${m[2]}${renameToken(m[3], from, to)}${m[2]}${m[4]}` : value;
}

/** Where the walk through a file stands: inside a block scalar's text, or in a list under a name key. */
interface Walk {
  /** The indent of the key that opened a block scalar (`content: |`); deeper lines are its text. */
  blockIndent?: number;
  /** The indent of a name key with no value (`promptRefs:`); its list items name objects. */
  listIndent?: number;
}

const indentOf = (line: string) => line.length - line.trimStart().length;

/** True for a line of a block scalar's text: blank, or deeper than the key that opened it. */
function inBlock(line: string, walk: Walk): boolean {
  return walk.blockIndent !== undefined && (line.trim() === '' || indentOf(line) > walk.blockIndent);
}

/** A `key: value` line: renamed when the key holds a name; it may open a block scalar or a list of names. */
function renameKeyLine(key: KeyLine, from: string, to: string): [string, Walk] {
  const { line, lead, dash, quote, name, gap, value } = key;
  const at = lead.length + dash.length;
  if (BLOCK_SCALAR.test(value)) return [line, { blockIndent: at }];
  if (!isNameKey(name)) return [line, {}];
  if (value === '') return [line, { listIndent: at }];
  return [`${lead}${dash}${quote}${name}${quote}:${gap}${renameValue(value, from, to)}`, {}];
}

/** One line of the file, renamed where it holds a crew name, with the walk's state after it. */
function renameLine(line: string, walk: Walk, from: string, to: string): [string, Walk] {
  if (inBlock(line, walk)) return [line, walk];
  const key = parseKeyLine(line);
  if (key) return renameKeyLine(key, from, to);
  const item = parseListItem(line);
  if (item && BLOCK_SCALAR.test(item.value)) return [line, { blockIndent: indentOf(line) }];
  if (item && walk.listIndent !== undefined && indentOf(line) >= walk.listIndent) return [`${item.lead}- ${renameValue(item.value, from, to)}`, walk];
  const keeps = line.trim() === '' || line.trimStart().startsWith('#');
  return [line, keeps ? walk : {}];
}

/**
 * Renames a crew in the text of one of its YAML files: the values of name and reference
 * keys (`name`, `crew`, `kubemoot.ai/crew`, `crewRef`, `promptRefs`, ...) that are the
 * old name or built on it (`demo-coordinator` becomes `lab-coordinator`), including list
 * items under such a key. Other keys (`namespace`, `image`), prose, and the text of block
 * scalars (prompt content, test scripts) are left as they are. One pass, so a new name
 * that starts with the old one is not renamed twice.
 */
export function renameCrewText(text: string, from: string, to: string): string {
  let walk: Walk = {};
  return text
    .split('\n')
    .map((raw) => {
      // A CRLF file keeps its line endings; the walk reads each line without its \r.
      const cr = raw.endsWith('\r') ? '\r' : '';
      const [out, next] = renameLine(cr ? raw.slice(0, -1) : raw, walk, from, to);
      walk = next;
      return out + cr;
    })
    .join('\n');
}

/** The YAML files of a crew source, at any depth, leaving out dependencies, git's files, and the chart's own subcharts. */
export async function crewYamlFiles(root: string, top = root): Promise<string[]> {
  const entries = await fs.readdir(root, { withFileTypes: true });
  const nested = await Promise.all(
    entries.map(async (e) => {
      const full = path.join(root, e.name);
      const skip = IGNORED_DIRS.includes(e.name) || full === path.join(top, 'charts');
      if (e.isDirectory()) return skip ? [] : crewYamlFiles(full, top);
      return /\.ya?ml$/.test(e.name) ? [full] : [];
    }),
  );
  return nested.flat().sort(byCodeUnits);
}

/**
 * Renames a crew throughout its source: every YAML file under `root`, and those in
 * `extra` folders (the fitness folder beside a source). Each file that changes is added
 * to `changed` as it is written, so a failure partway still says what was renamed.
 */
export async function renameCrewFiles(root: string, from: string, to: string, extra: string[] = [], changed: string[] = [], moved: string[] = []): Promise<string[]> {
  const moves = await folderMoves(root, from, to);
  await moveFolders(moves, moved);
  try {
    await renameFiles(root, from, to, extra, changed);
    await renamePromptText(root, from, to, changed);
  } catch (err) {
    await undoMoves(moves.filter((m) => moved.includes(m.label)), moved);
    throw err;
  }
  return changed;
}

async function renameFiles(root: string, from: string, to: string, extra: string[], changed: string[]): Promise<void> {
  const others = await Promise.all(extra.map((folder) => crewYamlFiles(folder).catch(() => [] as string[])));
  for (const file of [...(await crewYamlFiles(root)), ...others.flat()]) {
    const before = await fs.readFile(file, 'utf8');
    const after = renameCrewText(before, from, to);
    if (after === before) continue;
    await fs.writeFile(file, after, 'utf8');
    changed.push(file);
  }
}

const FRONTMATTER = /^---\r?\n[\s\S]*?\r?\n---(?=\r?\n|$)/;

/** The text of a prompt file with its frontmatter renamed as YAML; the body is prose or ADL and stays as written. */
export function renameFrontmatter(text: string, from: string, to: string): string {
  const head = FRONTMATTER.exec(text)?.[0];
  return head === undefined ? text : renameCrewText(head, from, to) + text.slice(head.length);
}

/** A name built on the crew's: the crew's own, or `<crew>-...`; the name it becomes, or undefined for another crew's. */
export function renamedName(name: string, from: string, to: string): string | undefined {
  if (name === from) return to;
  return name.startsWith(`${from}-`) ? `${to}${name.slice(from.length)}` : undefined;
}

/** prompts/order.yaml names each module as a key (plain or quoted); comments and indented lines are left alone. */
export function renameOrderText(text: string, from: string, to: string): string {
  return text
    .split('\n')
    .map((line) => {
      const colon = line.indexOf(':');
      if (colon <= 0 || line.startsWith('#') || line.startsWith(' ')) return line;
      const key = line.slice(0, colon);
      const quote = /^(['"]).*\1$/.test(key) ? key.charAt(0) : '';
      const renamed = renamedName(quote ? key.slice(1, -1) : key, from, to);
      return renamed === undefined ? line : quote + renamed + quote + line.slice(colon);
    })
    .join('\n');
}

const isMissing = (err: unknown) => (err as NodeJS.ErrnoException)?.code === 'ENOENT';

/** Rewrites a file with `rewrite` and records it when it changed. A file that does not exist is not an error when `optional`. */
async function rewriteFile(file: string, rewrite: (text: string) => string, changed: string[], optional = false): Promise<void> {
  let before: string;
  try {
    before = await fs.readFile(file, 'utf8');
  } catch (err) {
    if (optional && isMissing(err)) return;
    throw err;
  }
  const after = rewrite(before);
  if (after === before) return;
  await fs.writeFile(file, after, 'utf8');
  changed.push(file);
}

const markdownFile = (dir: string, name: string): string[] => (name.endsWith('.md') ? [path.join(dir, name)] : []);

/** The entries of a folder, none when it does not exist; any other failure is raised. */
async function entriesOf(dir: string) {
  return fs.readdir(dir, { withFileTypes: true }).catch((err: unknown) => {
    if (isMissing(err)) return [];
    throw err;
  });
}

/** The Markdown files of a crew's prompts folder, at any depth. */
async function promptMarkdown(dir: string): Promise<string[]> {
  const nested = await Promise.all((await entriesOf(dir)).map(async (e) => (e.isDirectory() ? promptMarkdown(path.join(dir, e.name)) : markdownFile(dir, e.name))));
  return nested.flat().sort(byCodeUnits);
}

/** One agent folder to move under prompts/agents: its old and new paths and names. */
interface FolderMove {
  from: string;
  to: string;
  label: string;
}

/** The agent folders of prompts/agents that carry the crew's name, and where they go. Refuses when a target exists. */
async function folderMoves(root: string, from: string, to: string): Promise<FolderMove[]> {
  const agents = path.join(root, 'prompts', 'agents');
  const moves: FolderMove[] = [];
  for (const e of await entriesOf(agents)) {
    const renamed = e.isDirectory() ? renamedName(e.name, from, to) : undefined;
    if (renamed) moves.push({ from: path.join(agents, e.name), to: path.join(agents, renamed), label: `${e.name} -> ${renamed}` });
  }
  for (const m of moves) {
    if (await fs.access(m.to).then(() => true, () => false)) throw new Error(`${path.relative(root, m.to)} already exists, so ${path.relative(root, m.from)} cannot move there`);
  }
  return moves;
}

/** Moves the folders, recording each; a failure puts the ones already moved back. */
async function moveFolders(moves: FolderMove[], moved: string[]): Promise<void> {
  const done: FolderMove[] = [];
  try {
    for (const m of moves) {
      await fs.rename(m.from, m.to);
      done.push(m);
      moved.push(m.label);
    }
  } catch (err) {
    await undoMoves(done, moved);
    throw err;
  }
}

/** Puts moved folders back, newest first, and drops them from the record. */
async function undoMoves(done: FolderMove[], moved: string[]): Promise<void> {
  for (const m of [...done].reverse()) {
    await fs.rename(m.to, m.from);
    moved.splice(moved.indexOf(m.label), 1);
  }
}

/** The names in each prompt file's frontmatter and the modules in prompts/order.yaml, for a chart that keeps its prompts as files. */
async function renamePromptText(root: string, from: string, to: string, changed: string[]): Promise<void> {
  const prompts = path.join(root, 'prompts');
  for (const file of await promptMarkdown(prompts)) await rewriteFile(file, (t) => renameFrontmatter(t, from, to), changed);
  await rewriteFile(path.join(prompts, 'order.yaml'), (t) => renameOrderText(t, from, to), changed, true);
}
