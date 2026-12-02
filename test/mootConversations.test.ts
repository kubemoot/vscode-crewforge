import { describe, expect, it } from 'vitest';
import { listMootConversations, parseMootConversations } from '../src/discussion/mootConversations';
import { KubeError } from '../src/k8s/request';
import { PathTransport } from './mootClient';

const body = JSON.stringify({
  conversations: [
    { conversationId: 'c-1', question: 'Which nodes?', startedAt: '2026-12-01T10:00:00Z', lastTurnAt: '2026-12-01T10:05:00Z', turns: 2, crews: ['lab-ops', 'net-ops', '', 7], owner: 'x' },
    { conversationId: 'c-2', turns: 'many' },
    { conversationId: '' },
    { question: 'no id' },
    null,
  ],
});

describe('parseMootConversations', () => {
  it('reads the conversations, with the crews that answered each, and leaves out what is not one', () => {
    expect(parseMootConversations(body)).toEqual([
      { conversationId: 'c-1', question: 'Which nodes?', startedAt: '2026-12-01T10:00:00Z', lastTurnAt: '2026-12-01T10:05:00Z', turns: 2, crews: ['lab-ops', 'net-ops'] },
      { conversationId: 'c-2', startedAt: '', lastTurnAt: '', turns: 0, crews: [] },
    ]);
    expect(parseMootConversations('{}')).toEqual([]);
    expect(parseMootConversations('{"conversations":3}')).toEqual([]);
  });
});

describe('listMootConversations', () => {
  it("asks the Moot door for the caller's conversations", async () => {
    const api = new PathTransport({ '/api/v1/conversations?limit=50': body });
    expect(await listMootConversations(api, 50)).toHaveLength(2);
    expect(api.calls).toEqual(['GET /api/v1/conversations?limit=50']);
  });

  it('is undefined when the door cannot say: a crew door with no such list, a refusal, an answer that is not JSON', async () => {
    expect(await listMootConversations(new PathTransport())).toBeUndefined();
    expect(await listMootConversations(new PathTransport({ '/api/v1/conversations': new KubeError('no', 401) }))).toBeUndefined();
    expect(await listMootConversations(new PathTransport({ '/api/v1/conversations': 'not json' }))).toBeUndefined();
  });
});
