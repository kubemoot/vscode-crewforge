import { describe, expect, it } from 'vitest';
import { byLayerThenName, fileNameProblem, impliedUse, parseFile, sourceName, useProblem, type PromptFile } from '../src/prompts/model';
import { resolveModule } from '../src/prompts/resolve';

import { TURN_FILE } from './promptsFixtures';

describe('parseFile, as the operator parses it', () => {
  it('reads the keys and strips the frontmatter', () => {
    const { meta, body } = parseFile(TURN_FILE);
    expect(body).toBe('Body ${asker}\n');
    expect(meta).toMatchObject({ use: 'turn', placeholders: ['asker'], marker: ['[RATIFY]'], name: 'ratify' });
    expect(meta.lines).toMatchObject({ name: 1, use: 2, placeholders: 3, marker: 4 });
  });

  it('reads a file with no frontmatter as all body', () => {
    expect(parseFile('DEFINE DOMAIN x\n').body).toBe('DEFINE DOMAIN x\n');
    expect(parseFile('').body).toBe('');
  });

  it.each([
    ['an unclosed fence', '---\nname: x\nbody'],
    ['bad YAML', '---\nname: [\n---\nbody'],
    ['a bad use', '---\nuse: banana\n---\nbody'],
    ['an unknown field', '---\nplaceholdrs: [a]\n---\nbody'],
    ['frontmatter that is not a map', '---\n- a\n---\nbody'],
    ['a list given as text', '---\nmarker: X\n---\nbody'],
    ['text given as a number', '---\nname: 3\n---\nbody'],
    ['a list with a number in it', '---\nplaceholders: [1]\n---\nbody'],
  ])('refuses %s', (_name, bad) => expect(() => parseFile(bad)).toThrow());

  it('reads an empty block and the fence at the end of the file', () => {
    expect(parseFile('---\n---\nBody')).toMatchObject({ body: 'Body' });
    expect(parseFile('---\n---')).toMatchObject({ body: '' });
    expect(parseFile('---\nuse: tool\n---')).toMatchObject({ body: '', meta: { use: 'tool' } });
    expect(parseFile('---\nuse: tool\n---\n\nBody')).toMatchObject({ body: 'Body' });
  });

  it('opens only on a fence and a line feed: a byte order mark or a CRLF opener is body', () => {
    expect(parseFile('﻿---\nuse: tool\n---\nx').meta.use).toBeUndefined();
    expect(parseFile('---\r\nuse: tool\r\n---\r\nx').meta.use).toBeUndefined();
  });

  it('keeps sections as written', () => {
    const text = 'a\n<!-- section: one -->\nb\n<!-- section: two -->\nc\n';
    expect(parseFile(text).body).toBe(text);
  });

  it('ignores indented lines when it finds key lines', () => {
    expect(parseFile('---\nmarker:\n  - a\nuse: turn\n---\n').meta.lines).toEqual({ marker: 1, use: 3 });
  });
});

describe('fileNameProblem, as the operator validates a file name', () => {
  it.each(['ratify.md', 'subcommittee-selection.schema.json', 'A_b-1.md'])('accepts %s', (name) => expect(fileNameProblem(name)).toBeUndefined());
  it.each(['', 'a/b.md', '../x.md', 'a..b', '.hidden', 'sp ace.md', 'system.txt', 'layers.json', 'model-binding.json', 'a'.repeat(200)])('refuses %j', (name) => expect(fileNameProblem(name)).toBeTypeOf('string'));
});

describe('uses and names', () => {
  it('accepts the four uses and an empty one', () => {
    for (const u of ['system', 'turn', 'tool', 'schema', '', undefined]) expect(useProblem(u)).toBeUndefined();
    expect(useProblem('banana')).toMatch(/banana/);
  });

  it('implies a schema for a JSON Schema file name only', () => {
    expect(impliedUse('a.schema.json')).toBe('schema');
    expect(impliedUse('a.md')).toBeUndefined();
  });

  it('sorts files by layer, agent, file, then source, and names a source', () => {
    const mk = (file: string, layer: 'base' | 'agent', agent?: string, path = '/p'): PromptFile => resolveModule({ name: path, file, layer, agent, content: '', source: { kind: 'file', path } });
    const list = [mk('b.md', 'agent', 'z'), mk('b.md', 'base'), mk('a.md', 'agent', 'z'), mk('a.md', 'agent', 'a'), mk('a.md', 'base', undefined, '/q')];
    expect(list.sort(byLayerThenName).map((f) => `${f.layer}:${f.agent ?? ''}:${f.file}:${sourceName(f)}`)).toEqual(['base::a.md:/q', 'base::b.md:/p', 'agent:a:a.md:/p', 'agent:z:a.md:/p', 'agent:z:b.md:/p']);
    expect(sourceName(resolveModule({ name: 'm', file: 'a.md', layer: 'crew', content: '', source: { kind: 'module', name: 'm', namespace: 'ns' } }))).toBe('ns/m');
  });
});
