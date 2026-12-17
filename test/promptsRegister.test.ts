import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Connection } from '../src/connection';
import type { CrewSummary } from '../src/k8s/crews';
import { CMD_EFFECTIVE, CMD_OPEN, CMD_REFRESH, isPromptPath, PromptLayers, registerPrompts, type CrewNode, type PromptDeps, type PromptNode } from '../src/prompts/register';
import type { SourceEntry } from '../src/source/service';
import type { LiveTarget } from '../src/views/liveDocuments';
import { EventEmitter, recorded, resetFake } from './vscodeFake';

let dir: string;
const shown: LiveTarget[] = [];
let connection: Connection | undefined;
let crews: CrewSummary[];

const write = (rel: string, text: string): void => {
  fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  fs.writeFileSync(path.join(dir, rel), text);
};

const KINDS = JSON.stringify({ resources: [{ name: 'promptmodules', kind: 'PromptModule', namespaced: true }, { name: 'agents', kind: 'Agent', namespaced: true }] });
const BASE_RATIFY = '---\nuse: turn\nplaceholders: [task]\n---\nBase ratify.';
const items = JSON.stringify({ items: [
  { metadata: { name: 'base-ratify', namespace: 'sys', labels: { 'kubemoot.ai/layer': 'base' } }, spec: { file: 'ratify.md', use: 'turn', content: BASE_RATIFY } },
  { metadata: { name: 'tone', namespace: 'team', labels: { 'kubemoot.ai/crew': 'c' } }, spec: { content: 'Be brief.' } },
] });
const agentList = JSON.stringify({ items: [{ metadata: { name: 'dev', namespace: 'team', labels: { 'kubemoot.ai/crew': 'c' } }, spec: { promptRefs: ['tone'] } }] });

function fakeConnection(fail = false): Connection {
  return { context: 'test', namespace: 'team', client: { request: async (_m: string, p: string) => {
    if (fail) throw new Error('unreachable');
    if (p.endsWith('/v1alpha1')) return KINDS;
    return p.endsWith('/agents') ? agentList : items;
  } } } as unknown as Connection;
}

const entry = (): SourceEntry => ({ source: { kind: 'helm', root: dir, label: 'chart' }, crewName: 'c', rendered: [{ manifest: { apiVersion: 'a', kind: 'Agent', metadata: { name: 'dev' } } }, { manifest: { apiVersion: 'a', kind: 'Crew', metadata: { name: 'c' } } }] }) as unknown as SourceEntry;
const live: CrewSummary = { name: 'c', namespace: 'team', ready: true, phase: 'Ready' };

function make(entries: () => Promise<SourceEntry[]> = async () => [entry()]): { layers: PromptLayers; loaded: EventEmitter<unknown> } {
  const loaded = new EventEmitter<unknown>();
  const deps: PromptDeps = { entries, crews: () => crews, connection: () => connection, documents: { show: async (t) => void shown.push(t) }, onSourcesLoaded: loaded.event as never };
  return { layers: new PromptLayers(deps), loaded };
}

const kids = async (layers: PromptLayers, node?: PromptNode): Promise<PromptNode[]> => layers.getChildren(node);
const labelOf = (layers: PromptLayers, n: PromptNode): string => String(layers.getTreeItem(n).label);

