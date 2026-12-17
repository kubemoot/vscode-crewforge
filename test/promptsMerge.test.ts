import { describe, expect, it } from 'vitest';
import { checkFiles } from '../src/prompts/checks';
import { effectiveFor, replacedBy } from '../src/prompts/merge';
import type { Layer, PromptFile } from '../src/prompts/model';
import { previewOf, sectionMarker } from '../src/prompts/preview';
import { markRejections, overrideProblem, placeholdersUsed, resolveModule, type Module } from '../src/prompts/resolve';
import { TURN_FILE } from './promptsFixtures';

/** A module, in the shape of the operator's Go Module struct (promptlayers_test.go), with defaults for what a test leaves out. */
interface In {
  name: string;
  file?: string;
  use?: string;
  order?: number;
  layer?: Layer;
  isDefault?: boolean;
  content?: string;
  agent?: string;
  scope?: string[];
}
const mod = (m: In): Module => ({ name: m.name, file: m.file, use: m.use, order: m.order ?? 0, layer: m.layer ?? 'crew', isDefault: m.isDefault, content: m.content ?? '', agent: m.agent, scope: m.scope, source: { kind: 'module', name: m.name, namespace: 'ns' } });
const files = (mods: In[]): PromptFile[] => markRejections(mods.map((m) => resolveModule(mod(m))));
const merged = (mods: In[], agent = 'dev') => effectiveFor(files(mods), agent);
const systemText = (mods: In[], agent = 'dev'): string => merged(mods, agent).system.map((f) => f.body).join('\n\n');

