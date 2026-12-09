import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { nameProblem } from '../k8s/paths';
import type { ScenarioRef } from '../source/declared';
import { parseManifests } from '../source/manifests';
import { fitnessFolders, type SourceEntry } from '../source/service';
import { scenarioLine } from '../source/locate';
import { refuseIfDirty, renameWithEdit } from '../source/fsEdit';
import { listScripts } from '../source/nodeDeps';
import { scriptFile } from '../source/scripts';
import { escapeRegExp } from '../text';
import type { FormAnswers, FormApply, FormSpec } from '../create/formPage';
import { showErrorText, showWarningText } from '../views/notify';

export type ScenarioForm = 'ADL' | 'prose';

/** What a person writes for a scenario: the question and what a good answer says. */
export interface ScenarioWords {
  question: string;
  expected: string;
  /** What the person said the scenario checks; none when they said nothing, and never a stand-in. */
  description?: string;
}

const PLACEHOLDER: ScenarioWords = { question: 'The question to ask the crew.', expected: 'What a correct answer says, as the judge should read it.' };

const oneLine = (text: string): string => text.trim().replaceAll(/\s+/g, ' ');

/** An ADL scenario in the shape of the kmctl starter suite's scripts. */
export function adlScript(words: ScenarioWords = PLACEHOLDER): string {
  return [
    ...(oneLine(words.description ?? '') ? [`DESCRIPTION ${oneLine(words.description ?? '')}`] : []),
    `DEFINE CONST QUESTION AS ${JSON.stringify(oneLine(words.question))}`,
    'DEFINE CONST MAX_DURATION AS 240 seconds',
    'ASSERT(POST to discussion endpoint returns 200 with conversationId)',
    'ASSERT(discussion completes with "done" event within MAX_DURATION)',
    'ASSERT(coordinator produces synthesis)',
    'ASSERT(synthesis is non-empty)',
    `ASSERT(DEFER synthesis REFLECTS ${JSON.stringify(oneLine(words.expected))})`,
    '',
  ].join('\n');
}

/** A prose scenario in the shape of the prose crews' `.md` scripts: title, question, assertions, and the reference answer. */
export function proseScript(name: string, words: ScenarioWords = PLACEHOLDER): string {
  return [
    oneLine(words.description ?? '') ? `# ${name}: ${oneLine(words.description ?? '')}` : `# ${name}`,
    '',
    words.question.trim(),
    '',
    '- POST to discussion endpoint returns 200 with conversationId',
    '- discussion completes with "done" event within 240 seconds',
    '- coordinator produces synthesis',
    '- synthesis is non-empty',
    '',
    '```reflects',
    words.expected.trim().replaceAll('```', "'''"),
    '```',
    '',
  ].join('\n');
}

/** A one-scenario CrewFitnessSuite file, in the shape of the kmctl starter suite. */
export function suiteFile(crew: string, name: string, form: ScenarioForm, words: ScenarioWords = PLACEHOLDER): string {
  const script = (form === 'ADL' ? adlScript(words) : proseScript(name, words)).trimEnd();
  return [
    'apiVersion: kubemoot.ai/v1alpha1',
    'kind: CrewFitnessSuite',
    'metadata:',
    `  name: ${crew}-${name}`,
    '  labels:',
    `    kubemoot.ai/crew: ${crew}`,
    'spec:',
    `  crewRef: "${crew}"`,
    ...(oneLine(words.description ?? '') ? [`  description: ${JSON.stringify(oneLine(words.description ?? ''))}`] : []),
    '  iterations: 1',
    '  scripts:',
    `    - testRef: ${name}`,
    '      testContent: |',
    ...script.split('\n').map((l) => (l ? `        ${l}` : '')),
    '',
  ].join('\n');
}

/**
 * Where a new scenario goes: the source's fitness folder that exists (inside a kmctl
 * chart, or beside a bundle), else a new `fitness` folder inside it.
 */
export async function scenarioFolder(entry: SourceEntry): Promise<string> {
  for (const folder of fitnessFolders(entry.source)) if (await isDir(folder)) return folder;
  return path.join(entry.source.root, 'fitness');
}

/** Loose `.adl` and `.md` scripts in the folder mean scripts are files; otherwise scenarios are YAML suites. */
export async function folderLayout(folder: string): Promise<'scripts' | 'yaml'> {
  return (await listScripts(folder)).length ? 'scripts' : 'yaml';
}

/** The new scenario's file and text, in the folder's layout. */
export function newScenario(folder: string, layout: 'scripts' | 'yaml', crew: string, name: string, form: ScenarioForm, words: ScenarioWords = PLACEHOLDER): { file: string; text: string } {
  if (layout === 'yaml') return { file: path.join(folder, `${name}.yaml`), text: suiteFile(crew, name, form, words) };
  return { file: path.join(folder, scriptFile(name, form)), text: form === 'ADL' ? adlScript(words) : proseScript(name, words) };
}

