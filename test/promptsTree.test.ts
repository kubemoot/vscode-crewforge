import { describe, expect, it } from 'vitest';
import type { Layer, PromptFile } from '../src/prompts/model';
import { resolveModule } from '../src/prompts/resolve';
import { crewItems, effectiveOf, fileItem, type PromptItem } from '../src/prompts/tree';

const mk = (file: string, layer: Layer, text = 'x', agent?: string): PromptFile => resolveModule({ name: `${layer}/${file}`, file, layer, agent, scope: agent ? [agent] : undefined, content: text, source: { kind: 'file', path: `/chart/${layer}/${file}` } });
const SCOPE = 'source:/chart';
const names = (items: PromptItem[]): string[] => items.map((i) => i.label);

describe('crewItems', () => {
  it('lists the layers that hold files, then every agent, then skills', () => {
    const files = [mk('ratify.md', 'base'), mk('CREW.md', 'crew'), mk('AGENT.md', 'agent', 'x', 'dev')];
    const items = crewItems({ files, agents: ['dev', 'qa'], skills: [{ name: 'review', path: '/s', description: 'Review' }] }, SCOPE);
    expect(names(items)).toEqual(['Base (Kubemoot)', 'Crew', 'dev', 'qa', 'Skills']);
    const dev = items[2];
    expect(names(dev.children ?? [])).toEqual(['Effective prompt', 'AGENT.md']);
    expect(dev.children?.[0]).toMatchObject({ open: { kind: 'effective', agent: 'dev' }, agent: 'dev' });
    expect(items[3].description).toBe('no agent-layer files');
    expect(items[4].children?.[0].open).toEqual({ kind: 'skill', skill: { name: 'review', path: '/s', description: 'Review' } });
  });

  it('shows no layer row for an empty layer, and nothing at all for an empty crew', () => {
    expect(crewItems({ files: [], agents: [], skills: [] }, SCOPE)).toEqual([]);
    expect(names(crewItems({ files: [mk('MOOT.md', 'moot')], agents: [], skills: [] }, SCOPE))).toEqual(['Moot']);
  });

  it('keeps agent-layer files with no agent visible, with their note', () => {
    const orphan = { ...resolveModule({ name: 'o', file: 'AGENT.md', layer: 'agent', content: '', source: { kind: 'module', name: 'o', namespace: 'n' } }), notes: ['belongs to no agent'] };
    const items = crewItems({ files: [orphan], agents: [], skills: [] }, SCOPE);
    expect(names(items)).toEqual(['Agent layer, no agent']);
    expect(items[0].children?.[0].tooltip).toContain('belongs to no agent');
  });

  it('lists a referenced agent-layer file under each agent that reads it', () => {
    const shared = resolveModule({ name: 'x', file: 'x.md', layer: 'agent', scope: ['dev', 'qa'], content: '', source: { kind: 'module', name: 'x', namespace: 'n' } });
    const items = crewItems({ files: [shared], agents: ['dev', 'qa', 'ops'], skills: [] }, SCOPE);
    expect(items.map((i) => [i.label, names(i.children ?? [])])).toEqual([['dev', ['Effective prompt', 'x.md']], ['ops', ['Effective prompt']], ['qa', ['Effective prompt', 'x.md']]]);
  });

  it('adds an agent known only from an agent-layer file', () => {
    expect(names(crewItems({ files: [mk('A.md', 'agent', 'x', 'ghost')], agents: [], skills: [] }, SCOPE))).toEqual(['ghost']);
  });

  it('gives each row a unique id, even for the same file name in two layers or sources', () => {
    const files = [mk('a.md', 'base'), mk('a.md', 'crew'), mk('a.md', 'agent', 'x', 'dev'), mk('a.md', 'agent', 'x', 'qa')];
    const ids: string[] = [];
    const collect = (items: PromptItem[]): void => items.forEach((i) => (ids.push(i.id), collect(i.children ?? [])));
    collect(crewItems({ files, agents: ['dev', 'qa'], skills: [] }, SCOPE));
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe('fileItem', () => {
  const base = mk('ratify.md', 'base', '---\ndescription: Ratify\n---\nx');
  it('shows the use and whether it overrides a lower layer', () => {
    const over = mk('ratify.md', 'crew');
    expect(fileItem(over, [base, over], SCOPE)).toMatchObject({ description: 'system - overrides base', icon: 'replace-all' });
    expect(fileItem(over, [base, over], SCOPE).tooltip).toContain('It replaces ratify.md of the base layer');
    expect(fileItem(base, [base, over], SCOPE)).toMatchObject({ description: 'system', icon: 'markdown' });
    expect(fileItem(base, [base], SCOPE).tooltip).toContain('Ratify');
  });

  it('puts notes and unreadable frontmatter in the tooltip', () => {
    const bad = { ...resolveModule({ name: 'm', file: 'a.md', layer: 'crew', content: '---\nx: [\n---\n', source: { kind: 'module', name: 'm', namespace: 'n' } }), notes: ['A note.'] };
    const tip = fileItem(bad, [bad], SCOPE).tooltip;
    expect(tip).toContain('leaves this module out');
    expect(fileItem(bad, [bad], SCOPE)).toMatchObject({ description: 'left out by the operator', icon: 'error' });
    expect(tip).toContain('A note.');
  });
});

describe('effectiveOf', () => {
  it('merges the crew prompts for one agent', () => {
    const files = [mk('a.md', 'base', 'low'), mk('a.md', 'crew', 'high')];
    expect(effectiveOf({ files, agents: [], skills: [] }, 'dev').system.map((f) => f.body)).toEqual(['high']);
  });
});