describe('the operator merge cases (promptlayers_test.go)', () => {
  it('joins legacy modules by order, then name', () => {
    const out = merged([{ name: 'b', order: 20, content: 'B' }, { name: 'z', order: 10, content: 'Z' }, { name: 'a', order: 20, content: 'A' }]);
    expect(out.system.map((f) => f.body).join('\n\n')).toBe('Z\n\nA\n\nB');
    expect(out.lookups).toEqual([]);
  });

  it('replaces by file name and joins by layer', () => {
    const out = merged([
      { name: 'crew-a', file: 'x.md', layer: 'crew', content: 'crew x' },
      { name: 'base-x', file: 'x.md', layer: 'base', content: 'base x' },
      { name: 'base-y', file: 'y.md', layer: 'base', order: 99, content: 'base y' },
      { name: 'agent-z', file: 'z.md', layer: 'agent', order: 1, content: 'agent z' },
      { name: 'moot-m', file: 'moot-m.md', layer: 'moot', content: 'moot m' },
      { name: 'legacy', order: 5, content: 'legacy' },
    ]);
    expect(out.system.map((f) => f.body).join('\n\n')).toBe('base y\n\nmoot m\n\ncrew x\n\nlegacy\n\nagent z');
    expect(out.system.find((f) => f.file === 'x.md')).toMatchObject({ layer: 'crew', module: 'crew-a' });
  });

  it('keeps non-system files by name, with their frontmatter stripped', () => {
    const out = merged([
      { name: 'r', file: 'ratify.md', layer: 'base', content: TURN_FILE },
      { name: 's', file: 'a.schema.json', use: 'schema', layer: 'base', content: '{"required":["a"]}' },
      { name: 't', file: 't.md', use: 'tool', layer: 'base', content: 'tool text' },
    ]);
    expect(out.system).toEqual([]);
    expect(out.lookups.map((f) => [f.file, f.body])).toEqual([['a.schema.json', '{"required":["a"]}'], ['ratify.md', 'Body ${asker}\n'], ['t.md', 'tool text']]);
  });

  it('reports two plain modules of one layer giving one file, and lets a default yield in either order', () => {
    const dup = merged([{ name: 'a', file: 'x.md', content: '1' }, { name: 'b', file: 'x.md', content: '2' }]);
    expect(dup.conflicts).toEqual(['modules a and b both give file x.md in the crew layer']);
    expect(systemText([{ name: 'default', file: 'x.md', isDefault: true, content: 'default' }, { name: 'own', file: 'x.md', content: 'own' }])).toBe('own');
    expect(systemText([{ name: 'own', file: 'x.md', content: 'own' }, { name: 'default', file: 'x.md', isDefault: true, content: 'default' }])).toBe('own');
  });

  it('ties two defaults of one layer and file by module name, whatever the input order', () => {
    const a = { name: 'a-default', file: 'x.md', isDefault: true, content: 'from a' };
    const b = { name: 'b-default', file: 'x.md', isDefault: true, content: 'from b' };
    expect(systemText([a, b])).toBe('from a');
    expect(systemText([b, a])).toBe('from a');
  });

  it.each([
    ['a bad file name', { name: 'a', file: '../x.md' }],
    ['bad frontmatter', { name: 'a', file: 'x.md', content: '---\nuse: [\n---\n' }],
    ['a bad use', { name: 'a', file: 'x.md', use: 'nope' }],
  ])('leaves out a module it cannot read: %s, and merges the rest', (_n, bad) => {
    const out = merged([bad, { name: 'ok', content: 'fine' }]);
    expect(out.rejected.map((f) => f.module)).toEqual(['a']);
    expect(out.system.map((f) => f.body)).toEqual(['fine']);
  });

  it('is deterministic', () => {
    const mods: In[] = [{ name: 'a', file: 'a.md', use: 'turn', content: 'A' }, { name: 'b', file: 'b.md', use: 'tool', content: 'B' }, { name: 'c', content: 'C' }];
    const first = JSON.stringify(merged(mods));
    for (let i = 0; i < 20; i++) expect(JSON.stringify(merged(mods))).toBe(first);
  });

  it('leaves out a module that cannot override, and the rest merge', () => {
    const out = merged([
      { name: 'base-r', file: 'ratify.md', layer: 'base', content: '---\nuse: turn\nplaceholders: [asker]\nmarker: ["[RATIFY]"]\n---\n[RATIFY] ${asker} base' },
      { name: 'bad-moot', file: 'ratify.md', layer: 'moot', content: '---\nuse: turn\nplaceholders: [asker]\n---\n${asker} no marker' },
      { name: 'broken', file: 'x.md', layer: 'crew', content: '---\nname: [\n---\n' },
      { name: 'fine', file: 'persona.md', layer: 'crew', content: 'persona' },
    ]);
    expect(out.rejected.map((f) => f.module).sort()).toEqual(['bad-moot', 'broken']);
    expect(out.lookups.map((f) => [f.file, f.body])).toEqual([['ratify.md', '[RATIFY] ${asker} base']]);
    expect(out.system.map((f) => f.body)).toEqual(['persona']);
  });

  it('never lets a legacy module replace a base file, and keys it legacy/<module>.md', () => {
    const out = merged([
      { name: 'base-r', file: 'ratify.md', use: 'turn', layer: 'base', content: 'base ratify' },
      { name: 'ratify', layer: 'crew', content: 'a persona that happens to be named ratify' },
    ]);
    expect(out.lookups.map((f) => f.body)).toEqual(['base ratify']);
    expect(out.system.map((f) => [f.file, f.body])).toEqual([['legacy/ratify.md', 'a persona that happens to be named ratify']]);
  });

  it('reads a legacy module as a system file, whatever its use says, with the content as written', () => {
    const f = resolveModule(mod({ name: 'x', use: 'turn', content: '---\nuse: tool\n---\ntext' }));
    expect(f).toMatchObject({ use: 'system', body: '---\nuse: tool\n---\ntext', file: 'legacy/x.md' });
    expect(systemText([{ name: 'x', use: 'schema', content: 'text' }])).toBe('text');
  });

  it('takes the use from spec.use, then the frontmatter, then system', () => {
    expect(resolveModule(mod({ name: 'a', file: 'a.md', use: 'tool', content: '---\nuse: turn\n---\nx' })).use).toBe('tool');
    expect(resolveModule(mod({ name: 'a', file: 'a.md', content: '---\nuse: turn\n---\nx' })).use).toBe('turn');
    expect(resolveModule(mod({ name: 'a', file: 'a.md', content: 'x' })).use).toBe('system');
  });

  it('gives the same result for every layer order of the input', () => {
    const mods: In[] = [{ name: 'a', file: 'x.md', layer: 'agent', content: 'A' }, { name: 'b', file: 'x.md', layer: 'base', content: 'B' }, { name: 'c', file: 'x.md', layer: 'moot', content: 'M' }];
    expect(systemText(mods)).toBe('A');
    expect(systemText([...mods].reverse())).toBe('A');
  });
});

