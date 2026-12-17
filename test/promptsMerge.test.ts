import { describe, expect, it } from 'vitest';
import { checkFiles } from '../src/prompts/checks';
import { effectiveFor, filesFor, replacedBy } from '../src/prompts/merge';
import { makeFile, type Layer, type PromptFile } from '../src/prompts/model';
import { previewOf, sectionMarker } from '../src/prompts/preview';

let n = 0;
function mk(file: string, layer: Layer, text = 'body', extra: { agent?: string; declaredUse?: string; declaredOrder?: number; path?: string } = {}): PromptFile {
  n += 1;
  return makeFile({ file, layer, agent: extra.agent, text, declaredUse: extra.declaredUse, declaredOrder: extra.declaredOrder, source: { kind: 'file', path: extra.path ?? `/chart/${layer}/${n}/${file}` } });
}
const front = (lines: string, body = 'x') => `---\n${lines}\n---\n${body}`;

describe('layer rules', () => {
  const base = mk('ratify.md', 'base', 'base ratify', { declaredUse: 'turn' });
  const crew = mk('ratify.md', 'crew', 'crew ratify', { declaredUse: 'turn' });
  const agent = mk('ratify.md', 'agent', 'agent ratify', { agent: 'dev', declaredUse: 'turn' });
  const other = mk('ratify.md', 'agent', 'other agent', { agent: 'qa', declaredUse: 'turn' });

  it('replaces by file name, the highest layer winning, for one agent only', () => {
    const files = [base, crew, agent, other];
    expect(effectiveFor(files, 'dev').lookups).toEqual([agent]);
    expect(effectiveFor(files, 'qa').lookups).toEqual([other]);
    expect(effectiveFor(files, 'nobody').lookups).toEqual([crew]);
    expect(effectiveFor([base], 'dev').lookups).toEqual([base]);
  });

  it('says which file an override replaces', () => {
    expect(replacedBy([base, crew, agent], agent)).toBe(crew);
    expect(replacedBy([base, crew], crew)).toBe(base);
    expect(replacedBy([base, crew], base)).toBeUndefined();
    expect(replacedBy([base, mk('ratify.md', 'agent', 'x', { agent: 'qa' })], agent)).toBe(base);
  });

  it('keeps an agent file out of other agents', () => {
    expect(filesFor([base, agent, other], 'dev')).toEqual([base, agent]);
  });
});

describe('effectiveFor', () => {
  it('joins system files by order, then name, and adds new names', () => {
    const files = [mk('b.md', 'crew', 'B'), mk('a.md', 'base', 'A'), mk('c.md', 'agent', 'C', { agent: 'dev', declaredOrder: 1 }), mk('z.schema.json', 'base', '{}')];
    const out = effectiveFor(files, 'dev');
    expect(out.system.map((f) => f.file)).toEqual(['a.md', 'b.md', 'c.md']);
    expect(out.lookups.map((f) => f.file)).toEqual(['z.schema.json']);
  });

  it('has empty results for no files', () => {
    expect(effectiveFor([], 'dev')).toEqual({ agent: 'dev', system: [], lookups: [], notes: [] });
  });

  it('uses the last of two files of one name in one layer and says so', () => {
    const a = mk('x.md', 'crew', 'first', { path: '/a/x.md' });
    const b = mk('x.md', 'crew', 'second', { path: '/b/x.md' });
    const out = effectiveFor([b, a], 'dev');
    expect(out.system).toEqual([b]);
    expect(out.notes[0]).toMatch(/crew layer twice/);
  });
});

describe('system order', () => {
  it('joins by layer first, so MOOT, CREW and AGENT with the same order come out in that order after base', () => {
    const files = [mk('AGENT.md', 'agent', 'A', { agent: 'dev' }), mk('CREW.md', 'crew', 'C'), mk('MOOT.md', 'moot', 'M'), mk('base.md', 'base', 'B')];
    expect(effectiveFor(files, 'dev').system.map((f) => f.file)).toEqual(['base.md', 'MOOT.md', 'CREW.md', 'AGENT.md']);
  });

  it('orders by order within a layer, then by name', () => {
    const files = [mk('b.md', 'crew'), mk('z.md', 'crew', 'x', { declaredOrder: 1 }), mk('a.md', 'crew')];
    expect(effectiveFor(files, 'dev').system.map((f) => f.file)).toEqual(['z.md', 'a.md', 'b.md']);
  });
});

