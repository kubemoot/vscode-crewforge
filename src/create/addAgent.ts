import { existsSync, readFileSync } from 'node:fs';
import { load } from 'js-yaml';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { DISPLAY_NAME_ANNOTATION } from '../crew/displayName';
import { escape, heading } from '../dashboard/html';
import type { PageModel } from '../dashboard/pagePanel';
import type { Exec } from '../source/render';
import { AGENT_LABEL, LAYER_LABEL, SYSTEM_USE } from '../prompts/model';
import { textField } from './addCrewPage';

/** How an agent takes part in a discussion, by Kubemoot's `spec.discussRole`. */
export type AgentRole = 'tooler' | 'analyst' | 'researcher';

/**
 * The roles a person can choose besides the coordinator (the Create form makes that one), each with the one sentence
 * that says what it means, taken from Kubemoot's "Agent roles" page; the value is Kubemoot's discussRole.
 */
export const ROLES: { value: AgentRole; label: string; says: string }[] = [
  { value: 'tooler', label: 'Tooler: calls tools and reports what they return', says: 'It calls its domain tools, surfaces live data, and contributes a finding.' },
  { value: 'analyst', label: 'Analyst: reasons over what the others found', says: 'It reasons over the data the toolers gathered, weighing the evidence before the answer is written.' },
  { value: 'researcher', label: 'Researcher: adds background to the answer without gating it', says: 'It adds background, such as a web search, but the answer does not wait for it or need its agreement.' },
];

/** The paragraph at the top of the form. */
export const HOW_KUBEMOOT_SEES_AGENTS =
  'The coordinator leads: it receives the question, asks the other agents in, and writes the answer. The other agents answer when asked. Agents that use tools fetch the facts the answer is built on.';

export const CATEGORY_LABEL = 'kubemoot.ai/category';

/** What the form collects. */
export interface AgentRequest {
  crew: string;
  /** The short name; the agent's Kubernetes name is "<crew>-<name>". */
  name: string;
  what: string;
  role: AgentRole;
  category: string;
}

/** The Kubernetes name of the agent: the crew's name in front of the short name, as Agent names are unique in a Moot's namespace. */
export const agentFullName = (crew: string, name: string): string => `${crew}-${name}`;

const DNS_LABEL = /^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/;

/** Why the agent cannot be created, in plain words; undefined when it can. */
export function agentProblem(request: AgentRequest, taken: string[]): string | undefined {
  const name = request.name.trim();
  if (name === '') return 'Name: enter a name.';
  if (!DNS_LABEL.test(name)) return "Name: use lowercase letters, digits and '-', starting and ending with a letter or digit.";
  const full = agentFullName(request.crew, name);
  if (full.length > 63) return `Name: keep it to ${63 - request.crew.length - 1} characters, so ${full} fits Kubernetes' 63.`;
  if (taken.includes(full)) return `Name: the crew already has an agent named ${full}.`;
  if (request.what.trim() === '') return 'What it does: say what the agent does, in plain words.';
  if (request.what.includes('{{')) return "What it does: leave out '{{', which Helm reads as a template.";
  if (/[\p{Cc}\p{Zl}\p{Zp}]/u.test(request.category.replaceAll('\t', ''))) return 'Category: keep it to one line.';
  return undefined;
}

const quoted = (text: string): string => JSON.stringify(text);

/** The order an agent's prompt gets among the files of the agent layer, as the chart's prompts/order.yaml gives its specialists. */
export const AGENT_PROMPT_ORDER = 30;

/** The agent's prompt as the markdown file the operator reads: frontmatter naming it, then an ADL domain of what it does, each of the person's lines an ASSERT. */
export function agentPromptFile(request: AgentRequest): string {
  const full = agentFullName(request.crew, request.name.trim());
  const what = request.what.trim();
  const first = what.split(/\r?\n/)[0];
  const asserts = what
    .split(/\r?\n/)
    .filter((l) => l.trim() !== '')
    .map((l) => `ASSERT ${l.trim()}`);
  return ['---', `name: ${full}`, `description: ${quoted(first)}`, `use: ${SYSTEM_USE}`, '---', '', `DEFINE DOMAIN ${request.name.trim()}`, `DESCRIPTION ${first}`, '', ...asserts, ''].join('\n');
}

