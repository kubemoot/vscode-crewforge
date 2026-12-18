import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Connection } from '../src/connection';
import { chooseFilter, chooseView } from '../src/prompts/controls';
import { effectiveFor } from '../src/prompts/merge';
import type { Layer, PromptFile } from '../src/prompts/model';
import type { OperatorOrder } from '../src/prompts/order';
import { previewOf } from '../src/prompts/preview';
import { PromptLayers, registerPrompts, type PromptDeps } from '../src/prompts/register';
import { resolveModule } from '../src/prompts/resolve';
import { asSent, asSentFor, CHARS_PER_TOKEN, DEFAULT_PROMPT_VIEW, estimateTokens, filterSent, filterText, isFiltered, keepsFile, layerOfFile, NO_FILTER, sentTotals, tokensLabel, turnKindOf, VIEW_LABEL } from '../src/prompts/sent';
import { crewItems, type PromptItem } from '../src/prompts/tree';
import type { SourceEntry } from '../src/source/service';
import { clusterPrompts } from '../src/prompts/sources';
import type { Manifest } from '../src/source/manifests';
import { SIX_LAYER_SYSTEM } from './promptsFixtures';
import { EventEmitter, recorded, resetFake } from './vscodeFake';

const mk = (file: string, layer: Layer, text = 'x', over: Partial<Parameters<typeof resolveModule>[0]> = {}): PromptFile =>
  resolveModule({ name: `${layer}-${file}`, file, layer, agent: layer === 'agent' ? 'dev' : undefined, scope: layer === 'agent' ? ['dev'] : undefined, content: text, source: { kind: 'file', path: `/chart/${layer}/${file}` }, ...over });
const SCOPE = 'source:/chart';
/** What an operator records for an agent: the place of each file in system.txt (from `names`, in that order) and system.txt itself. */
const recordOf = (files: PromptFile[], names: string[]): OperatorOrder => {
  const system = names.map((n) => files.find((f) => f.file === n) as PromptFile);
  return { positions: Object.fromEntries(names.map((n, i) => [n, i + 1])), system: system.map((f) => f.body).join('\n\n') };
};
const labels = (items: PromptItem[]): string[] => items.map((i) => i.label);

describe('the one token estimate', () => {
  it('is four characters to a token, rounded up, and never negative', () => {
    expect(CHARS_PER_TOKEN).toBe(4);
    expect([0, 1, 4, 5, 8, 9].map(estimateTokens)).toEqual([0, 1, 1, 2, 2, 3]);
    expect(estimateTokens(-10)).toBe(0);
    expect(tokensLabel(1234)).toBe('about 1,234 tokens');
  });
});

