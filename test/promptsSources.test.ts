import { describe, expect, it } from 'vitest';
import type { Manifest } from '../src/source/manifests';
import { clusterPrompts, layerOf, localPrompts, moduleFile, placeOf, type ChartFile } from '../src/prompts/sources';

const module = (name: string, spec: Record<string, unknown>, labels?: Record<string, string>, namespace = 'team'): Manifest => ({ apiVersion: 'kubemoot.ai/v1alpha1', kind: 'PromptModule', metadata: { name, namespace, labels }, spec });
const agent = (name: string, promptRefs: string[] = []): Manifest => ({ apiVersion: 'kubemoot.ai/v1alpha1', kind: 'Agent', metadata: { name, namespace: 'team', labels: { 'kubemoot.ai/crew': 'c' } }, spec: { promptRefs } });
const chart = (rel: string, text = 'x'): ChartFile => ({ rel, path: `/chart/${rel}`, text });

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
  it('sorts files into layers and lists skills apart', () => {
    const out = localPrompts([chart('prompts/crew/CREW.md'), chart('prompts/agents/dev/AGENT.md'), chart('prompts/skills/review/SKILL.md', '---\nname: code-review\ndescription: Review code\n---\n'), chart('prompts/skills/bare/SKILL.md'), chart('prompts/skills/bare/other.md'), chart('Chart.yaml')]);
    expect(out.files.map((f) => `${f.layer}:${f.file}`)).toEqual(['crew:CREW.md', 'agent:AGENT.md']);
    expect(out.skills).toEqual([{ name: 'code-review', path: '/chart/prompts/skills/review/SKILL.md', description: 'Review code' }, { name: 'bare', path: '/chart/prompts/skills/bare/SKILL.md', description: undefined }]);
  });

  it('has nothing for a chart with no prompts folder', () => {
    expect(localPrompts([])).toEqual({ files: [], skills: [] });
  });
});

describe('layerOf', () => {
  it('reads each known label', () => {
    for (const l of ['base', 'moot', 'crew', 'agent']) expect(layerOf(module('m', {}, { 'kubemoot.ai/layer': l })).layer).toBe(l);
  });

  it('reads a module without the label as crew layer, silently', () => {
    expect(layerOf(module('m', {}))).toEqual({ layer: 'crew' });
  });

  it('reads an unknown label as crew layer and says so', () => {
    const got = layerOf(module('m', {}, { 'kubemoot.ai/layer': 'galaxy' }));
    expect(got.layer).toBe('crew');
    expect(got.note).toMatch(/galaxy/);
  });
});

describe('moduleFile', () => {
  it('reads an old module (content and order only) as a crew-layer system file named after the module', () => {
    const f = moduleFile(module('tone', { content: 'Be brief.', order: 7 }));
    expect(f).toMatchObject({ file: 'tone.md', layer: 'crew', use: 'system', order: 7, body: 'Be brief.', source: { kind: 'module', name: 'tone', namespace: 'team' } });
  });

  it('reads spec.file, spec.use and the agent label of a layered module', () => {
    const f = moduleFile(module('r', { file: 'ratify.md', use: 'turn', content: 'x' }, { 'kubemoot.ai/layer': 'agent', 'kubemoot.ai/agent': 'dev' }));
    expect(f).toMatchObject({ file: 'ratify.md', use: 'turn', layer: 'agent', agent: 'dev' });
  });

  it('notes an agent-layer module with no agent label, and copes with no content', () => {
    const f = moduleFile(module('r', {}, { 'kubemoot.ai/layer': 'agent' }));
    expect(f.notes[0]).toMatch(/belongs to no agent/);
    expect(f.text).toBe('');
  });

  it('copes with a module that has no spec or namespace', () => {
    const bare = { apiVersion: 'a', kind: 'PromptModule', metadata: { name: 'x' } } as Manifest;
    expect(moduleFile(bare)).toMatchObject({ file: 'x.md', source: { namespace: '' } });
  });
});

describe('a file name from spec.file', () => {
  it.each(['../x.md', 'a/b.md', 'a\\b.md', '..', '.'])('refuses %s and uses the module name', (name) => {
    const f = moduleFile(module('m', { file: name }));
    expect(f.file).toBe('m.md');
    expect(f.notes[0]).toMatch(/not a plain file name/);
  });
});

describe('clusterPrompts', () => {
  const crew = { name: 'c', namespace: 'team' };
  const modules = [
    module('base-ratify', { file: 'ratify.md' }, { 'kubemoot.ai/layer': 'base' }, 'kubemoot'),
    module('moot-rules', { file: 'MOOT.md' }, { 'kubemoot.ai/layer': 'moot' }),
    module('tone', { content: 'x' }),
    module('stray', { content: 'x' }),
    module('labelled', { content: 'x' }, { 'kubemoot.ai/crew': 'c' }),
    module('dev-extra', { file: 'AGENT.md' }, { 'kubemoot.ai/layer': 'agent', 'kubemoot.ai/agent': 'dev' }),
    module('other-agent', { file: 'AGENT.md' }, { 'kubemoot.ai/layer': 'agent', 'kubemoot.ai/agent': 'someone-else' }),
    module('base-elsewhere', { file: 'x.md' }, { 'kubemoot.ai/layer': 'base' }, 'other-ns'),
    module('orphan', { file: 'AGENT.md' }, { 'kubemoot.ai/layer': 'agent', 'kubemoot.ai/crew': 'c' }),
    module('orphan-stray', { file: 'AGENT.md' }, { 'kubemoot.ai/layer': 'agent' }),
    module('elsewhere', { content: 'x' }, { 'kubemoot.ai/crew': 'c' }, 'other-ns'),
    module('moot-elsewhere', { file: 'MOOT.md' }, { 'kubemoot.ai/layer': 'moot' }, 'other-ns'),
  ];

  it('takes the base layer from anywhere and the rest from the crew namespace', () => {
    const got = clusterPrompts(modules, [agent('dev', ['tone']), agent('qa', [])], crew);
    expect(got.agents).toEqual(['dev', 'qa']);
    expect(got.files.map((f) => f.source.kind === 'module' ? f.source.name : '').sort()).toEqual(['base-ratify', 'dev-extra', 'labelled', 'moot-rules', 'orphan', 'tone']);
  });

  it('takes base modules from the operator namespace given, and only from it', () => {
    const ops = [module('o', { file: 'x.md' }, { 'kubemoot.ai/layer': 'base' }, 'ops'), module('k', { file: 'y.md' }, { 'kubemoot.ai/layer': 'base' }, 'kubemoot')];
    expect(clusterPrompts(ops, [], crew, 'ops').files.map((f) => f.file)).toEqual(['x.md']);
    expect(clusterPrompts(ops, [], crew).files.map((f) => f.file)).toEqual(['y.md']);
  });

  it('has nothing for no modules and no agents', () => {
    expect(clusterPrompts([], [], crew)).toEqual({ files: [], agents: [] });
  });
});