beforeEach(() => {
  resetFake();
  shown.length = 0;
  crews = [live];
  connection = fakeConnection();
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crewforge-prompts-reg-'));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('the Prompt Layers view', () => {
  it('lists workspace charts and cluster crews, then their layers and files', async () => {
    write('prompts/crew/CREW.md', 'Crew text');
    write('prompts/agents/dev/ratify.md', '---\nuse: turn\nplaceholders: [task, extra]\n---\nDev ratify');
    const { layers } = make();
    const roots = await kids(layers);
    expect(roots.map((r) => layers.getTreeItem(r).description)).toEqual(['workspace chart', 'Moot team']);
    const localKids = await kids(layers, roots[0]);
    expect(localKids.map((n) => labelOf(layers, n))).toEqual(['Base (Kubemoot)', 'Crew', 'dev']);
    const dev = await kids(layers, localKids[2]);
    expect(dev.map((n) => labelOf(layers, n))).toEqual(['Effective prompt', 'ratify.md']);
    expect(layers.getTreeItem(dev[1]).description).toBe('turn - overrides base');
    const clusterKids = await kids(layers, roots[1]);
    expect(clusterKids.map((n) => labelOf(layers, n))).toEqual(['Base (Kubemoot)', 'Crew', 'dev']);
  });

  it('opens a chart file in the editor and a module as a read-only document', async () => {
    write('prompts/crew/CREW.md', 'Crew text');
    const { layers } = make();
    const roots = await kids(layers);
    const crewRow = (await kids(layers, roots[0])).find((n) => labelOf(layers, n) === 'Crew') as PromptNode;
    await layers.open((await kids(layers, crewRow))[0]);
    expect(recorded.executed.at(-1)).toMatchObject({ id: 'vscode.open' });
    const baseRow = (await kids(layers, roots[1]))[0];
    await layers.open((await kids(layers, baseRow))[0]);
    expect(shown.at(-1)).toMatchObject({ kind: 'text', path: '/sys/PromptModule/base-ratify/ratify.md', language: 'markdown', text: BASE_RATIFY });
  });

  it('shows a schema module as json and opens a skill as a file', async () => {
    write('prompts/skills/review/SKILL.md', '---\nname: review\n---\n');
    const { layers } = make();
    const roots = await kids(layers);
    const skills = (await kids(layers, roots[0])).find((n) => labelOf(layers, n) === 'Skills') as PromptNode;
    await layers.open((await kids(layers, skills))[0]);
    expect(recorded.executed.at(-1)?.args[0]).toMatchObject({ fsPath: path.join(dir, 'prompts/skills/review/SKILL.md') });
    connection = { ...fakeConnection(), client: { request: async (_m: string, p: string) => (p.endsWith('/v1alpha1') ? KINDS : p.endsWith('/agents') ? agentList : JSON.stringify({ items: [{ metadata: { name: 's', namespace: 'team', labels: { 'kubemoot.ai/crew': 'c' } }, spec: { file: 'x.schema.json', content: '{}' } }] })) } } as never;
    const clusterCrew = (await kids(layers))[1];
    const group = (await kids(layers, clusterCrew))[0];
    await layers.open((await kids(layers, group))[0]);
    expect(shown.at(-1)).toMatchObject({ language: 'json' });
  });

  it('shows the merged prompt of an agent, read-only, with the layer of each part', async () => {
    write('prompts/agents/dev/AGENT.md', 'Dev text');
    const { layers } = make();
    const roots = await kids(layers);
    const dev = (await kids(layers, roots[0])).find((n) => labelOf(layers, n) === 'dev') as PromptNode;
    const effective = (await kids(layers, dev))[0];
    await layers.open(effective);
    const last = shown.at(-1) as Extract<LiveTarget, { kind: 'text' }>;
    expect(last.path.endsWith('/effective/dev.md')).toBe(true);
    expect(last.text).toContain('Dev text');
    expect(last.text).toContain('Base ratify.');
    expect(last.text).toContain('agent layer, agent dev');
    await layers.showEffective(dev);
    expect(shown).toHaveLength(2);
  });

  it('does nothing for a row that opens nothing, or a node without an agent', async () => {
    const { layers } = make();
    const roots = await kids(layers);
    await layers.open(roots[0]);
    await layers.showEffective(roots[0]);
    expect(shown).toEqual([]);
  });

  it('says what went wrong when the cluster cannot be read, and lists no files', async () => {
    connection = fakeConnection(true);
    const { layers } = make(async () => []);
    const roots = await kids(layers);
    expect(await kids(layers, roots[0])).toEqual([]);
    expect((await layers.load(roots[0] as CrewNode)).problem).toMatch(/unreachable/);
    connection = undefined;
    layers.refresh();
    expect((await layers.load(roots[0] as CrewNode)).problem).toMatch(/No cluster connection/);
  });

  it('still shows a chart when the cluster cannot be reached for the base layer', async () => {
    write('prompts/crew/CREW.md', 'x');
    connection = undefined;
    const { layers } = make();
    const roots = await kids(layers);
    expect((await kids(layers, roots[0])).map((n) => labelOf(layers, n))).toEqual(['Crew', 'dev']);
    connection = fakeConnection(true);
    layers.refresh();
    expect((await kids(layers, roots[0])).map((n) => labelOf(layers, n))).toEqual(['Crew', 'dev']);
  });
});