describe('layer order of system files', () => {
  it('joins MOOT, CREW and AGENT with one order in that order after base', () => {
    const out = merged([{ name: 'z', file: 'AGENT.md', layer: 'agent', content: 'A' }, { name: 'y', file: 'CREW.md', content: 'C' }, { name: 'x', file: 'MOOT.md', layer: 'moot', content: 'M' }, { name: 'w', file: 'base.md', layer: 'base', content: 'B' }]);
    expect(out.system.map((f) => f.file)).toEqual(['base.md', 'MOOT.md', 'CREW.md', 'AGENT.md']);
  });

  it('breaks an order tie by module name, then file name', () => {
    expect(merged([{ name: 'b', file: 'a.md', content: '1' }, { name: 'a', file: 'z.md', content: '2' }]).system.map((f) => f.module)).toEqual(['a', 'b']);
  });
});

describe('scope', () => {
  it('reads a file only for the agents it is scoped to', () => {
    const list = files([{ name: 'a', file: 'x.md', content: 'for dev', scope: ['dev'] }, { name: 'b', file: 'y.md', content: 'for all' }]);
    expect(effectiveFor(list, 'dev').system).toHaveLength(2);
    expect(effectiveFor(list, 'qa').system.map((f) => f.body)).toEqual(['for all']);
  });

  it('says which file an override replaces, among files the same agents read', () => {
    const list = files([{ name: 'b', file: 'r.md', layer: 'base', content: 'x' }, { name: 'c', file: 'r.md', content: 'y', scope: ['dev'] }, { name: 'a', file: 'r.md', layer: 'agent', content: 'z', scope: ['qa'] }]);
    expect(replacedBy(list, list[1])?.module).toBe('b');
    expect(replacedBy(list, list[0])).toBeUndefined();
    expect(replacedBy(list, list[2])?.module).toBe('b');
  });
});

describe('the override check (promptlayers_test.go)', () => {
  const base = resolveModule(mod({ name: 'm', file: 'ratify.md', layer: 'base', use: 'turn', content: TURN_FILE }));
  const over = (content: string, use = 'turn'): PromptFile => resolveModule(mod({ name: 'o', file: 'ratify.md', use, content }));

  it('accepts a compatible override', () => {
    expect(overrideProblem(base, over('---\nplaceholders: [asker]\nmarker: ["[RATIFY]"]\n---\nOther words [RATIFY] ${asker}'))).toBeUndefined();
  });

  it.each([
    ['declared and never used', '---\nplaceholders: [asker]\nmarker: ["[RATIFY]"]\n---\n[RATIFY] no placeholder here'],
    ['used and never declared', '---\nplaceholders: [asker]\nmarker: ["[RATIFY]"]\n---\n[RATIFY] ${asker} ${extra}'],
    ['marker missing from the text', '---\nplaceholders: [asker]\nmarker: ["[RATIFY]"]\n---\nno marker here'],
    ['wrong placeholders', '---\nplaceholders: [asker, extra]\nmarker: ["[RATIFY]"]\n---\nx'],
    ['missing placeholders', '---\nmarker: ["[RATIFY]"]\n---\nx'],
    ['wrong marker', '---\nplaceholders: [asker]\nmarker: ["[OTHER]"]\n---\nx'],
  ])('refuses %s', (_n, content) => expect(overrideProblem(base, over(content))).toBeTypeOf('string'));

  it('refuses a different use', () => {
    expect(overrideProblem(base, over('---\nplaceholders: [asker]\nmarker: ["[RATIFY]"]\n---\nx', 'tool'))).toMatch(/is use turn in the base layer, not tool/);
  });

  it('compares placeholder sets, not lists, and finds the names actually used', () => {
    expect(placeholdersUsed('${a} and ${b.c} and ${a} and $x and ${1}')).toEqual(['a', 'b.c', 'a']);
    const twice = over('---\nplaceholders: [asker, asker]\nmarker: ["[RATIFY]", "[RATIFY]"]\n---\n[RATIFY] ${asker} ${asker}');
    expect(overrideProblem(base, twice)).toBeUndefined();
  });

  it('checks the required fields of a schema', () => {
    const schema = resolveModule(mod({ name: 's', file: 'a.schema.json', layer: 'base', use: 'schema', content: '{"required":["a","b"],"properties":{}}' }));
    const swap = (content: string) => resolveModule(mod({ name: 'o', file: 'a.schema.json', use: 'schema', content }));
    expect(overrideProblem(schema, swap('{"required":["b","a","c"]}'))).toBeUndefined();
    expect(overrideProblem(schema, swap('{"required":["a"]}'))).toMatch(/"b"/);
    expect(overrideProblem(schema, swap('not json'))).toMatch(/not a JSON Schema/);
    const broken = resolveModule(mod({ name: 's', file: 'a.schema.json', layer: 'base', use: 'schema', content: 'nope' }));
    expect(overrideProblem(broken, swap('{}'))).toMatch(/base file/);
    const items = resolveModule(mod({ name: 's', file: 'a.schema.json', layer: 'base', use: 'schema', content: '{"items":{"required":["x"]}}' }));
    expect(overrideProblem(items, swap('{"items":{"required":[]}}'))).toMatch(/"x"/);
  });

  it('leaves a base file, a legacy file and a module with its own error alone', () => {
    const list = markRejections([base, resolveModule(mod({ name: 'ratify', content: 'x' })), resolveModule(mod({ name: 'e', file: '../x', layer: 'crew', content: '' }))]);
    expect(list.map((f) => f.error === undefined)).toEqual([true, true, false]);
  });
});

