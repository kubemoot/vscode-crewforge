import { describe, expect, it } from 'vitest';
import { GROUP_ORDER, GROUPS, KIND_GROUP, COUNTS } from '../src/crew/groups';
import { FACTS, factsOf, OWN_VIEW_KINDS } from '../src/crew/kindFacts';
import { CLUSTER_KINDS, MEMBER_KINDS, NAMESPACE_KINDS } from '../src/crew/details';
import { noRelated, type Obj } from '../src/crew/related';
import { relatedView } from '../src/views/crewDetailsTree';
import { renderObjectOverview } from '../src/dashboard/objectPage';
import { fixture } from './fakes';
import { obj } from './fakeCluster';

/** Every Kubemoot kind, from the CRDs of the operator: a kind added there without a view in CrewForge fails here. */
const KINDS = Object.keys((JSON.parse(fixture('kubemoot-crd-schemas.json')) as { kinds: Record<string, unknown> }).kinds).sort();

describe('every Kubemoot kind has a CrewForge view', () => {
  it('reads the 0.99 CRDs, archetypes and recruitments among them', () => {
    expect(KINDS).toEqual(expect.arrayContaining(['CrewArchetype', 'MootArchetype', 'Recruitment', 'Moot', 'BusAccess']));
    expect(KINDS).not.toContain('RerankModel');
  });

  it.each(KINDS)('%s has a group in the crew tree', (kind) => {
    const group = KIND_GROUP[kind];
    expect(group, `${kind} has no group in KIND_GROUP (src/crew/groups.ts)`).toBeDefined();
    expect(GROUP_ORDER).toContain(group);
    expect(GROUPS[group].label).not.toBe('');
    expect(COUNTS[group](detailsWith())).toBeGreaterThanOrEqual(0);
  });

  it.each(KINDS)('%s has kind facts', (kind) => {
    expect(Boolean(FACTS[kind]) || OWN_VIEW_KINDS.includes(kind), `${kind} has no entry in FACTS (src/crew/kindFacts.ts)`).toBe(true);
  });

  it.each(KINDS.filter((k) => FACTS[k]))('%s has a details view: its row opens a page that names it', (kind) => {
    const object: Obj = obj(kind, 'sample', '');
    const facts = factsOf({ kind, name: 'sample', object, reason: 'a test' });
    expect(facts.icon, `${kind} has no icon`).not.toBe('');
    const view = relatedView({ kind, name: 'sample', object, reason: 'a test' });
    expect(view.ref).toMatchObject({ kind, name: 'sample' });
    const page = renderObjectOverview({ target: { kind, name: 'sample', detail: facts.lines.join('\n') } });
    expect(page).toContain(kind);
  });

  it('fetches every kind that has a group, so the tree is never silently empty for one', () => {
    const fetched = new Set<string>(['Crew', ...MEMBER_KINDS, ...NAMESPACE_KINDS, ...CLUSTER_KINDS]);
    expect(Object.keys(KIND_GROUP).filter((k) => !fetched.has(k))).toEqual([]);
  });

  it('keeps no kind in the tree that is not a Kubemoot kind', () => {
    expect(Object.keys(KIND_GROUP).filter((k) => !KINDS.includes(k))).toEqual([]);
  });
});

/** Details with nothing in any group, for a count of zero. */
function detailsWith() {
  return { crew: obj('Crew', 'c', 'n'), agents: [], skills: [], promptModules: [], mcpServers: [], tools: [], related: noRelated(), problems: [] };
}
