import { describe, expect, it } from 'vitest';
import { formatMenu } from '../src/dashboard/crewTabs';
import { memberId, type MemberView } from '../src/views/crewDetailsTree';
import { crewKind } from '../src/views/crewTree';
import { declaredId, occurrenceOf, sourceKind } from '../src/views/sourceTree';
import { finishRow } from '../src/views/treeModel';
import { TreeItem } from './vscodeFake';

const crew = { name: 'lab-ops', namespace: 'team-a' } as never;
const member = (view: Partial<MemberView>, scope = 'models') => ({ kind: 'member', crew, scope, view: { label: 'x', icon: 'tag', ...view } }) as never;

describe('finishRow', () => {
  it('hovers as name, kind and status, and labels the row for a screen reader', () => {
    const item = new TreeItem('lab-ops', 0) as never as import('vscode').TreeItem;
    item.description = 'Ready';
    item.tooltip = 'A long engineering sentence that explains labels.';
    finishRow(item, 'Crew');
    expect(item.tooltip).toBe('lab-ops (Crew): Ready');
    expect(item.accessibilityInformation).toEqual({ label: 'Crew lab-ops, Ready' });
  });

  it('leaves out the status when there is none, cuts a long name short, and keeps a message its own text', () => {
    const plain = new TreeItem('Agents', 0) as never as import('vscode').TreeItem;
    finishRow(plain, 'Group');
    expect(plain.tooltip).toBe('Agents (Group)');
    expect(plain.accessibilityInformation).toEqual({ label: 'Agents' });
    const long = new TreeItem('n'.repeat(200), 0) as never as import('vscode').TreeItem;
    finishRow(long, 'Crew');
    expect(String(long.tooltip).length).toBeLessThanOrEqual(100);
    const message = new TreeItem('Cannot read', 0) as never as import('vscode').TreeItem;
    message.tooltip = 'forbidden\nmore detail';
    finishRow(message);
    expect(message.tooltip).toBe('forbidden\nmore detail');
    expect(message.accessibilityInformation).toEqual({ label: 'Cannot read' });
  });

  it('reads a label object', () => {
    const item = new TreeItem({ label: 'named' } as never, 0) as never as import('vscode').TreeItem;
    finishRow(item, 'Crew');
    expect(item.tooltip).toBe('named (Crew)');
  });
});

describe('memberId', () => {
  it('differs for the same kind and name in two namespaces, and for a missing one', () => {
    const own = memberId(member({ label: 'x', ref: { kind: 'Model', name: 'x', namespace: 'team-a' } }));
    const shared = memberId(member({ label: 'x', ref: { kind: 'Model', name: 'x', namespace: 'team-b' } }));
    const gone = memberId(member({ label: 'x', missing: { kind: 'Model', name: 'x', namespace: 'team-c' } }));
    expect(new Set([own, shared, gone]).size).toBe(3);
    expect(own).toContain('team-a/lab-ops:models:Model:team-a::x');
  });

  it('names a leaf without an object by what it is', () => {
    expect(memberId(member({ label: 't', tool: {} as never }))).toContain(':tool:::t');
    expect(memberId(member({ label: 's', scenario: {} as never }))).toContain(':scenario:::s');
    expect(memberId(member({ label: 'f' }))).toContain(':fact:::f');
  });
});

describe('crewKind and sourceKind', () => {
  it('name what each row is, and nothing for a message', () => {
    expect(crewKind({ kind: 'namespace' } as never)).toBe('Moot');
    expect(crewKind({ kind: 'crew' } as never)).toBe('Crew');
    expect(crewKind({ kind: 'section' } as never)).toBe('Group');
    expect(crewKind({ kind: 'toolServer' } as never)).toBe('MCP server');
    expect(crewKind({ kind: 'toolBucket' } as never)).toBe('Tools');
    expect(crewKind(member({ ref: { kind: 'Agent', name: 'a', namespace: 'n' } }))).toBe('Agent');
    expect(crewKind(member({ missing: { kind: 'Skill', name: 's', namespace: 'n' } }))).toBe('Skill');
    expect(crewKind(member({}))).toBe('fact');
    expect(crewKind({ kind: 'message' } as never)).toBeUndefined();
    expect(sourceKind({ kind: 'source' } as never)).toBe('Crew source');
    expect(sourceKind({ kind: 'deployment' } as never)).toBe('Deployment');
    expect(sourceKind({ kind: 'resource', drift: { kind: 'Agent' } } as never)).toBe('Agent');
    expect(sourceKind({ kind: 'fitness' } as never)).toBe('Fitness');
    expect(sourceKind({ kind: 'run' } as never)).toBe('Fitness run');
    expect(sourceKind({ kind: 'declSection' } as never)).toBe('Group');
    expect(sourceKind({ kind: 'declared', item: { object: { kind: 'Model' } } } as never)).toBe('Model');
    expect(sourceKind({ kind: 'declared', item: {} } as never)).toBe('Scenario');
    expect(sourceKind({ kind: 'message' } as never)).toBeUndefined();
  });
});

describe('declaredId', () => {
  const base = { label: 'x', icon: 'tag', file: '/w/a.yaml' };
  const item = (kind: string, name: string, line: number) => ({ ...base, object: { kind, name }, line }) as never;

  it('differs by kind and name, ignores the line so an edit keeps the row, and counts same-named objects of one file', () => {
    const a = declaredId('/w', item('Agent', 'x', 1));
    expect(declaredId('/w', item('Skill', 'x', 20))).not.toBe(a);
    expect(declaredId('/w', item('Agent', 'x', 99))).toBe(a);
    expect(declaredId('/w', item('Agent', 'x', 1), 1)).not.toBe(a);
    expect(declaredId('/w', { label: 's', icon: 'beaker', line: 0 } as never)).toContain('beaker');
  });

  it('numbers the objects that share file, kind and name', () => {
    const items = [item('Agent', 'x', 1), item('Skill', 'x', 5), item('Agent', 'x', 9), item('Agent', 'x', 20)];
    expect(items.map((_, i) => occurrenceOf(items, i))).toEqual([0, 0, 1, 2]);
  });
});

describe('formatMenu', () => {
  it('lists each format normalized and raw, selecting the one shown, and reports the format action', () => {
    const html = formatMenu('json', true);
    expect(html).toContain('data-action="format"');
    expect(html).toContain('<option value="json:raw" selected>');
    expect(html.match(/ selected/g)).toHaveLength(1);
    for (const value of ['yaml', 'json', 'kyaml', 'yaml:raw', 'kyaml:raw']) expect(html).toContain(`<option value="${value}"`);
    expect(formatMenu('yaml', false)).toContain('<option value="yaml" selected>');
  });
});
