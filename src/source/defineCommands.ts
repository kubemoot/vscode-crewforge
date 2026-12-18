import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { splitList } from '../crew/values';
import { openAt, type SourceNode } from '../views/sourceTree';
import type { FormAnswers, FormField, FormSpec } from '../create/formPage';
import { ABILITY_TIPS } from '../definitions';
import { DEFINITIONS, fileName, type DefineContext, type KindDefinition, type Question } from './defineKinds';
import { refuseIfDirty } from './fsEdit';
import { policyOf, setSchedulingPolicyRef } from './policyRef';
import type { Located } from './locate';
import { crewOf, isKubemoot, parseManifests, type Manifest } from './manifests';
import { needsForm, needsFromForm, presetNeeds, type NeedsAnswer, type NeedsPreset } from './needsQuestions';
import { referrersOf, removalPlan } from './removeObject';
import { setPhaseNeeds } from './schedulingNeeds';
import type { SourceEntry, SourceService } from './service';
import { labelsHelperIn, type Answers, type SourceStyle } from './templates';
import { showErrorText, showWarningText } from '../views/notify';

export interface DefineDeps {
  service: Pick<SourceService, 'located'>;
  readText: (file: string) => Promise<string>;
  /** Loads Crew Sources again; resolves to the source nodes. */
  reload: () => Promise<SourceNode[]>;
  /** Selects the node that stands for a file in Crew Sources. */
  reveal: (file: string) => Promise<void>;
  /** Shows a form page and resolves with its answers, or undefined when it is cancelled or closed. */
  askForm?: AskForm;
  /** The names of the cluster's objects of a kind (ModelServer, MootArchetype, EmbeddingModel); rejects or is absent when the cluster cannot be read. */
  clusterNames?: (kind: string) => Promise<string[]>;
}

/** What shows a form: the page in the extension, a stand-in in a test. */
export type AskForm = (spec: FormSpec) => Promise<FormAnswers | undefined>;

/** The source a Crew Sources node belongs to. */
const entryOf = (node?: SourceNode): SourceEntry | undefined => (node && 'entry' in node ? node.entry : undefined);

/** How a source writes its objects: a chart's labels helper, or the namespace a bundle's Crew names in its file. */
export async function styleOf(entry: SourceEntry, crew: string, located: Located[], readText: (file: string) => Promise<string>): Promise<SourceStyle> {
  if (entry.source.kind === 'bundle') return { kind: 'bundle', crew, namespace: await writtenNamespace(located, readText) };
  const helpers = await readText(path.join(entry.source.root, 'templates', '_helpers.tpl')).catch(() => '');
  return { kind: 'helm', crew, labelsHelper: labelsHelperIn(helpers) };
}

/** The namespace a bundle's Crew names as written in its file; a render puts every object in the namespace it renders for. */
async function writtenNamespace(located: Located[], readText: (file: string) => Promise<string>): Promise<string | undefined> {
  const file = located.find((l) => l.manifest.kind === 'Crew' && isKubemoot(l.manifest))?.file;
  if (!file) return undefined;
  try {
    return crewOf(parseManifests(await readText(file)))?.metadata.namespace;
  } catch {
    return undefined;
  }
}

/** Where a new object's file goes: a chart's templates folder, or the bundle's folder. */
export function folderFor(entry: SourceEntry): string {
  return entry.source.kind === 'helm' ? path.join(entry.source.root, 'templates') : entry.source.root;
}

/** The source's objects as rendered, where each starts in its files. */
async function locatedOf(deps: DefineDeps, entry: SourceEntry): Promise<Located[]> {
  return (await deps.service.located(entry)).filter((l) => isKubemoot(l.manifest));
}

/**
 * Add <Kind>... and Remove from Source, on the groups and objects of Crew Sources. They
 * change only files of the source; the cluster changes when the crew is deployed, and the
 * operator cleans up what a removed object made.
 */
export class SourceDefinitions {
  constructor(private readonly deps: DefineDeps) {}

  /**
   * Asks the kind's questions, writes the new object's file, opens it, shows it in the
   * tree, and lints the source. `preset` answers the questions instead, as a script or a
   * test does; they are checked the same way typed answers are.
   */
  async add(kind: string, node?: SourceNode, preset?: Answers): Promise<string | undefined> {
    const entry = entryOf(node);
    const definition = DEFINITIONS[kind];
    if (!entry?.crewName || !definition) return undefined;
    const located = await locatedOf(this.deps, entry);
    const context: DefineContext = { crew: entry.crewName, objects: located.map((l) => l.manifest) };
    const refusal = definition.refuse?.(context);
    if (refusal) return this.refused(kind, refusal, node, preset);
    if (!preset) context.cluster = await this.clusterObjects(definition);
    const answers = await answersFor(definition, context, this.deps.askForm, preset, entry.displayName ?? entry.crewName);
    return answers && this.write(definition, { entry, crew: entry.crewName, located }, answers);
  }