describe('previewOf', () => {
  const list = files([
    { name: 'moot', file: 'MOOT.md', layer: 'moot', content: 'Moot text.' },
    { name: 'dev', file: 'AGENT.md', layer: 'agent', content: 'Agent text.', agent: 'dev', scope: ['dev'] },
    { name: 'schema', file: 't.schema.json', use: 'schema', layer: 'base', content: '{"a": 1}' },
    { name: 'r', file: 'ratify.md', use: 'turn', layer: 'base', content: 'Ratify.' },
    { name: 'default', file: 'answers-rtfm.md', layer: 'crew', isDefault: true, content: 'Default text.' },
    { name: 'bad', file: 'ratify.md', layer: 'crew', content: '---\nuse: turn\nplaceholders: [x]\n---\nx' },
  ]);

  it('marks each section with its file and layer, in layer order, and says what the operator leaves out', () => {
    const text = previewOf(effectiveFor(list, 'dev'), 'my-crew');
    expect(text).toContain('# Effective prompt of dev in my-crew');
    expect(text).toContain(sectionMarker(list[0]));
    expect(text.indexOf('Moot text.')).toBeLessThan(text.indexOf('Default text.'));
    expect(text.indexOf('Default text.')).toBeLessThan(text.indexOf('Agent text.'));
    expect(text).toContain('### AGENT.md (agent layer, agent dev)');
    expect(text).toContain('### answers-rtfm.md (crew layer, Kubemoot default)');
    expect(text).toContain('```json\n{"a": 1}\n```');
    expect(text).toContain('## Left out by the operator');
    expect(text).toContain('ratify.md (crew layer, ns/bad)');
    expect(text).toContain('PromptOverrideRejected');
    expect(text.endsWith('\n')).toBe(true);
  });

  it('shows a file with several sections as written', () => {
    const body = 'one\n<!-- section: a -->\ntwo\n<!-- section: b -->\nthree';
    const text = previewOf(effectiveFor(files([{ name: 's', file: 's.md', content: body }]), 'dev'), 'c');
    expect(text).toContain(body);
  });

  it('neutralizes every double hyphen, so three hyphens and a bracket cannot close the comment', () => {
    for (const name of ['a--->b.md', 'a---->b.md', 'x-->.md']) {
      const marker = sectionMarker(resolveModule(mod({ name, file: 'x.md', content: '' })));
      expect(marker.slice(4, -4)).not.toMatch(/--/);
      expect(marker.endsWith(' -->')).toBe(true);
    }
    const named = sectionMarker(resolveModule(mod({ name: 'm', file: 'a-->b.md', content: '' })));
    expect(named.slice(4, -4)).not.toContain('-->');
  });

  it('says when nothing applies, and when two modules conflict', () => {
    const empty = previewOf(effectiveFor([], 'dev'), 'c');
    expect(empty).toContain('No system file applies');
    expect(empty).toContain('No turn, tool or schema file applies');
    expect(empty).not.toContain('Left out');
    expect(previewOf(merged([{ name: 'a', file: 'x.md' }, { name: 'b', file: 'x.md' }]), 'c')).toContain('> Error: modules a and b both give file x.md');
  });
});