/** A copy of a suite's text without the script named `ref`: from its `- testRef:` line to the next script or the end of the list. */
export function withoutScript(text: string, ref: string, start = 0): string {
  const lines = text.split('\n');
  const at = scenarioLine(text, start, ref);
  const first = lines[at] ?? '';
  if (!/^\s*-\s*testRef:/.test(first)) return text;
  const indent = first.length - first.trimStart().length;
  let end = at + 1;
  while (end < lines.length && !endsScript(lines[end], indent)) end++;
  return [...lines.slice(0, at), ...lines.slice(end)].join('\n');
}

function endsScript(line: string, indent: number): boolean {
  if (line.trim() === '') return false;
  const own = line.length - line.trimStart().length;
  return own < indent || (own === indent && line.trimStart().startsWith('-')) || line.startsWith('---');
}

/** The text with the `testRef` of a scenario renamed, on its own line. */
export function withRenamedScript(text: string, from: string, to: string, start = 0): string {
  const lines = text.split('\n');
  const at = scenarioLine(text, start, from);
  if (!/testRef:/.test(lines[at] ?? '')) return text;
  lines[at] = lines[at].replace(new RegExp(String.raw`(testRef:\s*["']?)${escapeRegExp(from)}(["']?\s*)$`), `$1${to}$2`);
  return lines.join('\n');
}

/** The text with the object's `metadata.name` renamed when it is the scenario's name or ends with `-<name>`. */
export function withRenamedName(text: string, from: string, to: string): string {
  return text.replace(new RegExp(String.raw`^(\s+name:\s*["']?)((?:[\w.-]*-)?)${escapeRegExp(from)}(["']?\s*)$`, 'm'), `$1$2${to}$3`);
}

/** The form the crew's own scenarios are written in: prose when its folder holds Markdown scripts or a suite with a reflects block, else ADL. */
export async function formOfFolder(folder: string): Promise<ScenarioForm> {
  const scripts = await listScripts(folder);
  if (scripts.some((f) => f.endsWith('.md'))) return 'prose';
  if (scripts.some((f) => f.endsWith('.adl'))) return 'ADL';
  const yamls = (await fs.readdir(folder).catch((): string[] => [])).filter((f) => /\.ya?ml$/.test(f));
  for (const f of yamls) if ((await fs.readFile(path.join(folder, f), 'utf8').catch(() => '')).includes('```reflects')) return 'prose';
  return 'ADL';
}

/** The questions of the Add Fitness Scenario form, in plain words. */
export function scenarioForm(crew: string, check: (name: string) => string | undefined, apply: FormApply): FormSpec {
  return {
    title: `Add a fitness scenario to ${crew}`,
    intro: 'A scenario is one question to ask the crew and what a good answer says. A fitness run asks it and a judge compares the crew\'s answer with yours.',
    submit: 'Create',
    fields: [
      { key: 'name', type: 'text', label: 'Name', hint: 'Lowercase letters, digits and hyphens.', value: '', check },
      { key: 'description', type: 'text', label: 'What it checks (optional)', hint: 'One line shown beside the scenario when you pick it to run. Leave it empty to write none.', value: '' },
      { key: 'question', type: 'area', label: 'The question', hint: 'What you ask the crew, as you would ask it in the chat.', value: '', check: (v) => (v.trim() ? undefined : 'Write the question.') },
      { key: 'expected', type: 'area', label: 'What a good answer says', hint: 'The facts a correct answer must contain, in your words. The judge reads the crew\'s answer against this.', value: '', check: (v) => (v.trim() ? undefined : 'Write what a good answer says.') },
    ],
    apply,
  };
}

/** Add, rename, and delete fitness scenario files; local file changes only, deletion to the trash after a confirmation. */
export class ScenarioFiles {
  constructor(private readonly ask?: (spec: FormSpec) => Promise<FormAnswers | undefined>) {}

  /** Asks the name, the question and the good answer in a form and writes the scenario in the crew's own form in the source's fitness folder; the caller says what was made. */
  async add(entry: SourceEntry): Promise<string | undefined> {
    if (!entry.crewName || !this.ask) return undefined;
    const crew = entry.crewName;
    const folder = await scenarioFolder(entry);
    const layout = await folderLayout(folder);
    const form = await formOfFolder(folder);
    let written: string | undefined;
    const problem = async (name: string) => nameProblem('scenario', name) ?? ((await exists(newScenario(folder, layout, crew, name, form).file)) ? `${name} already exists in ${folder}.` : undefined);
    const apply: FormApply = async (a) => {
      const name = String(a.name).trim();
      const taken = await problem(name);
      if (taken) return taken;
      const { file, text } = newScenario(folder, layout, crew, name, form, { question: String(a.question), expected: String(a.expected), description: String(a.description ?? '') });
      await fs.mkdir(folder, { recursive: true });
      await fs.writeFile(file, text, { encoding: 'utf8', flag: 'wx' });
      written = file;
      return undefined;
    };
    await this.ask(scenarioForm(crew, (n) => nameProblem('scenario', n), apply));
    return written;
  }

