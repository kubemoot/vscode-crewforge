import { describe, expect, it } from 'vitest';
import { differsDetail, stateWords } from '../src/loop/state';

const deployment = (drift: unknown[]) => ({ kind: 'changed', deployment: { kind: 'deployment', deployment: { namespace: 'team-a' }, drift } }) as never;

describe('a source that differs from its deployment', () => {
  it('says "Differs from <Moot>" only for a deployed crew, and plain words for the other states', () => {
    expect(stateWords(deployment([]))).toBe('Differs from team-a');
    expect(stateWords({ kind: 'not-deployed' })).toBe('Not deployed');
    expect(stateWords({ kind: 'in-sync', deployment: {} as never })).toBe('Deployed');
    expect(differsDetail({ kind: 'not-deployed' })).toBeUndefined();
  });

  it('names what differs in one line: the first objects and fields, and how many more', () => {
    const d = (kind: string, name: string, state: string, paths: string[]) => ({ kind, name, state, paths });
    expect(differsDetail(deployment([d('Agent', 'a', 'changed', ['spec.model']), d('Crew', 'c', 'in-sync', []), d('Skill', 's', 'missing', [])]))).toBe('Agent a: spec.model; Skill s is missing');
    const many = ['a', 'b', 'c', 'd', 'e'].map((n) => d('Agent', n, 'changed', ['spec.x']));
    expect(differsDetail(deployment(many))).toBe('Agent a: spec.x; Agent b: spec.x; Agent c: spec.x; and 2 more');
    expect(differsDetail({ kind: 'changed', deployment: { drift: undefined } } as never)).toBe('');
  });
});
