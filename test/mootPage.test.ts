import { describe, expect, it } from 'vitest';

describe('a Moot being deleted or deleted', () => {
  it('reads Deleting while the cluster still holds it, and says it was deleted once it is gone', async () => {
    const { renderMootPage } = await import('../src/dashboard/mootPage');
    const base = { name: 'team-a', crews: [], context: 'lab', events: [] };
    const deleting = renderMootPage({ ...base, object: { metadata: { name: 'team-a', deletionTimestamp: '2026-12-05T00:00:00Z' } } as never });
    expect(deleting).toContain('Deleting');
    const gone = renderMootPage({ ...base, gone: true });
    expect(gone).toContain('Deleted');
    expect(gone).toContain('was deleted from lab');
    expect(gone).not.toContain('data-action="edit"');
  });
});

describe('the door address on a Moot page', () => {
  it('is text with a Copy button, never a link', async () => {
    const { renderMootOverview } = await import('../src/dashboard/mootPage');
    const html = renderMootOverview({ name: 'team-a', crews: [], context: 'lab', events: [], summary: { name: 'team-a', namespace: 'team-a', ready: true, doorAddress: 'http://moot-door.team-a.svc' } as never });
    expect(html).toContain('http://moot-door.team-a.svc');
    expect(html).toContain('data-action="copyDoor"');
    expect(html).not.toMatch(/<a /);
  });
});