  /** Writes the new object's file, opens it, and (for a scheduling policy) has the Crew name it. */
  private async write(definition: KindDefinition, at: { entry: SourceEntry; crew: string; located: Located[] }, answers: Answers): Promise<string | undefined> {
    const { entry, crew, located } = at;
    const file = path.join(folderFor(entry), fileName(definition.kind, String(answers.name)));
    const text = definition.yaml(await styleOf(entry, crew, located, this.deps.readText), answers);
    if (!(await writeNew(file, text, `${definition.kind} ${String(answers.name)}`))) return undefined;
    await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(file));
    if (definition.kind === 'CrewSchedulingPolicy') await this.nameInCrew(entry, located, String(answers.name));
    await this.afterChange(entry, file);
    return file;
  }

  /** A new scheduling policy is named by the crew, not the other way round: writes spec.schedulingPolicyRef into the Crew's file, or says it cannot. */
  private async nameInCrew(entry: SourceEntry, located: Located[], policy: string): Promise<void> {
    const crewFile = located.find((l) => l.manifest.kind === 'Crew' && l.manifest.metadata.name === entry.crewName)?.file;
    const edited = crewFile && !refuseIfDirty([crewFile], 'naming the scheduling policy') ? setSchedulingPolicyRef(await fs.readFile(crewFile, 'utf8'), policy) : undefined;
    if (crewFile && edited !== undefined) await fs.writeFile(crewFile, edited, 'utf8');
    else void showWarningText(`CrewForge: add schedulingPolicyRef: ${policy} to the spec of Crew ${entry.crewName}, so the crew uses the policy; CrewForge could not edit the Crew's file.`);
  }

  /** A kind the source cannot take: a second policy edits the one the crew has (Edit Scheduling Needs); anything else says why. */
  private refused(kind: string, refusal: string, node: SourceNode | undefined, preset?: Answers): Promise<string | undefined> {
    if (kind === 'CrewSchedulingPolicy' && !preset) return this.editNeeds(node, undefined, false);
    void showErrorText(`CrewForge: ${refusal}`);
    return Promise.resolve(undefined);
  }

  /** The names a kind's reference questions offer from the cluster; none when the cluster cannot be read. */
  private async clusterObjects(definition: KindDefinition): Promise<Record<string, string[]>> {
    const kinds = definition.questions.some((q) => q.type === 'text' && q.choices) ? ['ModelServer', 'MootArchetype', 'EmbeddingModel'] : [];
    const read = async (kind: string): Promise<[string, string[]]> => [kind, (await this.deps.clusterNames?.(kind).catch(() => undefined)) ?? []];
    return Object.fromEntries(await Promise.all(kinds.map(read)));
  }

  /**
   * Edit Scheduling Needs: states what the crew needs for one phase (required abilities,
   * a preferred size, preferFaster) in its CrewSchedulingPolicy, from which the cluster's
   * model catalog supplies the models. A crew without a policy is offered Add
   * CrewSchedulingPolicy first. `preset` answers instead of asking, as a script or a test does.
   */
  async editNeeds(node?: SourceNode, preset?: NeedsPreset, offerPolicy = true): Promise<string | undefined> {
    const entry = entryOf(node);
    if (!entry?.crewName) return undefined;
    const policy = await this.policyOf(entry, entry.crewName);
    if (!policy) return offerPolicy && !preset ? this.addPolicyFirst(node, entry.crewName) : needsError(`${entry.crewName} names no CrewSchedulingPolicy that this source declares (spec.schedulingPolicyRef).`);
    const file = editableFile(policy);
    if (!file) return undefined;
    const answer = await needsAnswer(policy.manifest, this.deps.askForm, preset, entry.displayName ?? entry.crewName);
    return answer && this.writeNeeds(entry, { ...policy, file }, answer);
  }

  /** The CrewSchedulingPolicy the source's Crew names, where the source declares it. */
  private async policyOf(entry: SourceEntry, crew: string): Promise<Located | undefined> {
    const located = await locatedOf(this.deps, entry);
    const named = policyOf(located.map((l) => l.manifest), crew);
    return named && located.find((l) => l.manifest === named);
  }

  /** Writes one phase's needs into the policy's file, opens it at the rule, and lints the source. */
  private async writeNeeds(entry: SourceEntry, policy: Located & { file: string }, answer: NeedsAnswer): Promise<string | undefined> {
    const edit = setPhaseNeeds(await fs.readFile(policy.file, 'utf8'), policy.line, answer.phase, answer.needs);
    if ('refuse' in edit) return needsError(`cannot edit ${path.basename(policy.file)} here: ${edit.refuse}.`);
    await fs.writeFile(policy.file, edit.text, 'utf8');
    const open = openAt(policy.file, edit.line);
    await vscode.commands.executeCommand(open.command, ...(open.arguments ?? []));
    await this.afterChange(entry, policy.file);
    return policy.file;
  }

  /** Offers to add the crew's CrewSchedulingPolicy, then edits its needs. */
  private async addPolicyFirst(node: SourceNode | undefined, crew: string): Promise<string | undefined> {
    const add = 'Add CrewSchedulingPolicy';
    const choice = await vscode.window.showInformationMessage(`${crew} names no CrewSchedulingPolicy that this source declares, to state its scheduling needs in. Add one first?`, add);
    if (choice !== add || !(await this.add('CrewSchedulingPolicy', node))) return undefined;
    return this.editNeeds(node, undefined, false);
  }

  /** Removes a declared object after a confirmation: its file to the trash, or its document out of a file that holds others. */
  async remove(node?: SourceNode): Promise<void> {
    const target = removable(node);
    if (!target || refuseIfDirty([target.file], `removing ${target.kind} ${target.name}`)) return;
    const { entry, file, kind, name } = target;
    const plan = removalPlan(await fs.readFile(file, 'utf8'), kind, name);
    if ('refuse' in plan) {
      void showErrorText(`CrewForge: cannot remove it here: ${plan.refuse}`);
      return;
    }
    const detail = removeDetail(file, plan.trash, referrersOf((await locatedOf(this.deps, entry)).map((l) => l.manifest), kind, name));
    if ((await showWarningText(`Remove ${kind} ${name} from the source?`, { modal: true, detail }, 'Remove')) !== 'Remove') return;
    if (plan.trash) await vscode.workspace.fs.delete(vscode.Uri.file(file), { useTrash: true });
    else await fs.writeFile(file, plan.text, 'utf8');
    await this.afterChange(entry);
  }

  /** Loads the sources again, selects what changed, and lints the source so a mistake shows at once. */
  private async afterChange(entry: SourceEntry, file?: string): Promise<void> {
    const nodes = await this.deps.reload();
    if (file) await this.deps.reveal(file);
    const source = nodes.find((n) => n.kind === 'source' && n.entry.source.root === entry.source.root);
    if (source) await vscode.commands.executeCommand('crewforge.lintCrew', source);
  }
}

