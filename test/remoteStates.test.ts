import { describe, expect, it } from 'vitest';
import { mergeStatuses, readConversationStates, type ConversationStatus } from '../src/discussion/remoteState';
import { FakeTransport } from './fakes';

const status = (state: ConversationStatus['state'], ...questions: string[]): ConversationStatus => ({ conversationId: 'c', state, turns: questions.map((question) => ({ question, state })) });

describe('mergeStatuses', () => {
  it('says nothing when no crew could say, and passes one crew\'s answer on as it is', () => {
    expect(mergeStatuses([])).toBeUndefined();
    expect(mergeStatuses([undefined, undefined])).toBeUndefined();
    const one = status('paused', 'a');
    expect(mergeStatuses([undefined, one])).toBe(one);
  });

  it('shows the most active state of the crews, with every turn', () => {
    expect(mergeStatuses([status('finished', 'a'), status('running', 'b')])).toMatchObject({ state: 'running', turns: [{ question: 'a' }, { question: 'b' }] });
    expect(mergeStatuses([status('stopped'), status('queued')])?.state).toBe('queued');
    expect(mergeStatuses([status('finished'), status('stopped')])?.state).toBe('stopped');
    expect(mergeStatuses([status('paused'), status('running')])?.state).toBe('running');
  });
});

describe('readConversationStates', () => {
  it('reads each crew and merges, leaving out a crew that has no such conversation', async () => {
    const t = new FakeTransport();
    t.states.c = status('running', 'q');
    expect(await readConversationStates(t, 'ns', ['a', 'b'], 'c')).toMatchObject({ state: 'running', turns: [{}, {}] });
    expect(t.stateReads).toEqual(['/api/v1/discussions/a/c/state', '/api/v1/discussions/b/c/state']);
    expect(await readConversationStates(new FakeTransport(), 'ns', ['a'], 'missing')).toBeUndefined();
  });
});
