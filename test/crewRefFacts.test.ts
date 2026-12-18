import { describe, expect, it } from 'vitest';
import { crewRefName, factsOf } from '../src/crew/kindFacts';
import { obj } from './fakeCluster';

const facts = (kind: string, spec: Record<string, unknown>, status?: Record<string, unknown>) => {
  const object = { ...obj(kind, 'sample', 'n', spec), ...(status ? { status } : {}) };
  return factsOf({ kind, name: 'sample', object, reason: 'a test' });
};

describe('objects that name a crew by crewRef (the 0.99 CRDs)', () => {
  it('names a crew by its name, with its namespace when it gives one, and nothing for a missing or empty name', () => {
    expect(crewRefName({ name: 'judge' })).toBe('judge');
    expect(crewRefName({ name: 'judge', namespace: 'ops' })).toBe('ops/judge');
    expect(crewRefName({ namespace: 'ops' })).toBeUndefined();
    expect(crewRefName('judge')).toBeUndefined();
    expect(crewRefName(undefined)).toBeUndefined();
  });

  it('shows the crew a quality policy asks to judge servers, and whether it answers', () => {
    const f = facts('MCPQualityPolicy', { considering: { enabled: true, crewRef: { name: 'judge' } } }, { conditions: [{ type: 'EvaluatorReachable', status: 'False', reason: 'Refused', message: 'the door refused the operator' }] });
    expect(f.lines).toContain('Evaluator crew: judge');
    expect(f.lines).toContain('Evaluator reachable: False (Refused) the door refused the operator');
    expect(facts('MCPQualityPolicy', {}).lines.join('\n')).not.toContain('Evaluator');
    expect(facts('MCPQualityPolicy', { considering: { agentRef: 'old' } }).lines.join('\n')).not.toContain('old');
  });

  it('shows the crew a catalog and a gateway ask to discover servers', () => {
    expect(facts('MCPCatalog', { type: 'agent', crewRef: { name: 'finder', namespace: 'ops' } }).lines).toContain('Discovery crew: ops/finder');
    expect(facts('MCPGateway', { metaTools: { discovery: { enabled: true, crewRef: { name: 'finder' } } } }).lines).toContain('Discovery crew: finder');
    expect(facts('MCPGateway', {}).lines.join('\n')).not.toContain('Discovery crew');
  });

  it('shows the default scheduling of a crew archetype, and that a crew policy overrides it', () => {
    const f = facts('CrewArchetype', { scheduling: { rules: [{ phase: 'mulling' }, { phase: 'triage' }] } });
    expect(f.lines.find((l) => l.startsWith('Default scheduling'))).toBe("Default scheduling: rules for mulling, triage; a Crew's schedulingPolicyRef overrides it");
    expect(facts('CrewArchetype', {}).lines.join('\n')).not.toContain('Default scheduling');
  });

  it('says on a scheduling policy that it names no crew, and lists the crews that use it', () => {
    const object = obj('CrewSchedulingPolicy', 'p', 'n', { rules: [] });
    const f = factsOf({ kind: 'CrewSchedulingPolicy', name: 'p', object, reason: 'a test', usedBy: ['a', 'b'] });
    expect(f.lines.join('\n')).toContain('names no crew');
    expect(f.lines.at(-1)).toBe('Used by crews: a, b');
    expect(factsOf({ kind: 'CrewSchedulingPolicy', name: 'p', object, reason: 'a test', usedBy: [] }).lines.at(-1)).toBe('Used by crews: none');
  });
});
