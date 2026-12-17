import { describe, expect, it } from 'vitest';
import { byLayerThenName, MAX_FRONTMATTER_LINES, DEFAULT_ORDER, impliedUse, makeFile, parseFrontmatter, sourceName } from '../src/prompts/model';

const FILE_SOURCE = { kind: 'file', path: '/chart/prompts/crew/a.md' } as const;
const RATIFY = 'ratify.md';

describe('parseFrontmatter', () => {
  it('reads the documented keys and the line of each', () => {
    const text = '---\nname: ratify\ndescription: Ratify a draft\nuse: turn\nplaceholders: [a, b]\nschema: x.schema.json\nmarker: STAND-IN\norder: 5\n---\n\nBody here\n';
    const { meta, body } = parseFrontmatter(text);
    expect(meta).toMatchObject({ name: 'ratify', description: 'Ratify a draft', use: 'turn', schema: 'x.schema.json', order: 5, placeholders: ['a', 'b'], marker: ['STAND-IN'] });
    expect(meta.lines).toMatchObject({ name: 1, use: 3, schema: 5 });
    expect(body).toBe('Body here\n');
  });

  it('treats text without frontmatter as all body', () => {
    const { meta, body } = parseFrontmatter('Just text\n');
    expect(body).toBe('Just text\n');
    expect(meta.invalid).toBeUndefined();
    expect(meta.placeholders).toEqual([]);
  });

  it('says so when the frontmatter never closes, and keeps all of the text', () => {
    const { meta, body } = parseFrontmatter('---\nname: x\nbody\n');
    expect(meta.invalid).toMatch(/no closing/);
    expect(body).toContain('name: x');
  });

  it('does not throw on bad YAML and reports why', () => {
    const { meta, body } = parseFrontmatter('---\nname: [unclosed\n---\nBody\n');
    expect(meta.invalid).toMatch(/not valid YAML/);
    expect(body).toBe('Body\n');
  });

  it('ignores frontmatter that is a list or a scalar, and values of the wrong type', () => {
    expect(parseFrontmatter('---\n- a\n---\nx').meta.name).toBeUndefined();
    const { meta } = parseFrontmatter('---\nname: 3\nuse: {a: b}\nplaceholders: 7\norder: soon\nmarker: [1, ok, ""]\n---\n');
    expect(meta).toMatchObject({ name: undefined, use: undefined, placeholders: [], order: undefined, marker: ['ok'] });
  });

  it('handles an empty file and Windows line endings in the fence', () => {
    expect(parseFrontmatter('').body).toBe('');
    expect(parseFrontmatter('---\r\nuse: tool\r\n---\r\nBody').meta.use).toBe('tool');
  });

  it('reads frontmatter after a byte order mark', () => {
    const { meta, body } = parseFrontmatter('\uFEFF---\nuse: tool\n---\nBody');
    expect(meta.use).toBe('tool');
    expect(body).toBe('Body');
  });

  it('does not read a frontmatter block longer than the limit', () => {
    const long = `---\n${'a: 1\n'.repeat(MAX_FRONTMATTER_LINES + 1)}---\nBody`;
    const { meta, body } = parseFrontmatter(long);
    expect(meta.invalid).toMatch(/longer than 200 lines/);
    expect(body).toBe(long);
  });

  it('ignores indented lines when it finds key lines', () => {
    expect(parseFrontmatter('---\nmarker:\n  - a\nuse: turn\n---\n').meta.lines).toEqual({ marker: 1, use: 3 });
  });
});

describe('makeFile', () => {
  it('implies the use from the file name', () => {
    expect(impliedUse('a.schema.json')).toBe('schema');
    expect(impliedUse('a.md')).toBe('system');
  });

  it('prefers a declared use, then the frontmatter, then the name; and defaults the order', () => {
    const base = { file: RATIFY, layer: 'crew', text: '---\nuse: turn\n---\nx', source: FILE_SOURCE } as const;
    expect(makeFile(base).use).toBe('turn');
    expect(makeFile({ ...base, declaredUse: 'tool' }).use).toBe('tool');
    expect(makeFile({ ...base, text: 'x' }).use).toBe('system');
    expect(makeFile(base).order).toBe(DEFAULT_ORDER);
    expect(makeFile({ ...base, declaredOrder: 3 }).order).toBe(3);
  });
});

describe('ordering', () => {
  const mk = (file: string, layer: 'base' | 'agent', agent?: string, path = '/p') => makeFile({ file, layer, agent, text: '', source: { kind: 'file', path } });

  it('sorts by layer, agent, file, then source', () => {
    const list = [mk('b.md', 'agent', 'z'), mk('b.md', 'base'), mk('a.md', 'agent', 'z'), mk('a.md', 'agent', 'a'), mk('a.md', 'base', undefined, '/q')];
    expect(list.sort(byLayerThenName).map((f) => `${f.layer}:${f.agent ?? ''}:${f.file}:${sourceName(f)}`)).toEqual(['base::a.md:/q', 'base::b.md:/p', 'agent:a:a.md:/p', 'agent:z:a.md:/p', 'agent:z:b.md:/p']);
  });

  it('names a module source with its namespace', () => {
    expect(sourceName(makeFile({ file: 'a.md', layer: 'crew', text: '', source: { kind: 'module', name: 'm', namespace: 'ns' } }))).toBe('ns/m');
  });
});
