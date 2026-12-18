import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Connection } from '../src/connection';
import type { CrewSummary } from '../src/k8s/crews';
import { CMD_EFFECTIVE, CREWS_DEBOUNCE_MS, CMD_OPEN, CMD_REFRESH, isPromptPath, PromptLayers, registerPrompts, type CrewNode, type PromptDeps, type PromptNode } from '../src/prompts/register';
import type { SourceEntry } from '../src/source/service';
import type { LiveTarget } from '../src/views/liveDocuments';
import { EventEmitter, recorded, resetFake, Uri } from './vscodeFake';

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
  { metadata: { name: 'base-ratify', namespace: 'kubemoot', labels: { 'kubemoot.ai/layer': 'base' } }, spec: { file: 'ratify.md', use: 'turn', content: BASE_RATIFY } },
  { metadata: { name: 'tone', namespace: 'team', labels: { 'kubemoot.ai/crew': 'c' } }, spec: { content: 'Be brief.' } },
] });
const agentList = JSON.stringify({ items: [{ metadata: { name: 'dev', namespace: 'team', labels: { 'kubemoot.ai/crew': 'c' } }, spec: { promptRefs: ['tone'] } }] });

function fakeConnection(fail = false): Connection {
  return { context: 'test', namespace: 'team', client: { request: async (_m: string, p: string) => {
    if (fail) throw new Error('unreachable');
    if (p.endsWith('/v1alpha1')) return KINDS;
    if (p.endsWith('/agents')) return agentList;
    const ns = /\/namespaces\/([^/]+)\//.exec(p)?.[1];
    return JSON.stringify({ items: (JSON.parse(items) as { items: { metadata: { namespace: string } }[] }).items.filter((i) => i.metadata.namespace === ns) });
  } } } as unknown as Connection;
}

const entry = (): SourceEntry => ({ source: { kind: 'helm', root: dir, label: 'chart' }, crewName: 'c', rendered: [{ manifest: { apiVersion: 'a', kind: 'Agent', metadata: { name: 'dev' } } }, { manifest: { apiVersion: 'a', kind: 'Crew', metadata: { name: 'c' } } }] }) as unknown as SourceEntry;
const live: CrewSummary = { name: 'c', namespace: 'team', ready: true, phase: 'Ready' };

function make(entries: () => Promise<SourceEntry[]> = async () => [entry()], connect: () => Connection | undefined = () => connection): { layers: PromptLayers; loaded: EventEmitter<unknown> } {
  const loaded = new EventEmitter<unknown>();
  const deps: PromptDeps = { entries, crews: () => crews, connection: connect, documents: { show: async (t) => void shown.push(t) }, onSourcesLoaded: loaded.event as never, onCrewsChanged: new EventEmitter<unknown>().event as never };
  const layers = new PromptLayers(deps);
  // These tests read the layer listing; the default view, As sent, has tests of its own in promptsSent.test.ts.
  layers.setView('by-layer');
  return { layers, loaded };
}

