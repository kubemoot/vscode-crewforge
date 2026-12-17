import { describe, expect, it } from 'vitest';
import type { Manifest } from '../src/source/manifests';
import { effectiveFor } from '../src/prompts/merge';
import { clusterPrompts, internalKinds, layerOf, localPrompts, moduleOf, placeOf, type ChartFile } from '../src/prompts/sources';

const OPS = 'kubemoot';
const NS = 'moot-ns';
const module = (name: string, spec: Record<string, unknown>, labels?: Record<string, string>, namespace = NS): Manifest => ({ apiVersion: 'kubemoot.ai/v1alpha1', kind: 'PromptModule', metadata: { name, namespace, labels }, spec });
const layered = (ns: string, name: string, layer: string, file: string, content: string, extra: Record<string, string> = {}): Manifest => module(name, { file, content, order: 10 }, { 'kubemoot.ai/layer': layer, ...extra }, ns);
const agent = (name: string, promptRefs: string[] = [], extra: Partial<Manifest['metadata']> = {}, spec: Record<string, unknown> = {}): Manifest => ({ apiVersion: 'kubemoot.ai/v1alpha1', kind: 'Agent', metadata: { name, namespace: NS, labels: { 'kubemoot.ai/crew': 'c' }, ...extra }, spec: { promptRefs, ...spec } });
const chart = (rel: string, text = 'x'): ChartFile => ({ rel, path: `/chart/${rel}`, text });
const crew = { name: 'c', namespace: NS };
const systemOf = (mods: Manifest[], agents: Manifest[], who: string): string => effectiveFor(clusterPrompts(mods, agents, crew).files, who).system.map((f) => f.body).join('\n\n');

describe('placeOf', () => {
  it.each([
    ['prompts/kubemoot/ratify.md', { layer: 'base', file: 'ratify.md' }],
    ['.kubemoot/ratify.md', { layer: 'base', file: 'ratify.md' }],
    ['prompts/MOOT.md', { layer: 'moot', file: 'MOOT.md' }],
    ['prompts/crew/CREW.md', { layer: 'crew', file: 'CREW.md' }],
    ['prompts/crew/a.schema.json', { layer: 'crew', file: 'a.schema.json' }],
    ['prompts/agents/dev/AGENT.md', { layer: 'agent', agent: 'dev', file: 'AGENT.md' }],
  ])('%s', (rel, place) => expect(placeOf(rel)).toEqual(place));

  it.each(['prompts/crew/notes.txt', 'prompts/crew/deep/x.md', 'prompts/agents/dev/deep/x.md', 'prompts/agents/dev', 'prompts/agents/x.md', 'prompts/other/x.md', 'templates/a.md', 'prompts/kubemoot/', 'prompts/MOOT.txt'])('is not a prompt: %s', (rel) => expect(placeOf(rel)).toBeUndefined());
});

describe('localPrompts', () => {
  it('reads chart files as the modules Helm renders, scoped to their agent, and lists skills apart', () => {
    const out = localPrompts([chart('prompts/crew/CREW.md', '---\nuse: turn\n---\nCrew'), chart('prompts/agents/dev/AGENT.md'), chart('prompts/crew/a.schema.json', '{}'), chart('prompts/skills/review/SKILL.md', '---\nname: code-review\ndescription: Review code\n---\n'), chart('prompts/skills/bare/SKILL.md'), chart('prompts/skills/bad/SKILL.md', '---\nname: [\n---\n'), chart('Chart.yaml')]);
    expect(out.files.map((f) => `${f.layer}:${f.file}:${f.use}:${f.body}:${(f.scope ?? []).join()}`)).toEqual(['crew:CREW.md:turn:Crew:', 'agent:AGENT.md:system:x:dev', 'crew:a.schema.json:schema:{}:']);
    expect(out.skills.map((s) => s.name)).toEqual(['code-review', 'bare', 'bad']);
    expect(out.skills[0].description).toBe('Review code');
  });

  it('shows a chart file the operator would reject as one with an error, and has nothing for a chart with no prompts', () => {
    expect(localPrompts([chart('prompts/crew/bad.md', '---\nuse: banana\n---\n')]).files[0].error).toMatch(/banana/);
    expect(localPrompts([])).toEqual({ files: [], skills: [] });
  });
});

describe('layerOf', () => {
  it('reads each known label, and no label as crew', () => {
    for (const l of ['base', 'moot', 'crew', 'agent']) expect(layerOf(module('m', {}, { 'kubemoot.ai/layer': l })).layer).toBe(l);
    expect(layerOf(module('m', {}))).toEqual({ layer: 'crew' });
  });

  it('reads an unknown label as crew layer and says so', () => {
    const got = layerOf(module('m', {}, { 'kubemoot.ai/layer': 'galaxy' }));
    expect(got).toMatchObject({ layer: 'crew', note: expect.stringContaining('galaxy') });
  });
});