describe('the files as sent', () => {
  const files = [
    mk('SYSTEM.md', 'base', 'a'.repeat(40)),
    mk('ratify.md', 'base', '---\nuse: turn\n---\n' + 'r'.repeat(80)),
    mk('recheck.md', 'base', '---\nuse: turn\n---\n' + 'c'.repeat(200)),
    mk('search.md', 'base', '---\nuse: tool\n---\n' + 't'.repeat(30)),
    mk('answer.schema.json', 'base', '{"type":"object"}', { use: 'schema' }),
    mk('CREW.md', 'crew', 'b'.repeat(120)),
    mk('ratify.md', 'crew', '---\nuse: turn\n---\n' + 'R'.repeat(120)),
    mk('AGENT.md', 'agent', 'c'.repeat(16)),
  ];

  it('groups by when a file is sent: every call, one per turn, with a tool, with an answer; the last three say they are not the system prompt', () => {
    const groups = asSentFor(files, 'dev');
    expect(groups.map((g) => g.use)).toEqual(['system', 'turn', 'tool', 'schema']);
    expect(groups.map((g) => g.files.map((f) => f.file.file))).toEqual([['SYSTEM.md', 'CREW.md', 'AGENT.md'], ['ratify.md', 'recheck.md'], ['search.md'], ['answer.schema.json']]);
    expect(groups[0].note).toBe('');
    for (const g of groups.slice(1)) expect(g.note).toMatch(/not part of the system prompt/);
  });

  it('numbers the system files with the places the operator recorded, gives turn files their kind, and marks what a file replaces', () => {
    const [system, turn] = asSentFor(files, 'dev', recordOf(files, ['SYSTEM.md', 'CREW.md', 'AGENT.md']));
    expect(system.files.map((f) => f.number)).toEqual([1, 2, 3]);
    expect(system.order).toBe('numbered');
    expect(turn.files.map((f) => [f.number, f.turnKind])).toEqual([[null, 'ratify'], [null, 'recheck']]);
    expect(turn.files[0].replaces?.layer).toBe('base');
    expect(turn.files[1].replaces).toBeUndefined();
    expect(turnKindOf(mk('x', 'crew', 't', { file: '' }))).toBeNull();
  });

  it('counts the estimated tokens of each file and of each group from what the agent receives', () => {
    const [system, turn] = asSentFor(files, 'dev');
    expect(system.files.map((f) => f.tokens)).toEqual([10, 30, 4]);
    expect(system.tokens).toBe(44);
    expect(turn.files.map((f) => f.tokens)).toEqual([30, 50]);
  });

  it('says what a call carries as a range over the turn files, and that it is an estimate', () => {
    const { headline, detail } = sentTotals(asSentFor(files, 'dev'));
    expect(headline).toBe('A call carries about 74 to 94 tokens of instructions');
    expect(detail).toContain('system prompt (44) plus one turn file (30 to 50)');
    expect(detail).toContain('four characters per token');
    expect(detail).toContain('depends on the model Kubemoot picks for each call');
    expect(sentTotals(asSentFor([mk('SYSTEM.md', 'base', 'a'.repeat(40))], 'dev')).headline).toBe('A call carries about 10 tokens of instructions');
    expect(sentTotals([]).headline).toBe('A call carries about 0 tokens of instructions');
    const one = asSentFor([mk('SYSTEM.md', 'base', 'a'.repeat(40)), mk('ratify.md', 'base', '---\nuse: turn\n---\nrrrr')], 'dev');
    expect(sentTotals(one).headline).toBe('A call carries about 11 tokens of instructions');
  });

  it('keeps the numbers when a filter keeps only some of the files', () => {
    const groups = asSentFor(files, 'dev', recordOf(files, ['SYSTEM.md', 'CREW.md', 'AGENT.md']));
    const kept = filterSent(groups, files, { ...NO_FILTER, name: 'AGENT' });
    expect(kept.map((g) => g.files.map((f) => [f.number, f.file.file]))).toEqual([[[3, 'AGENT.md']]]);
    expect(filterSent(groups, files, { ...NO_FILTER, use: 'turn' }).map((g) => g.use)).toEqual(['turn']);
    expect(filterSent(groups, files, { ...NO_FILTER, name: 'nothing-like-it' })).toEqual([]);
  });

  it('lists the system files unnumbered and says the order is unknown when the operator records no positions', () => {
    for (const recorded of [undefined, { positions: {}, system: 'x' }, { positions: { 'SYSTEM.md': 1, 'CREW.md': 2 }, system: 'x' }] as (OperatorOrder | undefined)[]) {
      const [system] = asSentFor(files, 'dev', recorded);
      expect(system.files.map((f) => f.number)).toEqual([null, null, null]);
      expect(system.order).toBe('unknown');
      expect(system.orderNote).toBe('Order unknown: this operator does not record positions.');
      expect(system.files.map((f) => f.file.file)).toEqual(['SYSTEM.md', 'CREW.md', 'AGENT.md']);
    }
  });

  it('drops the numbers and says the order is unverified when the recorded order does not rebuild system.txt', () => {
    const recorded = { ...recordOf(files, ['SYSTEM.md', 'CREW.md', 'AGENT.md']), system: 'some other text' };
    const [system] = asSentFor(files, 'dev', recorded);
    expect(system.order).toBe('unverified');
    expect(system.files.map((f) => f.number)).toEqual([null, null, null]);
    expect(system.orderNote).toContain('Order unverified');
    expect(asSentFor(files, 'dev', { positions: recorded.positions })[0].order).toBe('unverified');
  });

  it('follows the operator, not the layers: a recorded order that differs from the containment order is the one shown', () => {
    const [system] = asSentFor(files, 'dev', recordOf(files, ['AGENT.md', 'SYSTEM.md', 'CREW.md']));
    expect(system.files.map((f) => [f.number, f.file.file])).toEqual([[1, 'AGENT.md'], [2, 'SYSTEM.md'], [3, 'CREW.md']]);
  });

  it('shows the layer and role of a file', () => {
    expect(layerOfFile(mk('x.md', 'crew-archetype', 'x', { role: 'coordinator', archetype: 'panel' }))).toBe('Crew archetype, role coordinator');
    expect(layerOfFile(mk('x.md', 'base'))).toBe('Base (Kubemoot)');
  });
});