describe('checkFiles', () => {
  const baseRatify = resolveModule({ ...mod({ name: 'b', file: 'ratify.md', layer: 'base', content: TURN_FILE }), source: { kind: 'file', path: '/b' } });
  const local = (m: In & { content: string }): PromptFile => resolveModule({ ...mod(m), source: { kind: 'file', path: `/chart/${m.name}` } });
  const check = (own: PromptFile[], others: PromptFile[] = []) => {
    const all = markRejections([baseRatify, ...own, ...others]);
    return checkFiles(all, all.filter((f) => own.some((o) => o.module === f.module)));
  };

  it('warns on an override whose placeholders differ, at the line of the key', () => {
    const over = local({ name: 'o', file: 'ratify.md', content: '---\nuse: turn\nplaceholders: [asker, more]\nmarker: ["[RATIFY]"]\n---\n[RATIFY] ${asker} ${more}' });
    const found = check([over]);
    expect(found).toHaveLength(1);
    expect(found[0].message).toMatch(/leaves this module out.*must declare the placeholders of the base file/);
    expect(found[0].line).toBe(2);
  });

  it('warns on a changed marker, a use outside the four, and a declared placeholder the text never uses', () => {
    expect(check([local({ name: 'o', file: 'ratify.md', content: '---\nuse: turn\nplaceholders: [asker]\nmarker: [X]\n---\nX ${asker}' })])[0].line).toBe(3);
    expect(check([local({ name: 'o', file: 'a.md', content: '---\nuse: banana\n---\n' })])[0]).toMatchObject({ line: 0, message: expect.stringContaining('banana') });
    expect(check([local({ name: 'o', file: 'ratify.md', content: '---\nuse: turn\nplaceholders: [asker]\nmarker: ["[RATIFY]"]\n---\n[RATIFY] no placeholder' })])[0].message).toMatch(/its text uses \[\]/);
  });

  it('accepts a compatible override and a new file', () => {
    expect(check([local({ name: 'o', file: 'ratify.md', content: '---\nuse: turn\nplaceholders: [asker]\nmarker: ["[RATIFY]"]\n---\n[RATIFY] ${asker}' }), local({ name: 'n', file: 'new.md', content: 'x' })])).toEqual([]);
  });

  it('warns on a byte order mark before the frontmatter', () => {
    expect(check([local({ name: 'o', file: 'a.md', content: '﻿---\nuse: tool\n---\nx' })])[0].message).toMatch(/byte order mark/);
  });

  it('warns on a schema that names an absent file, and not when it exists in a layer the file reads', () => {
    const schemaBase = local({ name: 's', file: 'sel.schema.json', layer: 'base', content: '{}' });
    const user = local({ name: 'u', file: 'sel.md', content: '---\nschema: sel.schema.json\n---\nx' });
    const missing = local({ name: 'm', file: 'sel2.md', content: '---\nschema: gone.schema.json\n---\nx' });
    expect(check([user, missing], [schemaBase]).map((f) => f.message)).toEqual([expect.stringContaining('gone.schema.json')]);
  });

  it('does not read a schema from a higher layer or another agent, and stays quiet without the base layer', () => {
    const user = local({ name: 'u', file: 'sel.md', content: '---\nschema: s.schema.json\n---\nx' });
    const high = local({ name: 'h', file: 's.schema.json', layer: 'agent', agent: 'dev', scope: ['dev'], content: '{}' });
    expect(check([user], [high])).toHaveLength(1);
    const own = local({ name: 'own', file: 'own.md', layer: 'agent', agent: 'dev', scope: ['dev'], content: '---\nschema: s.schema.json\n---\nx' });
    const foreign = local({ name: 'f', file: 's.schema.json', layer: 'agent', agent: 'qa', scope: ['qa'], content: '{}' });
    expect(check([own], [foreign])).toHaveLength(1);
    expect(check([own], [high])).toEqual([]);
    expect(checkFiles([user], [user])).toEqual([]);
  });
});