describe('moduleOf', () => {
  it('reads a legacy module (content and order only) with no file, and the default order', () => {
    expect(moduleOf(module('tone', { content: 'Be brief.', order: 7 }), OPS)).toMatchObject({ file: undefined, order: 7, layer: 'crew' });
    expect(moduleOf(module('tone', {}), OPS).order).toBe(100);
  });

  it('gives a module labelled kubemoot.ai/answers the file answers-<kind>.md, and a default module too', () => {
    expect(moduleOf(module('mine', { content: 'x' }, { 'kubemoot.ai/answers': 'rtfm' }), OPS).file).toBe('answers-rtfm.md');
    expect(moduleOf(module('kubemoot-onboarding', { content: 'x' }, undefined, OPS), OPS).file).toBe('answers-onboarding.md');
    expect(moduleOf(module('kubemoot-onboarding', { content: 'x' }), OPS).file).toBeUndefined();
    expect(moduleOf(module('r', { file: 'ratify.md' }, { 'kubemoot.ai/answers': 'rtfm' }), OPS).file).toBe('ratify.md');
  });

  it('copes with a module that has no spec or namespace, and takes the agent label only in the agent layer', () => {
    const bare = { apiVersion: 'a', kind: 'PromptModule', metadata: { name: 'x' } } as Manifest;
    expect(moduleOf(bare, OPS)).toMatchObject({ content: '', source: { namespace: '' } });
    expect(moduleOf(module('a', {}, { 'kubemoot.ai/layer': 'agent', 'kubemoot.ai/agent': 'dev' }), OPS).agent).toBe('dev');
    expect(moduleOf(module('a', {}, { 'kubemoot.ai/layer': 'moot', 'kubemoot.ai/agent': 'dev' }), OPS).agent).toBeUndefined();
  });
});

describe('clusterPrompts gathers modules as the operator does (prompt_layers_test.go)', () => {
  const writer = agent('writer', ['crew-persona']);

  it('merges layers across namespaces and labels', () => {
    const mods = [
      layered(OPS, 'base-ratify', 'base', 'ratify.md', '---\nuse: turn\n---\nbase ratify'),
      layered(OPS, 'base-other-ns', 'moot', 'ignored.md', 'a moot module in the operator namespace is not the agent\'s'),
      layered(NS, 'moot-rules', 'moot', 'moot.md', 'moot rules'),
      layered(NS, 'crew-persona', '', 'persona.md', 'crew persona'),
      layered(NS, 'other-agent-only', 'agent', 'other.md', 'for another agent'),
      layered(NS, 'writer-only', 'agent', 'writer.md', 'for the writer', { 'kubemoot.ai/agent': 'writer' }),
      layered(NS, 'other-agent', 'agent', 'other.md', 'for the other', { 'kubemoot.ai/agent': 'other' }),
    ];
    const out = clusterPrompts(mods, [writer], crew);
    expect(effectiveFor(out.files, 'writer').system.map((f) => f.body).join('\n\n')).toBe('moot rules\n\ncrew persona\n\nfor the writer');
    expect(effectiveFor(out.files, 'writer').lookups.map((f) => [f.file, f.body])).toEqual([['ratify.md', 'base ratify']]);
    expect(out.agents).toEqual(['writer']);
  });

  it('reads the crew layer from the agent promptRefs only: a crew-labelled module no agent names is not merged', () => {
    const mods = [module('named', { content: 'named' }, { 'kubemoot.ai/crew': 'c' }), module('stray', { content: 'stray' }, { 'kubemoot.ai/crew': 'c' })];
    expect(systemOf(mods, [agent('a', ['named'])], 'a')).toBe('named');
  });

  it('lets a crew file replace the base file of the same name', () => {
    const mods = [layered(OPS, 'base-ratify', 'base', 'ratify.md', '---\nuse: turn\n---\nbase ratify'), layered(NS, 'my-ratify', 'crew', 'ratify.md', '---\nuse: turn\n---\ncrew ratify')];
    const out = effectiveFor(clusterPrompts(mods, [agent('w', ['my-ratify'])], crew).files, 'w');
    expect(out.lookups.map((f) => [f.body, f.module])).toEqual([['crew ratify', 'my-ratify']]);
  });

  it('reports two modules of one layer that give one file', () => {
    const mods = [layered(NS, 'one', 'crew', 'ratify.md', 'a'), layered(NS, 'two', 'crew', 'ratify.md', 'b')];
    expect(effectiveFor(clusterPrompts(mods, [agent('w', ['one', 'two'])], crew).files, 'w').conflicts).toHaveLength(1);
  });

  it('keeps legacy modules unchanged: by order, then name', () => {
    const mods = [module('a', { content: 'A', order: 20 }), module('b', { content: 'B', order: 10 })];
    expect(systemOf(mods, [agent('w', ['b', 'a'])], 'w')).toBe('B\n\nA');
  });

  it('lets a ref with a layer label take that layer, and reads a missing ref as nothing', () => {
    const mods = [layered(NS, 'as-agent', 'agent', 'a.md', 'agent text'), layered(NS, 'as-crew', 'crew', 'c.md', 'crew text')];
    const out = clusterPrompts(mods, [agent('w', ['as-agent', 'as-crew', 'missing'])], crew);
    expect(out.files.map((f) => `${f.layer}:${f.file}`).sort()).toEqual(['agent:a.md', 'crew:c.md']);
    expect(effectiveFor(out.files, 'w').system.map((f) => f.body)).toEqual(['crew text', 'agent text']);
  });

  it('scopes a module to the agents that read it, and to no scope when all do', () => {
    const mods = [layered(NS, 'shared', 'moot', 'm.md', 'moot'), layered(NS, 'mine', 'crew', 'p.md', 'persona')];
    const out = clusterPrompts(mods, [agent('a', ['mine']), agent('b')], crew);
    expect(out.files.find((f) => f.file === 'm.md')?.scope).toBeUndefined();
    expect(out.files.find((f) => f.file === 'p.md')?.scope).toEqual(['a']);
    expect(effectiveFor(out.files, 'b').system.map((f) => f.body)).toEqual(['moot']);
  });

  it('takes base modules from the operator namespace given, and only from it', () => {
    const mods = [layered('ops', 'o', 'base', 'x.md', 'x'), layered(OPS, 'k', 'base', 'y.md', 'y')];
    expect(clusterPrompts(mods, [agent('a')], crew, 'ops').files.map((f) => f.file)).toEqual(['x.md']);
    expect(clusterPrompts(mods, [agent('a')], crew).files.map((f) => f.file)).toEqual(['y.md']);
  });

  it('has nothing for no modules and no agents, and ignores modules of other namespaces', () => {
    expect(clusterPrompts([], [], crew)).toEqual({ files: [], agents: [] });
    expect(clusterPrompts([layered('elsewhere', 'm', 'moot', 'm.md', 'x')], [agent('a')], crew).files).toEqual([]);
  });

  it('marks a module the operator would leave out', () => {
    const mods = [layered(OPS, 'b', 'base', 'ratify.md', '---\nuse: turn\nplaceholders: [a]\n---\n${a}'), layered(NS, 'bad', 'crew', 'ratify.md', '---\nuse: turn\n---\nx')];
    const out = clusterPrompts(mods, [agent('w', ['bad'])], crew);
    expect(out.files.find((f) => f.module === 'bad')?.error).toMatch(/must declare the placeholders/);
  });
});

