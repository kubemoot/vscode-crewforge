import { describe, expect, it } from 'vitest';
import manifest from '../package.json';
import { FACTS } from '../src/crew/kindFacts';
import { objectTabs } from '../src/dashboard/objectPage';
import { declarationsOf } from '../src/source/declared';
import { memberContext, relatedView } from '../src/views/crewDetailsTree';
import { obj } from './fakeCluster';
import { fixture } from './fakes';

// Parity with the dashboard (Jonathan, 2026-12-18): every object a crew declares or uses can be inspected read-only, with its YAML.
const KINDS = Object.keys((JSON.parse(fixture('kubemoot-crd-schemas.json')) as { kinds: Record<string, unknown> }).kinds).sort();
const menus = manifest.contributes.menus['view/item/context'] as { command: string; when: string }[];
const opens = (view: string): RegExp => {
  const when = menus.find((m) => m.command === 'crewforge.openObjectPage' && m.when.startsWith(`view == ${view} `))?.when ?? '';
  return new RegExp(/viewItem =~ \/(.*)\/$/.exec(when)?.[1] ?? 'no menu');
};

describe('every object can be inspected read-only, with its YAML', () => {
  it.each(KINDS.filter((k) => FACTS[k]))('%s: its live row opens its page, which has the Source, Live and Diff tabs', (kind) => {
    const view = relatedView({ kind, name: 'sample', namespace: 'n', object: obj(kind, 'sample', 'n'), reason: 'a test' });
    expect(view.ref, `${kind} has no object to open`).toBeDefined();
    const context = memberContext(view);
    expect(context).toBe(`liveObject:${kind}`);
    expect(opens('crewforge.crews').test(context ?? '')).toBe(true);
    expect(objectTabs(kind)).toEqual(expect.arrayContaining(['overview', 'source', 'live', 'diff']));
  });

  it('opens the page of an object a source declares, and of one the cluster has that the source does not', () => {
    expect(opens('crewforge.sources').test('declared-object:CrewSchedulingPolicy')).toBe(true);
    expect(opens('crewforge.crews').test('liveObject-shared:CrewArchetype')).toBe(true);
    expect(opens('crewforge.crews').test('liveObject-missing:Model')).toBe(true);
  });

  it('lists a scheduling policy a source declares though no Crew names it, since a policy names no crew', async () => {
    const located = [
      { manifest: obj('Crew', 'lab', 'default', {}), file: '/w/crew.yaml', line: 0 },
      { manifest: obj('CrewSchedulingPolicy', 'shared-policy', 'default', { rules: [{ phase: 'mulling' }] }), file: '/w/policy.yaml', line: 3 },
    ];
    const { sections } = await declarationsOf(located, [], async () => '');
    const items = sections.find((s) => s.section === 'policies')?.items ?? [];
    expect(items.map((i) => [i.label, i.object, i.file, i.line])).toEqual([['shared-policy', { kind: 'CrewSchedulingPolicy', name: 'shared-policy' }, '/w/policy.yaml', 3]]);
    expect(items[0].tooltip).toContain('no object of the crew names it');
  });

  it('shows a policy once when the Crew names it, with the crews that name it', async () => {
    const located = [
      { manifest: obj('Crew', 'lab', 'default', { schedulingPolicyRef: 'p' }), file: '/w/crew.yaml', line: 0 },
      { manifest: obj('CrewSchedulingPolicy', 'p', 'default', {}), file: '/w/policy.yaml', line: 0 },
    ];
    const { sections } = await declarationsOf(located, [], async () => '');
    const items = sections.find((s) => s.section === 'policies')?.items ?? [];
    expect(items.map((i) => i.label)).toEqual(['p']);
    expect(items[0].tooltip).toContain('Used by crews: lab');
  });

  it('lists the archetypes and the ModelServers a source declares though nothing names them', async () => {
    const located = ['CrewArchetype', 'MootArchetype', 'ModelServer'].map((kind) => ({ manifest: obj(kind, `my-${kind}`, 'default', {}), file: `/w/${kind}.yaml`, line: 0 }));
    const { sections } = await declarationsOf(located, [], async () => '');
    const labelsOf = (section: string) => sections.find((s) => s.section === section)?.items.map((i) => i.label);
    expect(labelsOf('archetypes')).toEqual(['my-MootArchetype', 'my-CrewArchetype']);
    expect(labelsOf('models')).toEqual(['my-ModelServer']);
  });
});
