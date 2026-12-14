import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import type { CrewForgeApi } from '../../../src/extension';
import type { CrewNode } from '../../../src/views/crewTree';
import type { SourceNode } from '../../../src/views/sourceTree';
import { addFixtureSource, closeAll, crewforge, liveCrew, pageShows, sourceNode, until } from './helpers';

const workspace = process.env.CREWFORGE_IT_WORKSPACE ?? '';

/** The ids of every row of a tree, parents before children, and the ids that appear more than once. */
async function walk<T>(children: (node?: T) => Promise<T[]> | T[], idOf: (node: T) => string | undefined, node?: T, seen: string[] = []): Promise<string[]> {
  for (const child of await children(node)) {
    const id = idOf(child);
    if (id !== undefined) seen.push(id);
    await walk(children, idOf, child, seen);
  }
  return seen;
}

describe('the Moots and Crew Sources trees', () => {
  let api: CrewForgeApi;

  before(async () => {
    api = await crewforge();
    await addFixtureSource(api, workspace);
  });
  afterEach(closeAll);

  it('lists a model two servers serve once, Available only when a ready server has it, and no row of either tree shares an id', async () => {
    const crew = await liveCrew(api, 'somewhere', 'demo');
    const group = (await api.crews.getChildren(crew)).find((n) => n.kind === 'section' && n.section === 'models');
    assert.ok(group, 'the demo crew has a Models group');
    const rows = await api.crews.getChildren(group);
    const shown = (model: string) => rows.filter((n) => api.crews.getTreeItem(n).label === model).map((n) => String(api.crews.getTreeItem(n).description));
    assert.equal(shown('qwen3:14b').length, 1, 'a model two servers serve shows once');
    assert.match(shown('qwen3:14b')[0], /Available/);
    assert.match(shown('qwen3:32b')[0], /No ready server has it/, 'a model only an unready server holds is not Available');

    const moots = await walk((n?: CrewNode) => api.crews.getChildren(n), (n: CrewNode) => String(api.crews.getTreeItem(n).id));
    assert.equal(new Set(moots).size, moots.length, `ids repeated in Moots: ${moots.filter((id, i) => moots.indexOf(id) !== i).join(', ')}`);
    const sources = await walk((n?: SourceNode) => api.sources.getChildren(n), (n: SourceNode) => String(api.sources.getTreeItem(n).id));
    assert.equal(new Set(sources).size, sources.length, `ids repeated in Crew Sources: ${sources.filter((id, i) => sources.indexOf(id) !== i).join(', ')}`);
  });
});

describe('the Add Agent page', () => {
  let api: CrewForgeApi;
  let dir: string;
  const original = process.env.PATH;

  before(async () => {
    api = await crewforge();
    await addFixtureSource(api, workspace);
    // A kmoot that answers the help of `agent add` and writes down how it was called.
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crewforge-kmoot-'));
    const log = path.join(dir, 'calls.log');
    fs.writeFileSync(path.join(dir, 'kubectl-kmoot'), `#!/bin/sh\necho "$@" >> "${log}"\ncase "$*" in *--help*) echo "--purpose";; esac\nexit 0\n`, { mode: 0o755 });
    process.env.PATH = `${dir}${path.delimiter}${original ?? ''}`;
  });
  after(() => {
    process.env.PATH = original;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  afterEach(closeAll);

  it('asks kmoot not to prompt, and names no category when none was typed', async () => {
    const node = await sourceNode(api, 'demo/crew');
    await vscode.commands.executeCommand('crewforge.addAgent', node);
    const key = `add-agent:${node.entry.source.root}`;
    await pageShows(api, key, ['Name', 'What it does']);
    const field = (name: string, value: string) => api.press(key, 'field', JSON.stringify({ field: name, value }));
    await field('name', 'helper');
    await field('what', 'Answers questions about the demo.');
    await field('category', '');
    await api.press(key, 'create');
    const calls = await until('kmoot called to add the agent', () => {
      const text = fs.existsSync(path.join(dir, 'calls.log')) ? fs.readFileSync(path.join(dir, 'calls.log'), 'utf8') : '';
      return text.split('\n').find((l) => l.startsWith('agent add helper'));
    });
    assert.match(calls, /--no-input/);
    assert.doesNotMatch(calls, /--category/);
  });
});

/** Every file under `dir` whose name starts with `prefix`. */
function filesNamed(dir: string, prefix: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === 'node_modules' || e.name.startsWith('.') ? [] : filesNamed(full, prefix);
    return e.name.startsWith(prefix) ? [full] : [];
  });
}

describe('the Add Fitness Scenario form in a real VS Code', () => {
  let api: CrewForgeApi;

  before(async () => {
    api = await crewforge();
    await addFixtureSource(api, workspace);
  });
  afterEach(async () => {
    await closeAll();
    for (const f of filesNamed(workspace, 'walk-scenario')) fs.rmSync(f, { force: true });
  });

  it('asks for a name, the question and a good answer, with no ADL or prose pick, and writes the scenario from the answers', async () => {
    const node = await sourceNode(api, 'demo/crew');
    // The command finishes when the form does, so it is awaited after the form is answered.
    const command = Promise.resolve(vscode.commands.executeCommand('crewforge.addScenario', node));
    const shown = await pageShows(api, 'form:scenario', ['Add a fitness scenario to demo', 'The question', 'What a good answer says', 'Create']);
    assert.ok(!/ADL|prose/i.test(shown), shown);
    const field = (name: string, value: string) => api.press('form:scenario', 'field', JSON.stringify({ field: name, value }));
    await field('name', 'walk-scenario');
    await field('question', 'What is the capital of France?');
    await field('expected', 'Paris.');
    await api.press('form:scenario', 'submit');
    const written = await until('the scenario file', () => filesNamed(workspace, 'walk-scenario')[0], () => filesNamed(workspace, 'walk'));
    await command;
    const text = fs.readFileSync(written, 'utf8');
    assert.match(text, /What is the capital of France\?/);
    assert.match(text, /Paris\./);
  });
});