describe('the internal agents (internal_agent_prompts_test.go)', () => {
  const defaultOnboarding = module('kubemoot-onboarding', { content: 'default onboarding' }, undefined, OPS);
  const onboarding = (spec: Record<string, unknown> = {}, extra: Partial<Manifest['metadata']> = {}) => agent('o', [], { annotations: { 'kubemoot.ai/onboarding-mode': 'TRUE' }, ...extra }, spec);

  it('gives an internal agent the default module of its kind, as a default in answers-<kind>.md', () => {
    const out = clusterPrompts([defaultOnboarding], [onboarding()], crew);
    expect(out.files).toHaveLength(1);
    expect(out.files[0]).toMatchObject({ file: 'answers-onboarding.md', isDefault: true, layer: 'crew', use: 'system', body: 'default onboarding' });
  });

  it('reads the mode from the environment too, and from the RTFM switch', () => {
    const env = agent('r', [], {}, { deployment: { env: [{ name: 'KUBEMOOT_RTFM_MODE', value: 'true' }, { name: 'X', value: 'true' }] } });
    expect(internalKinds(env).map((k) => k.name)).toEqual(['rtfm']);
    expect(internalKinds(agent('p', [], {}, { deployment: { env: 'not a list' } }))).toEqual([]);
    expect(internalKinds(agent('p'))).toEqual([]);
    expect(internalKinds(agent('p', [], { annotations: { 'kubemoot.ai/rtfm-mode': 'false' } }))).toEqual([]);
  });

  it('keeps the crew module that answers the kind, and lets it replace the default; a marker alone does not count', () => {
    const mine = module('mine', { content: 'my onboarding' }, { 'kubemoot.ai/answers': 'onboarding' });
    const out = clusterPrompts([defaultOnboarding, mine], [agent('o', ['mine'], { annotations: { 'kubemoot.ai/onboarding-mode': 'true' } })], crew);
    expect(out.files.map((f) => `${f.module}:${f.isDefault}`)).toEqual(['mine:false']);
    const marker = module('marker', { content: 'mentions the marker' });
    const alone = clusterPrompts([defaultOnboarding, marker], [agent('o', ['marker'], { annotations: { 'kubemoot.ai/onboarding-mode': 'true' } })], crew);
    expect(alone.files.map((f) => f.module).sort()).toEqual(['kubemoot-onboarding', 'marker']);
  });

  it('gives no default to an agent that is not internal or whose module is absent', () => {
    expect(clusterPrompts([defaultOnboarding], [agent('p')], crew).files).toEqual([]);
    expect(clusterPrompts([], [onboarding()], crew).files).toEqual([]);
  });

  it('does not add the default twice when it is also labelled base', () => {
    const labelled = module('kubemoot-onboarding', { content: 'default' }, { 'kubemoot.ai/layer': 'base' }, OPS);
    const out = clusterPrompts([labelled], [onboarding()], crew);
    expect(out.files).toHaveLength(1);
    expect(out.files[0]).toMatchObject({ isDefault: true, layer: 'base' });
  });
});