describe('the filters', () => {
  const base = mk('ratify.md', 'base', '---\nuse: turn\n---\nb');
  const crew = mk('ratify.md', 'crew', '---\nuse: turn\n---\nc');
  const other = mk('other.md', 'crew', 'o');
  const all = [base, crew, other];

  it('keeps replaced files only, files whose name holds a text (case ignored), or files of one use', () => {
    expect(all.filter((f) => keepsFile(f, all, { ...NO_FILTER, replacedOnly: true }))).toEqual([crew]);
    expect(all.filter((f) => keepsFile(f, all, { ...NO_FILTER, name: ' RATI ' }))).toEqual([base, crew]);
    expect(all.filter((f) => keepsFile(f, all, { ...NO_FILTER, use: 'system' }))).toEqual([other]);
    expect(all.filter((f) => keepsFile(f, all, NO_FILTER))).toEqual(all);
  });

  it('says in words which are on', () => {
    expect(isFiltered(NO_FILTER)).toBe(false);
    expect(filterText({ replacedOnly: true, name: ' x ', use: 'turn' })).toBe('replaced only, name "x", use turn');
    expect(isFiltered({ ...NO_FILTER, name: 'x' })).toBe(true);
  });
});

describe('the order of the numbers is the order of system.txt', () => {
  const OPS = 'kubemoot';
  const NS = 'moot-ns';
  const module = (name: string, namespace: string, labels: Record<string, string>, file: string, content: string, order?: number): Manifest => ({ apiVersion: 'kubemoot.ai/v1alpha1', kind: 'PromptModule', metadata: { name, namespace, labels }, spec: { file, content, ...(order === undefined ? {} : { order }) } });
  const archetypeFile = (layer: string, name: string, file: string, content: string, role?: string): Manifest => module(`${name}-${role ?? 'any'}-${file}`, OPS, { 'kubemoot.ai/layer': layer, 'kubemoot.ai/archetype': name, ...(role ? { 'kubemoot.ai/role': role } : {}) }, file, content);
  const agent: Manifest = { apiVersion: 'kubemoot.ai/v1alpha1', kind: 'Agent', metadata: { name: 'w', namespace: NS, labels: { 'kubemoot.ai/crew': 'c' } }, spec: { discussRole: 'coordinator', promptRefs: ['c1', 'c2'] } };
  const mods = [
    module('b', OPS, { 'kubemoot.ai/layer': 'base' }, 'b.md', 'base'),
    archetypeFile('moot-archetype', 'commons', 'ma.md', 'moot archetype'),
    module('m', NS, { 'kubemoot.ai/layer': 'moot' }, 'm.md', 'moot'),
    archetypeFile('crew-archetype', 'panel', 'ca-role.md', 'crew archetype role', 'coordinator'),
    archetypeFile('crew-archetype', 'panel', 'ca.md', 'crew archetype'),
    module('c1', NS, {}, 'c-late.md', 'crew late', 50),
    module('c2', NS, {}, 'c-early.md', 'crew early', 5),
    module('a', NS, { 'kubemoot.ai/layer': 'agent', 'kubemoot.ai/agent': 'w' }, 'a.md', 'agent'),
  ];
  const archetypes = { moot: 'commons', crew: 'panel', roles: ['coordinator'], notes: [] };
  const prompts = clusterPrompts(mods, [agent], { name: 'c', namespace: NS }, OPS, archetypes);

  it('numbers 1..N by the positions the operator recorded, which here are its join order: base first, agent last, role-less before role, then order', () => {
    const effective = effectiveFor(prompts.files, 'w');
    const recorded = recordOf(prompts.files, ['b.md', 'ma.md', 'm.md', 'ca.md', 'ca-role.md', 'c-early.md', 'c-late.md', 'a.md']);
    const [system] = asSent(effective, prompts.files, recorded);
    const assembled = system.files.map((f) => f.file.body).join('\n\n');
    expect(system.files.map((f) => f.number)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(system.files.map((f) => f.file.file)).toEqual(['b.md', 'ma.md', 'm.md', 'ca.md', 'ca-role.md', 'c-early.md', 'c-late.md', 'a.md']);
    expect(assembled).toBe(recorded.system);
    expect(assembled).toBe('base\n\nmoot archetype\n\nmoot\n\ncrew archetype\n\ncrew archetype role\n\ncrew early\n\ncrew late\n\nagent');
    expect(assembled.startsWith(SIX_LAYER_SYSTEM.split('\n\n').slice(0, 3).join('\n\n'))).toBe(true);
    const headings = [...previewOf(effective, 'c').matchAll(/^### (\S+) \(/gm)].map((m) => m[1]);
    expect(headings).toEqual(system.files.map((f) => f.file.file));
  });
});

describe('the Prompt Layers tree', () => {
  const files = [mk('SYSTEM.md', 'base', 'a'.repeat(40)), mk('ratify.md', 'base', '---\nuse: turn\n---\n' + 'r'.repeat(40)), mk('ratify.md', 'crew', '---\nuse: turn\n---\n' + 'R'.repeat(80)), mk('AGENT.md', 'agent', 'c'.repeat(16))];
  const prompts = { files, agents: ['dev'], skills: [] };

  it('opens on As sent: the top line, the assembled prompt, then the groups with numbered system files', () => {
    const [dev] = crewItems({ ...prompts, orders: { dev: recordOf(files, ['SYSTEM.md', 'AGENT.md']) } }, SCOPE, { view: DEFAULT_PROMPT_VIEW, filter: NO_FILTER });
    expect(DEFAULT_PROMPT_VIEW).toBe('as-sent');
    expect(labels(dev.children ?? [])).toEqual(['A call carries about 34 tokens of instructions', 'Effective prompt', 'Every call: the system prompt', 'One per turn: the runtime uses the file for the kind of turn it builds']);
    const [, , system, turn] = dev.children ?? [];
    expect(labels(system.children ?? [])).toEqual(['1. SYSTEM.md', '2. AGENT.md']);
    expect(system.description).toBe('2 files, about 14 tokens');
    expect(turn.description).toBe('not part of the system prompt, 1 file, about 20 tokens');
    expect(turn.children?.[0]).toMatchObject({ label: 'ratify.md', description: 'Crew · turn ratify · replaces base · about 20 tokens' });
    expect(system.children?.[0].description).toBe('Base (Kubemoot) · about 10 tokens');
    expect(dev.children?.[0].tooltip).toContain('four characters per token');
  });

  it('says the order is unknown on the system group when the operator records none', () => {
    const [dev] = crewItems(prompts, SCOPE, { view: 'as-sent', filter: NO_FILTER });
    const system = (dev.children ?? [])[2];
    expect(labels(system.children ?? [])).toEqual(['SYSTEM.md', 'AGENT.md']);
    expect(system.description).toBe('Order unknown: this operator does not record positions, 2 files, about 14 tokens');
    expect(system.tooltip).toContain('Order unknown');
  });

  it('lists no layer rows in As sent, where the layers are the marks on each file', () => {
    expect(labels(crewItems(prompts, SCOPE, { view: 'as-sent', filter: NO_FILTER }))).toEqual(['dev']);
    expect(labels(crewItems(prompts, SCOPE, { view: 'by-layer', filter: NO_FILTER }))).toEqual(['Base (Kubemoot)', 'Crew', 'dev']);
  });

  it('lists the assembled system prompt of each agent alone, with its size', () => {
    const [dev] = crewItems(prompts, SCOPE, { view: 'assembled', filter: NO_FILTER });
    expect(labels(dev.children ?? [])).toEqual(['A call carries about 34 tokens of instructions', 'Effective prompt']);
    expect(dev.children?.[1]).toMatchObject({ description: 'merged, read-only, about 14 tokens', open: { kind: 'effective', agent: 'dev' } });
  });

  it('narrows both listings by the filters, and leaves the agent row', () => {
    const replaced = { ...NO_FILTER, replacedOnly: true };
    const [dev] = crewItems(prompts, SCOPE, { view: 'as-sent', filter: replaced });
    expect(labels(dev.children ?? [])).toEqual(['A call carries about 34 tokens of instructions', 'Effective prompt', 'One per turn: the runtime uses the file for the kind of turn it builds']);
    expect(labels(crewItems(prompts, SCOPE, { view: 'by-layer', filter: replaced }).flatMap((i) => i.children ?? []))).toEqual(['ratify.md', 'Effective prompt']);
    expect(labels(crewItems(prompts, SCOPE, { view: 'by-layer', filter: { ...NO_FILTER, name: 'zzz' } }))).toEqual(['dev']);
  });

  it('says the modules the operator leaves out, and a conflict, under the agent in As sent', () => {
    const bad = mk('bad.md', 'crew', '---\nunknown: 1\n---\nx');
    const one = mk('same.md', 'crew', '1', { name: 'one' });
    const two = mk('same.md', 'crew', '2', { name: 'two' });
    const [dev] = crewItems({ files: [bad, one, two], agents: ['dev'], skills: [] }, SCOPE, { view: 'as-sent', filter: NO_FILTER });
    expect(labels(dev.children ?? [])).toContain('Left out by the operator');
    expect((dev.children ?? []).at(-1)?.label).toMatch(/modules one and two both give file same.md/);
  });

  it('gives every row a unique id in each view', () => {
    for (const view of ['as-sent', 'by-layer', 'assembled'] as const) {
      const ids: string[] = [];
      const collect = (rows: PromptItem[]): void => rows.forEach((i) => (ids.push(i.id), collect(i.children ?? [])));
      collect(crewItems(prompts, SCOPE, { view, filter: NO_FILTER }));
      expect(new Set(ids).size, view).toBe(ids.length);
    }
  });
});

describe('the view and filter choices', () => {
  let dir: string;
  const entry = (): SourceEntry => ({ source: { kind: 'helm', root: dir, label: 'chart' }, crewName: 'c', rendered: [{ manifest: { apiVersion: 'a', kind: 'Agent', metadata: { name: 'dev' } } }, { manifest: { apiVersion: 'a', kind: 'Crew', metadata: { name: 'c' } } }] }) as unknown as SourceEntry;
  const deps = (): PromptDeps => ({ entries: async () => [entry()], crews: () => [], connection: () => undefined as unknown as Connection | undefined, documents: { show: async () => undefined }, onSourcesLoaded: new EventEmitter<unknown>().event as never, onCrewsChanged: new EventEmitter<unknown>().event as never });

  beforeEach(() => {
    resetFake();
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crewforge-prompts-sent-'));
    fs.mkdirSync(path.join(dir, 'prompts/agents/dev'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'prompts/agents/dev/AGENT.md'), 'Dev text');
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('opens in As sent, and redraws without reading again when the view or a filter changes', async () => {
    const layers = new PromptLayers(deps());
    expect(layers.view).toBe('as-sent');
    expect(layers.stateText()).toBe('View: As sent.');
    let drawn = 0;
    layers.onDidChangeTreeData(() => void (drawn += 1));
    const root = (await layers.getChildren())[0];
    const dev = (await layers.getChildren(root))[0];
    expect(String(layers.getTreeItem(dev).label)).toBe('dev');
    layers.setView('by-layer');
    layers.setFilter({ ...NO_FILTER, replacedOnly: true, name: 'a' });
    expect(drawn).toBe(2);
    expect(layers.stateText()).toBe('View: By layer. Filter: replaced only, name "a".');
    expect((await layers.getChildren(root)).map((n) => String(layers.getTreeItem(n).label))).toEqual(['dev']);
  });

  it('registers the view and filter commands, and the line under the title follows them', async () => {
    const context = { subscriptions: [] as { dispose?: () => void }[] };
    const layers = registerPrompts(context as never, deps());
    const view = recorded.treeViews.at(-1) as { message?: string } | undefined;
    expect(view?.message).toBe('View: As sent.');
    recorded.quickPicks.push((items: unknown[]) => (items as { view: string }[]).find((i) => i.view === 'assembled'));
    await recorded.commands.get('crewforge.prompts.chooseView')?.();
    expect(layers.view).toBe('assembled');
    expect(view?.message).toBe(`View: ${VIEW_LABEL.assembled}.`);
    recorded.quickPicks.push((items: unknown[]) => (items as { action: string }[]).find((i) => i.action === 'replaced'));
    await recorded.commands.get('crewforge.prompts.filter')?.();
    expect(layers.filter.replacedOnly).toBe(true);
    expect(view?.message).toBe('View: Assembled system prompt. Filter: replaced only.');
    layers.dispose();
  });

  it('offers the views with the current one marked, and each filter change', async () => {
    recorded.quickPicks.push((items: unknown[]) => {
      expect((items as { label: string; description?: string }[]).map((i) => [i.label, i.description])).toEqual([['As sent', 'current'], ['By layer', undefined], ['Assembled system prompt', undefined]]);
      return undefined;
    });
    expect(await chooseView('as-sent')).toBeUndefined();
    const pick = (action: string) => recorded.quickPicks.push((items: unknown[]) => (items as { action: string }[]).find((i) => i.action === action));
    pick('replaced');
    expect(await chooseFilter(NO_FILTER)).toEqual({ ...NO_FILTER, replacedOnly: true });
    pick('replaced');
    expect(await chooseFilter({ ...NO_FILTER, replacedOnly: true })).toEqual(NO_FILTER);
    pick('name');
    recorded.inputs.push('  ratify ');
    expect(await chooseFilter(NO_FILTER)).toEqual({ ...NO_FILTER, name: 'ratify' });
    pick('name');
    expect(await chooseFilter(NO_FILTER)).toBeUndefined();
    pick('use');
    recorded.quickPicks.push((items: unknown[]) => (items as { use: string }[]).find((i) => i.use === 'tool'));
    expect(await chooseFilter(NO_FILTER)).toEqual({ ...NO_FILTER, use: 'tool' });
    pick('use');
    recorded.quickPicks.push(undefined);
    expect(await chooseFilter(NO_FILTER)).toBeUndefined();
    pick('clear');
    expect(await chooseFilter({ ...NO_FILTER, name: 'x' })).toEqual(NO_FILTER);
    recorded.quickPicks.push(undefined);
    expect(await chooseFilter(NO_FILTER)).toBeUndefined();
  });
});