describe('previewOf', () => {
  it('marks each section with its file and layer, by layer, and joins with blank lines', () => {
    const files = [mk('MOOT.md', 'moot', 'Moot text.'), mk('AGENT.md', 'agent', 'Agent text.', { agent: 'dev' }), mk('t.schema.json', 'base', '{"a": 1}'), mk('ratify.md', 'base', 'Ratify.', { declaredUse: 'turn' })];
    const text = previewOf(effectiveFor(files, 'dev'), 'my-crew');
    expect(text).toContain('# Effective prompt of dev in my-crew');
    expect(text).toContain(sectionMarker(files[0]));
    expect(text.indexOf('Moot text.')).toBeLessThan(text.indexOf('Agent text.'));
    expect(text).toContain('### AGENT.md (agent layer, agent dev)');
    expect(text).toContain('```json\n{"a": 1}\n```');
    expect(text).toContain('Use: turn');
    expect(text.endsWith('\n')).toBe(true);
  });

  it('cannot be broken out of its comment by a file name', () => {
    const f = mk('a-->b.md', 'crew');
    expect(sectionMarker(f).slice(0, -3)).not.toContain('-->');
    expect(sectionMarker(f).endsWith(' -->')).toBe(true);
  });

  it('neutralizes every double hyphen, so three hyphens and a bracket cannot close the comment', () => {
    for (const name of ['a--->b.md', 'a---->b.md', 'x-->.md']) {
      const marker = sectionMarker(mk(name, 'crew'));
      expect(marker.slice(4, -4)).not.toMatch(/--/);
      expect(marker.endsWith(' -->')).toBe(true);
    }
  });

  it('says when nothing applies, and carries the merge warnings', () => {
    const empty = previewOf(effectiveFor([], 'dev'), 'c');
    expect(empty).toContain('No system file applies');
    expect(empty).toContain('No turn, tool or schema file applies');
    const twice = previewOf(effectiveFor([mk('x.md', 'crew'), mk('x.md', 'crew')], 'dev'), 'c');
    expect(twice).toContain('> Warning:');
  });
});

describe('checkFiles', () => {
  const baseRatify = mk('ratify.md', 'base', front('placeholders: [task, draft]\nmarker: STAND-IN\nuse: turn'));

  it('warns on an override whose placeholders differ, at the line of the key', () => {
    const over = mk('ratify.md', 'crew', front('use: turn\nplaceholders: [task]\nmarker: STAND-IN'));
    const found = checkFiles([baseRatify, over], [over]);
    expect(found).toHaveLength(1);
    expect(found[0].message).toMatch(/placeholders differ \(missing draft\)/);
    expect(found[0].line).toBe(2);
  });

  it('warns on an override whose marker differs or is dropped, and on extra placeholders', () => {
    const over = mk('ratify.md', 'agent', front('placeholders: [task, draft, more]'), { agent: 'dev' });
    const found = checkFiles([baseRatify, over], [over]);
    expect(found.map((f) => f.message).join('|')).toMatch(/extra more.*marker differs \(missing STAND-IN\)/);
    expect(found.find((f) => /marker/.test(f.message))?.line).toBe(0);
  });

  it('accepts an override that keeps placeholders and marker, in any order', () => {
    const over = mk('ratify.md', 'crew', front('placeholders: [draft, task]\nmarker: [STAND-IN]\nuse: turn'));
    expect(checkFiles([baseRatify, over], [over])).toEqual([]);
  });

  it('does not compare a file that replaces nothing', () => {
    const fresh = mk('new.md', 'crew', front('placeholders: [a]'));
    expect(checkFiles([baseRatify, fresh], [fresh])).toEqual([]);
  });

  it('warns on a use that is not one of the four, and accepts each of the four', () => {
    const bad = mk('a.md', 'crew', front('use: banana'));
    expect(checkFiles([bad], [bad])[0]).toMatchObject({ line: 1, message: expect.stringContaining('banana') });
    for (const use of ['system', 'turn', 'tool', 'schema']) {
      const ok = mk('a.md', 'crew', front(`use: ${use}`));
      expect(checkFiles([ok], [ok])).toEqual([]);
    }
  });

  it('warns on a schema that names an absent file, and not when it exists in a layer it reads', () => {
    const schemaBase = mk('sel.schema.json', 'base', '{}');
    const user = mk('sel.md', 'crew', front('schema: sel.schema.json'));
    const missing = mk('sel2.md', 'crew', front('schema: gone.schema.json'));
    expect(checkFiles([schemaBase, user, missing], [user, missing]).map((f) => f.message)).toEqual([expect.stringContaining('gone.schema.json')]);
  });

  it('does not read a schema from a higher layer or another agent', () => {
    const base = mk('b.md', 'base');
    const user = mk('sel.md', 'crew', front('schema: s.schema.json'));
    const high = mk('s.schema.json', 'agent', '{}', { agent: 'dev' });
    expect(checkFiles([base, user, high], [user])).toHaveLength(1);
    const own = mk('own.md', 'agent', front('schema: s.schema.json'), { agent: 'dev' });
    const foreign = mk('s.schema.json', 'agent', '{}', { agent: 'qa' });
    expect(checkFiles([base, own, foreign], [own])).toHaveLength(1);
    expect(checkFiles([base, own, high], [own])).toEqual([]);
  });

  it('stays quiet about schemas when the base layer is not loaded', () => {
    const user = mk('sel.md', 'crew', front('schema: gone.schema.json'));
    expect(checkFiles([user], [user])).toEqual([]);
  });

  it('reports frontmatter it could not read', () => {
    const bad = mk('a.md', 'crew', '---\nname: [oops\n---\nx');
    expect(checkFiles([bad], [bad])[0].message).toMatch(/Frontmatter ignored/);
  });
});
