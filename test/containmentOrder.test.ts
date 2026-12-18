import { describe, expect, it } from 'vitest';
import { CLUSTER_KINDS } from '../src/crew/details';
import { GROUP_ORDER, KIND_GROUP } from '../src/crew/groups';
import { LAYERS } from '../src/prompts/model';
import { archetypesOf, noRelated, type Obj } from '../src/crew/related';
import { FACTS } from '../src/crew/kindFacts';
import { obj } from './fakeCluster';

// Order follows containment everywhere (Jonathan, 2026-12-18): a Moot comes before a Crew, and a Crew before an Agent.
const before = (list: readonly string[], first: string, second: string): void => {
  expect(list, first).toContain(first);
  expect(list, second).toContain(second);
  expect(list.indexOf(first), `${first} before ${second}`).toBeLessThan(list.indexOf(second));
};

describe('containment order: Moot, then Crew, then Agent', () => {
  it('lists Moot archetypes before Crew archetypes in every table of kinds', () => {
    before(CLUSTER_KINDS, 'MootArchetype', 'CrewArchetype');
    before(Object.keys(KIND_GROUP), 'MootArchetype', 'CrewArchetype');
    before(Object.keys(FACTS), 'MootArchetype', 'CrewArchetype');
  });

  it('lists the Moot before the Crew in the kinds a crew shows, and the Moot before the Crew before an Agent in the layers', () => {
    before(CLUSTER_KINDS, 'Moot', 'MootArchetype');
    before(Object.keys(KIND_GROUP), 'Moot', 'Crew');
    before(LAYERS, 'moot', 'crew');
    before(LAYERS, 'crew', 'agent');
    before(LAYERS, 'moot-archetype', 'crew-archetype');
    expect(GROUP_ORDER.length).toBeGreaterThan(0);
  });

  it('shows the Moot archetype before the Crew archetype of a crew', () => {
    const crewObject: Obj = obj('Crew', 'c', 'n', { archetype: { name: 'panel' } });
    const moot = { ...obj('Moot', 'm', '', { archetype: { name: 'commons' } }), status: { namespace: 'n' } };
    const pool = new Map<string, Obj[]>([['Moot', [moot]]]);
    const kinds = archetypesOf({ crew: 'c', crewObject, namespace: 'n', agents: [], skills: [], servers: [], pool, own: () => true, missing: () => 'not found' }).map((r) => r.kind);
    expect(kinds).toEqual(['MootArchetype', 'CrewArchetype']);
    expect(noRelated().archetypes).toEqual([]);
  });
});