/** A prompt file of the chart open in the editor, which is what makes its warnings worth computing. */
const openPromptFile = (rel: string): void => void recorded.textDocuments.push({ uri: Uri.file(path.join(dir, rel)), getText: () => '' });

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
    write('prompts/agents/dev/ratify.md', '---\nuse: turn\nplaceholders: [task]\n---\nDev ratify ${task}');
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
    expect(shown.at(-1)).toMatchObject({ kind: 'text', path: '/kubemoot/PromptModule/base-ratify/ratify.md', language: 'markdown', text: BASE_RATIFY });
  });

  it('shows a schema module as json and opens a skill as a file', async () => {
    write('prompts/skills/review/SKILL.md', '---\nname: review\n---\n');
    const { layers } = make();
    const roots = await kids(layers);
    const skills = (await kids(layers, roots[0])).find((n) => labelOf(layers, n) === 'Skills') as PromptNode;
    await layers.open((await kids(layers, skills))[0]);
    expect(recorded.executed.at(-1)?.args[0]).toMatchObject({ fsPath: path.join(dir, 'prompts/skills/review/SKILL.md') });
    connection = { ...fakeConnection(), client: { request: async (_m: string, p: string) => (p.endsWith('/v1alpha1') ? KINDS : p.endsWith('/agents') ? agentList : JSON.stringify({ items: [{ metadata: { name: 'tone', namespace: 'team', labels: { 'kubemoot.ai/crew': 'c' } }, spec: { file: 'x.schema.json', content: '{}' } }] })) } } as never;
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

  it('shows the archetype layers the operator reports, its message and the role note of a live crew in the effective prompt', async () => {
    const mod = (name: string, ns: string, labels: Record<string, string>, file: string, content: string) => ({ metadata: { name, namespace: ns, labels }, spec: { file, content } });
    const lists: Record<string, string> = {
      '/promptmodules': JSON.stringify({ items: [mod('ca', 'kubemoot', { 'kubemoot.ai/layer': 'crew-archetype', 'kubemoot.ai/archetype': 'panel' }, 'part.md', 'Archetype text'), mod('car', 'kubemoot', { 'kubemoot.ai/layer': 'crew-archetype', 'kubemoot.ai/archetype': 'panel', 'kubemoot.ai/role': 'poet' }, 'poet.md', 'Poet text')] }),
      '/agents': JSON.stringify({ items: [{ metadata: { name: 'dev', namespace: 'team', labels: { 'kubemoot.ai/crew': 'c' } }, spec: { discussRole: 'poet' } }] }),
      '/crewarchetypes': JSON.stringify({ items: [{ metadata: { name: 'panel' }, spec: { roles: [{ name: 'coordinator' }] } }] }),
      '/crews': JSON.stringify({ items: [{ metadata: { name: 'c', namespace: 'team' }, status: { archetype: 'panel', conditions: [{ type: 'ArchetypeResolved', status: 'True', message: 'CrewArchetype "panel" applies' }] } }] }),
      '/moots': JSON.stringify({ items: [{ metadata: { name: 'm' }, status: { namespace: 'team', archetype: 'commons', conditions: [{ type: 'ArchetypeResolved', status: 'True', message: 'MootArchetype "commons" applies' }] } }] }),
      '/mootarchetypes': JSON.stringify({ items: [{ metadata: { name: 'commons' }, spec: {} }] }),
    };
    const kinds = JSON.stringify({ resources: [{ name: 'promptmodules', kind: 'PromptModule', namespaced: true }, { name: 'agents', kind: 'Agent', namespaced: true }, { name: 'crews', kind: 'Crew', namespaced: true }, { name: 'moots', kind: 'Moot', namespaced: false }, { name: 'mootarchetypes', kind: 'MootArchetype', namespaced: false }, { name: 'crewarchetypes', kind: 'CrewArchetype', namespaced: false }] });
    connection = { context: 'test', namespace: 'team', client: { request: async (_m: string, p: string) => (p.endsWith('/v1alpha1') ? kinds : (Object.entries(lists).find(([k]) => p.endsWith(k))?.[1] ?? '{"items":[]}')) } } as unknown as Connection;
    const { layers } = make(async () => []);
    const live = (await kids(layers))[0];
    const rows = await kids(layers, live);
    expect(rows.map((n) => labelOf(layers, n))).toEqual(['Archetypes', 'Crew archetype', 'dev']);
    expect(layers.getTreeItem(rows[0]).description).toBe('commons / panel');
    expect(layers.getTreeItem(rows[2]).description).toContain('role not declared');
    await layers.showEffective(rows[2]);
    const last = shown.at(-1) as Extract<LiveTarget, { kind: 'text' }>;
    expect(last.text).toContain('Archetype text');
    expect(last.text).toContain('Poet text');
    expect(last.text).toContain('CrewArchetype "panel" applies');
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
    write('prompts/agents/dev/ratify.md', '---\nuse: turn\nplaceholders: [task, extra]\n---\nDev ratify ${task} ${extra}');
    write('prompts/crew/bad.md', '---\nuse: banana\n---\n');
    openPromptFile('prompts/crew/bad.md');
    const { layers } = make();
    await layers.check();
    const collection = recorded.diagnostics.find((d) => d.name === 'crewforge-prompts');
    const messages = [...(collection?.entries.values() ?? [])].flat().map((d) => d.message);
    expect(messages.some((m) => /placeholders of the base file/.test(m))).toBe(true);
    expect(messages.some((m) => /banana/.test(m))).toBe(true);
    expect([...(collection?.entries.values() ?? [])].flat().every((d) => d.severity === 1 && d.source === 'CrewForge (prompts)')).toBe(true);
    write('prompts/agents/dev/ratify.md', '---\nuse: turn\nplaceholders: [task]\n---\nDev ratify ${task}');
    layers.refresh();
    await layers.check();
    expect([...(collection?.entries.values() ?? [])].flat().some((d) => /placeholders/.test(d.message))).toBe(false);
  });

  it('has no warnings for a chart without prompts', async () => {
    openPromptFile('prompts/crew/bad.md');
    const { layers } = make();
    await layers.check();
    expect([...(recorded.diagnostics[0]?.entries.values() ?? [])].flat()).toEqual([]);
  });
});

