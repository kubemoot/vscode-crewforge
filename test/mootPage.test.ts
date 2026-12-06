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

describe('plain words in the Moot and scheduling forms', () => {
  it('defines a Moot on the New Moot form, and asks scheduling needs without the engine words', async () => {
    const { NewMootPage } = await import('../src/moot/newMootPage');
    const { needsForm } = await import('../src/source/needsQuestions');
    const html = await new NewMootPage('lab', async () => ({}), async () => undefined).render();
    expect(html).toContain('A Moot is a shared space in the cluster where crews run and keep their memory.');
    const spec = needsForm({ apiVersion: 'kubemoot.ai/v1alpha1', kind: 'CrewSchedulingPolicy', metadata: { name: 'p' }, spec: { crewRef: 'c', rules: [{ phase: 'synthesis' }] } } as never);
    const text = JSON.stringify(spec);
    expect(text).toContain('Prefer faster models');
    expect(text).not.toContain('qualityBias');
    expect(spec.fields.find((f) => f.key === 'preferFaster')).toMatchObject({ label: 'Prefer faster models' });
  });
});

describe('the Moot form while it works, and the clear panel of one fact', () => {
  it('shows no reason while creating, and ignores a field report that is not JSON', async () => {
    const { NewMootPage } = await import('../src/moot/newMootPage');
    const page = new NewMootPage('lab', async () => ({}), async () => undefined);
    page.field(undefined);
    page.busy = true;
    expect(await page.render()).not.toContain('class="reason"');
  });

  it('says "1 fact" in the clear panel of a memory with one fact', async () => {
    const { renderMemoryPage } = await import('../src/dashboard/memoryPage');
    const parsed = { manifest: { protocolVersion: '', exportedAt: '', skipped: 0 }, facts: [{ topic: 't', key: 'k', value: 'v', agent: '', timestamp: '', thread: '' }] } as never;
    const html = renderMemoryPage({ crew: 'demo', title: 'demo', namespace: 'n', context: 'lab', parsed, clearing: { name: 'demo', typed: '' } });
    expect(html).toContain('deletes all 1 fact permanently');
  });
});