/** The Agent object of a new agent; it composes the one PromptModule of its AGENT.md, named for the agent, after the crew's own when the chart has one. */
function agentObject(request: AgentRequest, promptRefs: string[]): string[] {
  const full = agentFullName(request.crew, request.name.trim());
  const category = request.category.trim();
  const labels = [`    kubemoot.ai/crew: ${quoted(request.crew)}`, ...(category ? [`    ${CATEGORY_LABEL}: ${quoted(category)}`] : [])].join('\n');
  return [
    'apiVersion: kubemoot.ai/v1alpha1',
    'kind: Agent',
    'metadata:',
    `  name: ${full}`,
    '  labels:',
    labels,
    '  annotations:',
    `    ${DISPLAY_NAME_ANNOTATION}: ${quoted(request.name.trim())}`,
    'spec:',
    '  type: chat',
    `  description: ${quoted(request.what.trim().split(/\r?\n/)[0])}`,
    `  discussRole: ${request.role}`,
    `  promptRefs: [${promptRefs.join(', ')}]`,
    '  deployment:',
    '    replicas: 1',
    '    port: 8080',
    '',
  ];
}

/** The Agent alone, for a chart whose prompts folder renders the PromptModules from the files under it. */
export function agentOnlyManifest(request: AgentRequest, crewModule?: string): string {
  const full = agentFullName(request.crew, request.name.trim());
  return agentObject(request, [...(crewModule ? [crewModule] : []), full]).join('\n');
}

/**
 * The agent's manifests as YAML for a source with no prompts folder: the Agent, and the PromptModule that holds its AGENT.md, in
 * the agent layer (labels kubemoot.ai/layer and kubemoot.ai/agent, spec.file AGENT.md). The agent's own file is all it composes:
 * the operator brings the base and archetype layers.
 */
export function agentManifests(request: AgentRequest): string {
  const full = agentFullName(request.crew, request.name.trim());
  const prompt = agentPromptFile(request)
    .split('\n')
    .map((l) => (l === '' ? '' : `    ${l}`))
    .join('\n');
  return [
    ...agentObject(request, [full]),
    '---',
    'apiVersion: kubemoot.ai/v1alpha1',
    'kind: PromptModule',
    'metadata:',
    `  name: ${full}`,
    '  labels:',
    `    kubemoot.ai/crew: ${quoted(request.crew)}`,
    `    ${LAYER_LABEL}: agent`,
    `    ${AGENT_LABEL}: ${full}`,
    'spec:',
    '  file: AGENT.md',
    `  order: ${AGENT_PROMPT_ORDER}`,
    '  content: |',
    prompt,
    '',
  ].join('\n');
}

/** Where the agent's prompt goes in a chart whose prompts folder holds the files (as the reference crews do): prompts/agents/<agent>/AGENT.md. */
export const agentPromptPath = (root: string, request: AgentRequest): string => path.join(root, 'prompts', 'agents', agentFullName(request.crew, request.name.trim()), 'AGENT.md');

/** The chart's prompts/order.yaml, which gives each prompt module its order. */
export const orderFile = (root: string): string => path.join(root, 'prompts', 'order.yaml');

/** The line of prompts/order.yaml for a new agent. */
export const orderLine = (request: AgentRequest): string => `${agentFullName(request.crew, request.name.trim())}: ${AGENT_PROMPT_ORDER}\n`;

/** Where the agent's file goes in a source: a chart's templates folder, or the bundle's own folder. */
export const agentFile = (root: string, kind: 'helm' | 'bundle', name: string): string => path.join(root, kind === 'helm' ? 'templates' : '', `agent-${name.trim()}.yaml`);