  /** Renames a scenario: a script file is renamed; a suite script or CrewFitness gets a new testRef (and its file, when named after it). */
  async rename(scenario: ScenarioRef): Promise<void> {
    if (refuseIfDirty([scenario.file], 'renaming the scenario')) return;
    const target = (n: string) => (path.basename(scenario.file, path.extname(scenario.file)) === scenario.name ? path.join(path.dirname(scenario.file), `${n}${path.extname(scenario.file)}`) : scenario.file);
    const to = await askName(`Rename scenario ${scenario.name}`, scenario.name, (n) => (n === scenario.name ? scenario.file : target(n)), scenario.name);
    if (!to) return;
    const moved = target(to);
    const text = scenario.kind === 'script-file' ? undefined : withRenamedScript(await fs.readFile(scenario.file, 'utf8'), scenario.name, to);
    // Move first, so a failed move leaves the file as it was.
    if (moved !== scenario.file) await renameWithEdit(scenario.file, moved);
    if (text === undefined) return;
    // A CrewFitness, or a suite in a file of its own, is named after its scenario too.
    const renamed = scenario.kind === 'fitness' || moved !== scenario.file ? withRenamedName(text, scenario.name, to) : text;
    await fs.writeFile(moved, renamed, 'utf8');
  }

  /** Deletes a scenario after a confirmation: its file to the trash, or its script out of a suite that keeps others. */
  async delete(scenario: ScenarioRef): Promise<void> {
    if (refuseIfDirty([scenario.file], 'deleting the scenario')) return;
    const text = await fs.readFile(scenario.file, 'utf8');
    const plan = deletePlan(scenario, text);
    if ('refuse' in plan) {
      void showErrorText(`CrewForge: ${plan.refuse}`);
      return;
    }
    const detail = plan.trash ? `${scenario.file} moves to the trash.` : `Its script is removed from ${scenario.file}; the suite keeps its other scenarios.`;
    if ((await showWarningText(`Delete the fitness scenario ${scenario.name}?`, { modal: true, detail }, 'Delete')) !== 'Delete') return;
    if (plan.trash) await vscode.workspace.fs.delete(vscode.Uri.file(scenario.file), { useTrash: true });
    else await fs.writeFile(scenario.file, plan.text, 'utf8');
  }
}

/** How deleting a scenario changes its file: the whole file to the trash, a new text without its script, or a refusal. */
export function deletePlan(scenario: ScenarioRef, text: string): { trash: true } | { trash: false; text: string } | { refuse: string } {
  if (scenario.kind === 'script-file') return { trash: true };
  let objects: { kind: string; spec?: { scripts?: unknown[] } }[];
  try {
    objects = parseManifests(text) as never;
  } catch {
    return { refuse: `${scenario.file} does not parse as YAML; fix it first.` };
  }
  const scripts = scenario.kind === 'suite-script' ? (objects.find((o) => o.kind === 'CrewFitnessSuite')?.spec?.scripts?.length ?? 0) : 0;
  if (scripts > 1) return { trash: false, text: withoutScript(text, scenario.name) };
  if (objects.length === 1) return { trash: true };
  return { refuse: `${scenario.file} holds other objects too; remove ${scenario.name} from it by hand.` };
}

/** Asks for a scenario name; refuses the current name and one whose file already exists. */
async function askName(title: string, value: string, fileFor: (name: string) => string, current?: string): Promise<string | undefined> {
  const answer = await vscode.window.showInputBox({
    title,
    value,
    prompt: 'A scenario name: lowercase letters, digits, and hyphens.',
    validateInput: (v) => (v.trim() === current ? 'Enter a different name.' : nameProblem('scenario', v)),
  });
  const name = answer?.trim();
  if (!name) return undefined;
  const file = fileFor(name);
  if (file !== fileFor(current ?? '') && (await exists(file))) {
    void showErrorText(`CrewForge: ${file} already exists.`);
    return undefined;
  }
  return name;
}

async function isDir(p: string): Promise<boolean> {
  return (await fs.stat(p).catch(() => undefined))?.isDirectory() ?? false;
}

async function exists(p: string): Promise<boolean> {
  return (await fs.stat(p).catch(() => undefined)) !== undefined;
}