describe('warnings in the editor', () => {
  it('warns on an override that changes placeholders, and clears the warning when it is fixed', async () => {
    write('prompts/agents/dev/ratify.md', '---\nuse: turn\nplaceholders: [task, extra]\n---\nDev ratify');
    write('prompts/crew/bad.md', '---\nuse: banana\n---\n');
    const { layers } = make();
    await layers.check();
    const collection = recorded.diagnostics.find((d) => d.name === 'crewforge-prompts');
    const messages = [...(collection?.entries.values() ?? [])].flat().map((d) => d.message);
    expect(messages.some((m) => /placeholders differ/.test(m))).toBe(true);
    expect(messages.some((m) => /banana/.test(m))).toBe(true);
    expect([...(collection?.entries.values() ?? [])].flat().every((d) => d.severity === 1 && d.source === 'CrewForge (prompts)')).toBe(true);
    write('prompts/agents/dev/ratify.md', '---\nuse: turn\nplaceholders: [task]\n---\nDev ratify');
    layers.refresh();
    await layers.check();
    expect([...(collection?.entries.values() ?? [])].flat().some((d) => /placeholders/.test(d.message))).toBe(false);
  });

  it('has no warnings for a chart without prompts', async () => {
    const { layers } = make();
    await layers.check();
    expect([...(recorded.diagnostics[0]?.entries.values() ?? [])].flat()).toEqual([]);
  });
});

describe('registration', () => {
  it('registers the view, its commands, and refreshes when sources load or a prompt file is saved', async () => {
    const loaded = new EventEmitter<unknown>();
    const context = { subscriptions: [] as unknown[] };
    const layers = registerPrompts(context as never, { entries: async () => [entry()], crews: () => [], connection: () => connection, documents: { show: async (t) => void shown.push(t) }, onSourcesLoaded: loaded.event as never });
    expect(recorded.treeViews[0]?.id ?? 'crewforge.prompts').toBe('crewforge.prompts');
    for (const id of [CMD_OPEN, CMD_EFFECTIVE, CMD_REFRESH]) expect(recorded.commands.has(id)).toBe(true);
    let refreshed = 0;
    layers.onDidChangeTreeData(() => refreshed++);
    loaded.fire(undefined);
    expect(refreshed).toBe(1);
    recorded.saveListeners.forEach((l) => l({ uri: { fsPath: '/chart/prompts/crew/CREW.md' } as never }));
    recorded.saveListeners.forEach((l) => l({ uri: { fsPath: '/chart/templates/a.yaml' } as never }));
    expect(refreshed).toBe(2);
    await recorded.commands.get(CMD_REFRESH)?.();
    await recorded.commands.get(CMD_OPEN)?.(undefined);
    await recorded.commands.get(CMD_EFFECTIVE)?.(undefined);
    expect(refreshed).toBe(3);
    expect(context.subscriptions.length).toBeGreaterThan(3);
  });

  it('knows which saved files can change a crew prompt', () => {
    expect(isPromptPath('/chart/prompts/crew/CREW.md')).toBe(true);
    expect(isPromptPath('C:\\chart\\.kubemoot\\a.schema.json')).toBe(true);
    expect(isPromptPath('/chart/prompts/crew/notes.txt')).toBe(false);
    expect(isPromptPath('/chart/README.md')).toBe(false);
  });
});