/** Whether this kmoot adds agents itself (`kubectl kmoot agent add`), which it reports by answering that command's help with its flags. */
export async function supportsAgentAdd(exec: Exec): Promise<boolean> {
  const help = await exec('kubectl-kmoot', ['agent', 'add', '--help']).catch(() => undefined);
  return help?.code === 0 && help.stdout.includes('--purpose');
}

/** The kmoot command that adds the agent to a source folder; --no-input keeps kmoot from prompting for a flag left unset, which needs a terminal. */
export const agentAddArgs = (request: AgentRequest, root: string): string[] => [
  'agent', 'add', request.name.trim(), '--crew', root, '--role', request.role, '--purpose', request.what.trim(), '--no-input',
  ...(request.category.trim() ? ['--category', request.category.trim()] : []),
];

/** What the Add Agent page needs from the extension. */
export interface AddAgentDeps {
  crew: string;
  /** The name people read for the crew; the Kubernetes name when it has no display name. */
  crewTitle?: string;
  root: string;
  kind: 'helm' | 'bundle';
  exec: Exec;
  /** The Kubernetes names of the agents the source already declares. */
  agents: () => string[];
  /** Loads the sources again and shows the crew with its new agent. */
  done: () => Promise<void>;
  close: () => Thenable<unknown>;
  write?: (file: string, text: string) => Promise<void>;
  /** Adds a line to the end of a file; the chart's prompts/order.yaml takes the agent's. */
  append?: (file: string, text: string) => Promise<void>;
  /** Whether the source keeps its prompts as files under prompts/ (a prompts/order.yaml beside the chart); a plain YAML source does not. */
  hasPromptFiles?: (root: string) => boolean;
  /** The name of the chart at `root`, which the crew's own module (CREW.md) is named for; undefined when it has none. */
  chartName?: (root: string) => string | undefined;
}

/** The name in the chart's Chart.yaml, or undefined when the file or the name is missing. */
export function chartNameIn(root: string): string | undefined {
  try {
    const name = (load(readFileSync(path.join(root, 'Chart.yaml'), 'utf8')) as { name?: unknown } | undefined)?.name;
    return typeof name === 'string' && name !== '' ? name : undefined;
  } catch {
    return undefined;
  }
}

interface AgentForm extends AgentRequest {
  busy: boolean;
  error?: string;
}

/** Writes a new file, never over one that exists. */
export async function writeNew(file: string, text: string): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, text, { flag: 'wx' });
}

/** Adds a line to the end of a file, after a newline if the file does not end in one. */
export async function appendLine(file: string, text: string): Promise<void> {
  const have = await fs.readFile(file, 'utf8');
  await fs.appendFile(file, `${have === '' || have.endsWith('\n') ? '' : '\n'}${text}`);
}

/** The Add Agent form: a name, what the agent does, how it takes part, and an optional category of the person's own. */
export class AddAgentPage implements PageModel {
  readonly state: AgentForm;

  constructor(private readonly deps: AddAgentDeps) {
    this.state = { crew: deps.crew, name: '', what: '', role: 'tooler', category: '', busy: false };
  }

  title(): string {
    return `Add Agent to ${this.deps.crewTitle ?? this.deps.crew}`;
  }

  refreshMs(): undefined {
    return undefined;
  }

  get blocked(): string | undefined {
    return agentProblem(this.state, this.deps.agents());
  }