/** A declared object that is in a file of the source, which Remove from Source can take out. */
function removable(node?: SourceNode): { entry: SourceEntry; file: string; kind: string; name: string } | undefined {
  if (node?.kind !== 'declared' || !node.item.object || !node.item.file) return undefined;
  return { entry: node.entry, file: node.item.file, ...node.item.object };
}

/** What the confirmation says: where the object goes, what still names it, and that the cluster changes only on a deploy. */
export function removeDetail(file: string, trash: boolean, referrers: string[]): string {
  const where = trash ? `${file} moves to the trash.` : `Its document is removed from ${file}; the file keeps the others.`;
  const still = referrers.length ? ` ${referrers.join(', ')} still name it; change them too.` : '';
  return `${where}${still} Nothing in the cluster changes until the crew is deployed again; the operator cleans up after it.`;
}

/** Says why the scheduling needs were not edited; undefined, for the command to return. */
function needsError(message: string): undefined {
  void showErrorText(`CrewForge: ${message}`);
  return undefined;
}

/** The needs to write: the preset checked (saying why one is refused), or asked for. */
async function needsAnswer(policy: Manifest, form: AskForm | undefined, preset?: NeedsPreset, crew?: string): Promise<NeedsAnswer | undefined> {
  if (!preset) return form ? needsFromForm(await form(needsForm(policy, crew))) : undefined;
  const answer = presetNeeds(preset);
  return 'problem' in answer ? needsError(answer.problem) : answer;
}

/** A kind's answers: the preset checked, or the questions asked after an advanced kind's warning is accepted. */
async function answersFor(definition: KindDefinition, context: DefineContext, form: AskForm | undefined, preset?: Answers, crew?: string): Promise<Answers | undefined> {
  if (preset) return checked(definition.questions, preset, context);
  if (!form) return undefined;
  if (definition.advanced && !(await confirmAdvanced(definition.advanced))) return undefined;
  return ask(definition.questions, context, form, crew ? `Add ${definition.kind} to ${crew}` : `Add ${definition.kind}`);
}

/** Whether the person goes on with an advanced action after reading its warning. */
async function confirmAdvanced(advanced: NonNullable<KindDefinition['advanced']>): Promise<boolean> {
  return (await showWarningText(advanced.title, { modal: true, detail: advanced.detail }, advanced.action)) === advanced.action;
}

