import { load, loadAll } from 'js-yaml';
import { beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { AddAgentPage, appendLine, writeNew, agentAddArgs, agentFile, agentManifests, agentOnlyManifest, agentPromptFile, agentPromptPath, agentProblem, orderFile, orderLine, ROLES, supportsAgentAdd, type AddAgentDeps, type AgentRequest } from '../src/create/addAgent';
import { shortName } from '../src/crew/displayName';
import { agentView, relatedView, serverView } from '../src/views/crewDetailsTree';
import type { Exec } from '../src/source/render';
import { resetFake } from './vscodeFake';

const request: AgentRequest = { crew: 'lab', name: 'events', what: 'Reads Warning events.\nAnd restarts.', role: 'tooler', category: 'Observer' };

describe('the short name of a per-crew object', () => {
  it('strips the crew prefix, keeps a name without it, keeps a name equal to the prefix alone, and prefers a display-name annotation', () => {
    expect(shortName('test', 'test-coordinator')).toBe('coordinator');
    expect(shortName('test', 'other-agent')).toBe('other-agent');
    expect(shortName('test', 'test-')).toBe('test-');
    expect(shortName('test', 'test')).toBe('test');
    expect(shortName('test', 'testing')).toBe('testing');
    expect(shortName('test', 'test-config', { 'kubemoot.ai/display-name': ' Settings ' })).toBe('Settings');
    expect(shortName('test', 'test-config', { 'kubemoot.ai/display-name': ' ' })).toBe('config');
    expect(shortName('', 'x-y')).toBe('x-y');
  });

  it('shortens the crew own related objects and servers, and keeps a shared one by the name others know', () => {
    const crew = { name: 'lab', namespace: 'm' } as never;
    const related = (name: string, sharedBy?: string) => ({ kind: 'Model', name, reason: 'x', sharedBy, object: { apiVersion: 'v1', kind: 'Model', metadata: { name } } }) as never;
    expect(relatedView(related('lab-qwen'), 'lab').label).toBe('qwen');
    expect(relatedView(related('lab-qwen', 'moot kubemoot'), 'lab').label).toBe('lab-qwen');
    expect(relatedView(related('lab-qwen')).label).toBe('lab-qwen');
    expect(serverView(crew, { name: 'lab-mcp', reason: 'x', object: { apiVersion: 'v1', kind: 'MCPServer', metadata: { name: 'lab-mcp' } } } as never).label).toBe('mcp');
    expect(serverView(crew, { name: 'lab-gone', reason: 'x' } as never).label).toBe('gone');
  });

  it('shows the short name in the tree and the full Kubernetes name in the tooltip', () => {
    const agent = { name: 'lab-events', capabilities: [], ready: true, promptRefs: [], object: { apiVersion: 'v1', kind: 'Agent', metadata: { name: 'lab-events' } } };
    const view = agentView({ name: 'lab', namespace: 'm' } as never, agent as never);
    expect(view.label).toBe('events');
    expect(view.tooltip).toContain('lab-events');
    expect(view.ref?.name).toBe('lab-events');
    const plain = agentView({ name: 'lab', namespace: 'm' } as never, { ...agent, name: 'solo' } as never);
    expect(plain.label).toBe('solo');
  });
});

describe('the agent the form writes', () => {
  it('writes an Agent and its AGENT.md PromptModule in the agent layer, with the crew prefix, the role, the category label and the display-name annotation', () => {
    const [agent, prompt] = loadAll(agentManifests(request)) as { metadata: { name: string; labels: Record<string, string>; annotations?: Record<string, string> }; spec: Record<string, unknown> }[];
    expect(agent.metadata.name).toBe('lab-events');
    expect(agent.metadata.labels).toEqual({ 'kubemoot.ai/crew': 'lab', 'kubemoot.ai/category': 'Observer' });
    expect(agent.metadata.annotations).toEqual({ 'kubemoot.ai/display-name': 'events' });
    expect(agent.spec).toMatchObject({ discussRole: 'tooler', description: 'Reads Warning events.', promptRefs: ['lab-events'] });
    expect(JSON.stringify(agent.spec)).not.toMatch(/discussion-protocol|response-style|-system/);
    expect(prompt.metadata).toMatchObject({ name: 'lab-events', labels: { 'kubemoot.ai/crew': 'lab', 'kubemoot.ai/layer': 'agent', 'kubemoot.ai/agent': 'lab-events' } });
    expect(prompt.spec).toMatchObject({ file: 'AGENT.md', order: 30 });
    expect(prompt.spec.content).toBe(agentPromptFile(request));
    expect(prompt.spec.content).toContain('\nuse: system\n---\n\nDEFINE DOMAIN events\nDESCRIPTION Reads Warning events.\n\nASSERT Reads Warning events.\nASSERT And restarts.\n');
    const bare = loadAll(agentManifests({ ...request, category: '' })) as { metadata: { labels: Record<string, string> } }[];
    expect(bare[0].metadata.labels).toEqual({ 'kubemoot.ai/crew': 'lab' });
    expect(load('a: ' + JSON.stringify('x: "y"'))).toEqual({ a: 'x: "y"' });
  });

  it('writes the prompt as a markdown file with frontmatter, and the chart files an agent needs beside the reference crews\' layout', () => {
    const file = load(agentPromptFile(request).split('---\n')[1]) as Record<string, string>;
    expect(file).toEqual({ name: 'lab-events', description: 'Reads Warning events.', use: 'system' });
    expect(agentPromptPath('/w/lab', request)).toBe('/w/lab/prompts/agents/lab-events/AGENT.md');
    expect(orderFile('/w/lab')).toBe('/w/lab/prompts/order.yaml');
    expect(orderLine(request)).toBe('lab-events: 30\n');
    const [agent] = loadAll(agentOnlyManifest(request, 'lab')) as { spec: Record<string, unknown> }[];
    expect(agent.spec.promptRefs).toEqual(['lab', 'lab-events']);
    expect((loadAll(agentOnlyManifest(request)) as { spec: Record<string, unknown> }[])[0].spec.promptRefs).toEqual(['lab-events']);
  });

  it('offers the discussion roles besides the coordinator, from the docs', () => {
    expect(ROLES.map((r) => r.value)).toEqual(['tooler', 'analyst', 'researcher']);
  });

  it('puts the file in the templates folder of a chart, and in the folder of a bundle', () => {
    expect(agentFile('/w/lab', 'helm', ' events ')).toBe('/w/lab/templates/agent-events.yaml');
    expect(agentFile('/w/lab', 'bundle', 'events')).toBe('/w/lab/agent-events.yaml');
  });

  it('names the first problem in plain words', () => {
    expect(agentProblem(request, [])).toBeUndefined();
    expect(agentProblem({ ...request, name: '' }, [])).toBe('Name: enter a name.');
    expect(agentProblem({ ...request, name: 'Bad' }, [])).toMatch(/^Name: use lowercase/);
    expect(agentProblem({ ...request, name: 'a'.repeat(60) }, [])).toMatch(/^Name: keep it to/);
    expect(agentProblem(request, ['lab-events'])).toMatch(/already has an agent named lab-events/);
    expect(agentProblem({ ...request, what: ' ' }, [])).toMatch(/^What it does/);
    expect(agentProblem({ ...request, what: 'a {{ b' }, [])).toMatch(/Helm/);
    expect(agentProblem({ ...request, category: 'a\nb' }, [])).toBe('Category: keep it to one line.');
  });
});

describe('the Add Agent page', () => {
  let ran: string[][];
  let written: Record<string, string>;
  let closed: number;
  let done: number;
  let agentAdd: boolean;
  let existing: string[];

  const make = (extra: Partial<AddAgentDeps> = {}) => {
    const exec: Exec = async (_c, args) => {
      ran.push(args);
      if (args[1] === 'add' && args.at(-1) === '--help') return agentAdd ? { code: 0, stdout: '--purpose', stderr: '' } : { code: 1, stdout: '', stderr: 'unknown' };
      return { code: 0, stdout: '', stderr: '' };
    };
    return new AddAgentPage({
      crew: 'lab',
      root: '/w/lab',
      kind: 'helm',
      exec,
      agents: () => existing,
      done: async () => void done++,
      close: async () => void closed++,
      write: async (f, t) => void (written[f] = t),
      ...extra,
    });
  };
  const type = (p: AddAgentPage, field: string, value: string) => p.field(JSON.stringify({ field, value }));

  beforeEach(() => {
    resetFake();
    ran = [];
    written = {};
    closed = 0;
    done = 0;
    agentAdd = false;
    existing = ['lab-coordinator'];
  });

  it('explains how Kubemoot sees agents, labels every field, and disables Create with its reason', async () => {
    const page = make();
    const html = await page.render();
    expect(html).toContain('The coordinator leads');
    expect(html).toContain('<label for="f-name">Name</label>');
    expect(html).toContain('<label for="f-what">What it does</label>');
    expect(html).toContain('How it takes part');
    expect(html).toContain('Category (optional)');
    expect(html).toContain('Tooler: calls tools and reports what they return');
    expect(html).toMatch(/data-action="create"[^>]*disabled/);
    expect(html).toContain('Name: enter a name.');
    expect(html).toContain('data-cancel');
    expect(page.title()).toBe('Add Agent to lab');
    expect(page.refreshMs()).toBeUndefined();
  });

  it('writes the file itself when kmoot cannot add agents, then shows the crew and closes', async () => {
    const page = make();
    page.field('bad');
    type(page, 'name', 'events');
    type(page, 'what', 'Reads events');
    type(page, 'role', 'analyst');
    type(page, 'category', 'Obs');
    type(page, 'unknown', 'x');
    type(page, 'role', 'nonsense');
    page.field(JSON.stringify({ field: 'name', value: 3 }));
    type(page, 'role', 'analyst');
    expect(await page.render()).not.toMatch(/data-action="create"[^>]*disabled/);
    await page.actions.create();
    expect(Object.keys(written)).toEqual(['/w/lab/templates/agent-events.yaml']);
    expect(written['/w/lab/templates/agent-events.yaml']).toContain('discussRole: analyst');
    expect(done).toBe(1);
    expect(closed).toBe(1);
  });

  it('writes AGENT.md, the Agent and an order.yaml line in a chart whose prompts are files, and no PromptModule of its own', async () => {
    const appended: Record<string, string> = {};
    const page = make({ hasPromptFiles: () => true, append: async (f, t) => void (appended[f] = t) });
    type(page, 'name', 'events');
    type(page, 'what', 'Reads events');
    await page.actions.create();
    expect(Object.keys(written).sort()).toEqual(['/w/lab/prompts/agents/lab-events/AGENT.md', '/w/lab/templates/agent-events.yaml']);
    expect(written['/w/lab/prompts/agents/lab-events/AGENT.md']).toContain('Reads events');
    expect(written['/w/lab/templates/agent-events.yaml']).not.toContain('kind: PromptModule');
    expect(appended).toEqual({ '/w/lab/prompts/order.yaml': 'lab-events: 30\n' });
    expect(done).toBe(1);
  });

  it('lists the crew module under the chart\'s name, which is not always the crew\'s', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-chart-'));
    try {
      fs.mkdirSync(path.join(dir, 'prompts', 'crew'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'prompts', 'crew', 'CREW.md'), '---\nname: help-desk\n---\n');
      fs.writeFileSync(path.join(dir, 'Chart.yaml'), 'apiVersion: v2\nname: help-desk\nversion: 0.0.0\n');
      const page = make({ root: dir, hasPromptFiles: () => true, append: async () => undefined });
      type(page, 'name', 'events');
      type(page, 'what', 'Reads events');
      await page.actions.create();
      const agent = written[path.join(dir, 'templates', 'agent-events.yaml')];
      expect(agent).toMatch(/promptRefs: \[help-desk, lab-events\]/);
      expect(agent).not.toContain('promptRefs: [lab,');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('appends to a file after its last line, whether or not it ends in a newline', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crewforge-order-'));
    const file = path.join(dir, 'order.yaml');
    fs.writeFileSync(file, 'a: 10');
    await appendLine(file, 'b: 30\n');
    expect(fs.readFileSync(file, 'utf8')).toBe('a: 10\nb: 30\n');
    await appendLine(file, 'c: 30\n');
    expect(fs.readFileSync(file, 'utf8')).toBe('a: 10\nb: 30\nc: 30\n');
  });

  it('uses kubectl kmoot agent add when kmoot has it', async () => {
    agentAdd = true;
    const page = make();
    type(page, 'name', 'events');
    type(page, 'what', 'Reads events');
    await page.actions.create();
    expect(ran.at(-1)).toEqual(agentAddArgs(page.state, '/w/lab'));
    expect(ran.at(-1)).toContain('--purpose');
    expect(written).toEqual({});
    expect(agentAddArgs({ ...request, category: '' }, '/w')).not.toContain('--category');
    expect(agentAddArgs({ ...request, category: '' }, '/w')).toContain('--no-input');
    expect(agentAddArgs({ ...request, category: '  ' }, '/w')).not.toContain('--category');
    expect(agentAddArgs(request, '/w')).toEqual(expect.arrayContaining(['--no-input', '--category', 'Observer']));
    expect(await supportsAgentAdd(async () => Promise.reject(new Error('x')))).toBe(false);
  });

  it('shows a failure and a refused form on the page, and Cancel closes', async () => {
    const page = make();
    await page.actions.create();
    expect(page.state.error).toBe('Name: enter a name.');
    type(page, 'name', 'events');
    type(page, 'what', 'x');
    agentAdd = true;
    const failing = make({ exec: async (_c, args) => (args.at(-1) === '--help' ? { code: 0, stdout: '--purpose', stderr: '' } : { code: 1, stdout: '', stderr: 'boom' }) });
    type(failing, 'name', 'events');
    type(failing, 'what', 'x');
    await failing.actions.create();
    expect(failing.state.error).toContain('boom');
    expect(await failing.render()).toContain('boom');
    const clash = make({ write: async () => Promise.reject(new Error('exists')) });
    type(clash, 'name', 'events');
    type(clash, 'what', 'x');
    agentAdd = false;
    await clash.actions.create();
    expect(clash.state.error).toBe('exists');
    await page.actions.cancel();
    expect(closed).toBe(1);
    expect(done).toBe(0);
  });
});

describe('writing the file', () => {
  it('makes the folder, writes the file, and refuses to overwrite one', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crewforge-agent-'));
    const file = path.join(dir, 'templates', 'agent-x.yaml');
    await writeNew(file, 'a');
    expect(fs.readFileSync(file, 'utf8')).toBe('a');
    await expect(writeNew(file, 'b')).rejects.toThrow(/EEXIST/);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