  async render(): Promise<string> {
    const s = this.state;
    const roles = ROLES.map(
      (r) => `<label class="choice"><input type="radio" name="role" id="role-${r.value}" value="${r.value}" data-field="role"${s.role === r.value ? ' checked' : ''}> ${escape(r.label)}<span class="hint muted">${escape(r.says)}</span></label>`,
    ).join('');
    const problem = s.name === '' ? undefined : agentProblem({ ...s, what: 'x' }, this.deps.agents());
    const what = `<div class="field"><label for="f-what">What it does</label><textarea id="f-what" data-field="what" rows="5" aria-describedby="f-what-hint">${escape(s.what)}</textarea><p class="muted" id="f-what-hint">In plain words; they become the agent's system prompt.</p></div>`;
    const blocked = this.blocked;
    const create = blocked && !s.busy
      ? `<span class="action"><button type="button" class="btn primary" data-action="create" aria-describedby="why-create" disabled>Create</button><span class="reason" id="why-create">${escape(blocked)}</span></span>`
      : '<button type="button" class="btn primary" data-action="create">Create</button>';
    const error = s.error ? `<p class="error" role="alert">${escape(s.error)}</p>` : '';
    const title = `Add Agent to ${this.deps.crewTitle ?? this.deps.crew}`;
    const nameHint = `Lowercase letters, digits and '-'. The agent's Kubernetes name is ${agentFullName(this.deps.crew, s.name.trim() || 'name')}.`;
    const nameField = textField('f-name', 'Name', 'name', s.name, escape(nameHint), problem?.startsWith('Name') ? problem : undefined, true);
    const categoryField = textField('f-category', 'Category (optional)', 'category', s.category, 'Your own word for this kind of agent. It is written as a label that only people read.');
    const how = `<fieldset><legend>How it takes part</legend>${roles}</fieldset>`;
    return `<div class="form">${heading('h1', escape(title), undefined)}<p>${escape(HOW_KUBEMOOT_SEES_AGENTS)}</p>${nameField}${what}${how}${categoryField}${error}<div class="actions">${create}<button type="button" class="btn" data-action="cancel" data-cancel>Cancel</button></div></div>`;
  }

  readonly actions: PageModel['actions'] = {
    field: async (arg) => this.field(arg),
    create: async () => this.create(),
    cancel: async () => {
      await this.deps.close();
    },
  };

  field(arg?: string): void {
    let parsed: { field?: unknown; value?: unknown };
    try {
      parsed = JSON.parse(arg ?? '') as { field?: unknown; value?: unknown };
    } catch {
      return;
    }
    const { field, value } = parsed;
    if (typeof value !== 'string') return;
    this.state.error = undefined;
    if (field === 'name') this.state.name = value;
    else if (field === 'what') this.state.what = value;
    else if (field === 'category') this.state.category = value;
    else if (field === 'role') this.state.role = ROLES.find((r) => r.value === value)?.value ?? 'tooler';
  }

  private async create(): Promise<void> {
    const s = this.state;
    if (s.busy) return;
    s.busy = true;
    s.error = undefined;
    try {
      const blocked = this.blocked;
      if (blocked) {
        s.error = blocked;
        return;
      }
      await this.add();
      await this.deps.done();
      await this.deps.close();
    } catch (err) {
      s.error = err instanceof Error ? err.message : String(err);
    } finally {
      s.busy = false;
    }
  }

  private async add(): Promise<void> {
    const s = this.state;
    if (await supportsAgentAdd(this.deps.exec)) {
      const result = await this.deps.exec('kubectl-kmoot', agentAddArgs(s, this.deps.root), { cwd: this.deps.root });
      if (result.code !== 0) throw new Error(`kmoot could not add the agent: ${result.stderr.trim() || result.stdout.trim()}`);
      return;
    }
    const write = this.deps.write ?? writeNew;
    const files = this.deps.hasPromptFiles ?? ((root: string) => existsSync(orderFile(root)));
    if (this.deps.kind === 'helm' && files(this.deps.root)) return this.addPromptFiles(write);
    await write(agentFile(this.deps.root, this.deps.kind, s.name), agentManifests(s));
  }

  /** An agent of a chart whose prompts are files: its AGENT.md, its Agent, and its line in order.yaml. */
  private async addPromptFiles(write: (file: string, text: string) => Promise<void>): Promise<void> {
    const s = this.state;
    const root = this.deps.root;
    const crewModule = existsSync(path.join(root, 'prompts', 'crew', 'CREW.md')) ? (this.deps.chartName ?? chartNameIn)(root) : undefined;
    await write(agentPromptPath(root, s), agentPromptFile(s));
    await write(agentFile(root, 'helm', s.name), agentOnlyManifest(s, crewModule));
    await (this.deps.append ?? appendLine)(orderFile(root), orderLine(s));
  }
}