/** Preset answers when every text answer passes its question's check; else undefined, after saying which failed. */
export function checked(questions: Question[], preset: Answers, context: DefineContext): Answers | undefined {
  for (const q of questions) {
    const problem = presetProblem(q, preset[q.key], context);
    if (problem) {
      void showErrorText(`CrewForge: ${q.title}: ${problem}`);
      return undefined;
    }
  }
  return preset;
}

/** Why a preset answer is not one the question would take: a text that fails its check, or a choice it does not offer. */
export function presetProblem(q: Question, answer: string | string[] | undefined, context: DefineContext): string | undefined {
  if (q.type === 'text') return typeof answer === 'string' ? q.check(answer, context) : 'Enter one line of text.';
  const offered: string[] = q.type === 'pick' ? q.items(context).map((i) => i.value) : q.items(context);
  const given = Array.isArray(answer) ? answer : [answer ?? ''];
  if (q.type === 'pick' && (Array.isArray(answer) || given.length !== 1)) return 'Choose one of the offered answers.';
  const bad = given.find((g) => !offered.includes(g));
  return bad === undefined ? undefined : `"${bad}" is not one of: ${offered.join(', ')}.`;
}

/** The policy's file when it can be edited now; else says why (not in a file, or unsaved changes) and returns undefined. */
function editableFile(policy: Located): string | undefined {
  if (!policy.file) return needsError(`CrewSchedulingPolicy ${policy.manifest.metadata.name} is not in a file of this source.`);
  return refuseIfDirty([policy.file], 'editing the scheduling needs') ? undefined : policy.file;
}

/** Writes a file that must not exist yet; says why on failure and returns false. */
async function writeNew(file: string, text: string, what: string): Promise<boolean> {
  try {
    await fs.writeFile(file, text, { encoding: 'utf8', flag: 'wx' });
    return true;
  } catch (err) {
    const why = (err as NodeJS.ErrnoException).code === 'EEXIST' ? `${file} already exists` : String(err);
    void showErrorText(`CrewForge: cannot add ${what}: ${why}.`);
    return false;
  }
}

/** A text question as its control: checkboxes for a list of offered tokens, a dropdown of what exists for a reference, else a line of text. */
function textField(q: Extract<Question, { type: 'text' }>, context: DefineContext): FormField {
  const hint = typeof q.prompt === 'string' ? q.prompt : q.prompt(context);
  const value = q.value?.(context) ?? '';
  if (q.ticks) return { key: q.key, type: 'many', label: q.title, hint, items: q.ticks.map((t) => ({ value: t, label: t, says: ABILITY_TIPS[t] })), values: splitList(value) };
  const choices = q.choices?.(context) ?? [];
  if (choices.length > 0) return { key: q.key, type: 'select', label: q.title, hint, value: value || choices[0], items: [...new Set([...(value ? [value] : []), ...choices])].map((c) => ({ value: c, label: c })) };
  return referenceField(q, context, hint, value);
}

/** A text question with no choices: a note that none exist when the cluster was read and says where to add one, else a line of text. */
function referenceField(q: Extract<Question, { type: 'text' }>, context: DefineContext, hint: string, value: string): FormField {
  if (q.none && context.cluster) return { key: q.key, type: 'note', label: q.title, value: 'None yet', reason: q.none.says, answer: value, link: q.none.link };
  return { key: q.key, type: 'text', label: q.title, hint, value, check: (v) => q.check(v, context) };
}

/** A kind's questions as the form that asks them all at once. */
export function questionsForm(title: string, questions: Question[], context: DefineContext): FormSpec {
  const fields = questions.map((q): FormField => {
    if (q.type === 'text') return textField(q, context);
    if (q.type === 'pick') return { key: q.key, type: 'pick', label: q.title, items: q.items(context).map((i) => ({ value: i.value, label: i.label, says: i.description })) };
    return { key: q.key, type: 'many', label: q.title, items: q.items(context).map((label) => ({ value: label, label })) };
  });
  const ticked = questions.filter((q): q is Extract<Question, { type: 'text' }> => q.type === 'text' && q.ticks !== undefined);
  const validate = ticked.length ? (a: FormAnswers) => ticked.map((q) => q.check(joined(a[q.key]), context)).find(Boolean) : undefined;
  return { title, submit: 'Create', fields, validate };
}

/** Asks the questions on one form page; undefined when the person cancels or closes it. */
export async function ask(questions: Question[], context: DefineContext, form: AskForm, title = 'New object'): Promise<Answers | undefined> {
  const answers = await form(questionsForm(title, questions, context));
  if (!answers) return undefined;
  return Object.fromEntries(questions.map((q) => [q.key, q.type === 'text' ? joined(answers[q.key]).trim() : answers[q.key]]));
}

/** A text answer as one line: a ticked list joined with commas. */
function joined(answer: string | string[] | undefined): string {
  return Array.isArray(answer) ? answer.join(', ') : (answer ?? '');
}