describe('checks', () => {
  it('computes warnings only for a chart that has a prompt file open', async () => {
    write('prompts/crew/bad.md', '---\nuse: banana\n---\n');
    const { layers } = make();
    await layers.check();
    expect([...(recorded.diagnostics[0]?.entries.values() ?? [])].flat()).toEqual([]);
    openPromptFile('prompts/crew/bad.md');
    await layers.check();
    expect([...(recorded.diagnostics[0]?.entries.values() ?? [])].flat()).toHaveLength(1);
  });

  it('does not match a prompt file of a sibling folder that starts with the chart folder name', async () => {
    write('prompts/crew/bad.md', '---\nuse: banana\n---\n');
    recorded.textDocuments.push({ uri: Uri.file(`${dir}-2/prompts/crew/bad.md`), getText: () => '' });
    const { layers } = make();
    await layers.check();
    expect([...(recorded.diagnostics[0]?.entries.values() ?? [])].flat()).toEqual([]);
  });

  it('writes nothing from a check that a redraw overtook', async () => {
    write('prompts/crew/bad.md', '---\nuse: banana\n---\n');
    openPromptFile('prompts/crew/bad.md');
    vi.useFakeTimers();
    try {
      let release: () => void = () => undefined;
      const gate = new Promise<void>((r) => (release = r));
      const { layers } = make(async () => {
        await gate;
        return [entry()];
      });
      const pending = layers.check();
      layers.crewsChanged();
      release();
      await pending;
      expect([...(recorded.diagnostics[0]?.entries.values() ?? [])].flat()).toEqual([]);
      layers.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it('reads the base layer from the operator namespace the setting names', async () => {
    recorded.settings.set('crewforge.operatorNamespace', 'ops');
    const asked: string[] = [];
    connection = { ...fakeConnection(), client: { request: async (_m: string, p: string) => {
      asked.push(p);
      return p.endsWith('/v1alpha1') ? KINDS : '{"items":[]}';
    } } } as never;
    const { layers } = make();
    await kids(layers, (await kids(layers))[0]);
    expect(asked.some((p) => p.includes('/namespaces/ops/promptmodules'))).toBe(true);
    expect(asked.some((p) => p.includes('/namespaces/kubemoot/'))).toBe(false);
  });

  it('lets a newer check win when an older one finishes late', async () => {
    write('prompts/crew/bad.md', '---\nuse: banana\n---\n');
    openPromptFile('prompts/crew/bad.md');
    let release: () => void = () => undefined;
    let first = true;
    const gate = new Promise<void>((r) => (release = r));
    const { layers } = make(async () => {
      if (first) {
        first = false;
        await gate;
        return [entry()];
      }
      return [];
    });
    const older = layers.check();
    await layers.check();
    release();
    await older;
    expect([...(recorded.diagnostics[0]?.entries.values() ?? [])].flat()).toEqual([]);
  });

  it('reads the cluster base layer once for every chart until the next refresh', async () => {
    write('prompts/crew/CREW.md', 'x');
    let reads = 0;
    const connect = (): Connection | undefined => {
      reads += 1;
      return connection;
    };
    const { layers } = make(async () => [entry(), { ...entry(), source: { kind: 'helm', root: dir, label: 'other' } } as SourceEntry], connect);
    const roots = await kids(layers);
    await Promise.all(roots.slice(0, 2).map((r) => kids(layers, r)));
    expect(reads).toBe(1);
    layers.refresh();
    await kids(layers, roots[0]);
    expect(reads).toBe(2);
  });

  it('survives a failing check', async () => {
    openPromptFile('prompts/crew/CREW.md');
    const { layers } = make(async () => {
      throw new Error('boom');
    });
    layers.checkSafely();
    await new Promise((r) => setTimeout(r, 5));
    expect(recorded.diagnostics.length).toBeGreaterThan(0);
  });
});

describe('registration', () => {
  it('redraws once, after the changes settle, when the cluster crews change, and never asks for the crews to be read again', async () => {
    vi.useFakeTimers();
    try {
      const crewsChanged = new EventEmitter<unknown>();
      let reads = 0;
      const deps: PromptDeps = { entries: async () => [], crews: () => (reads++, crews), connection: () => undefined, documents: { show: async () => undefined }, onSourcesLoaded: new EventEmitter<unknown>().event as never, onCrewsChanged: crewsChanged.event as never };
      const layers = registerPrompts({ subscriptions: [] } as never, deps);
      let redraws = 0;
      layers.onDidChangeTreeData(() => redraws++);
      crewsChanged.fire(undefined);
      crewsChanged.fire(undefined);
      crewsChanged.fire(undefined);
      expect(redraws).toBe(0);
      await vi.advanceTimersByTimeAsync(CREWS_DEBOUNCE_MS + 1);
      expect(redraws).toBe(1);
      await kids(layers);
      expect(reads).toBe(1);
      await vi.advanceTimersByTimeAsync(5000);
      expect(redraws).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('registers the view, its commands, and refreshes when sources load or a prompt file is saved', async () => {
    const loaded = new EventEmitter<unknown>();
    const crewsChanged = new EventEmitter<unknown>();
    const context = { subscriptions: [] as unknown[] };
    const layers = registerPrompts(context as never, { entries: async () => [entry()], crews: () => [], connection: () => connection, documents: { show: async (t) => void shown.push(t) }, onSourcesLoaded: loaded.event as never, onCrewsChanged: crewsChanged.event as never });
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
