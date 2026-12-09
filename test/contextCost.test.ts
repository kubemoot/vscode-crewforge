import { describe, expect, it } from 'vitest';
import { charsText, contextOf, tokensText } from '../src/crew/contextCost';
import { renderCrewPage } from '../src/dashboard/crewPage';
import type { CrewVitals } from '../src/dashboard/crewVitals';
import { parseCrewList, type CrewSummary } from '../src/k8s/crews';

const full = {
  context: { promptChars: 5200, toolChars: 14000, reportingAgents: 2 },
  agents: [
    { name: 'coordinator', context: { promptChars: 3000, toolChars: 0, tools: 0, models: [{ name: 'qwen3-8b', lastPromptTokens: 910, avgPromptTokens: 880.5, samples: 12 }] } },
    { name: 'tooler', context: { promptChars: 2200, toolChars: 14000, tools: 21, models: [] } },
  ],
};

describe('contextOf', () => {
  it('reads the totals and each reporting agent', () => {
    expect(contextOf(full)).toEqual({
      promptChars: 5200,
      toolChars: 14000,
      reportingAgents: 2,
      agents: [
        { agent: 'coordinator', promptChars: 3000, toolChars: 0, tools: 0, models: [{ name: 'qwen3-8b', lastPromptTokens: 910, avgPromptTokens: 880.5, samples: 12 }] },
        { agent: 'tooler', promptChars: 2200, toolChars: 14000, tools: 21, models: [] },
      ],
    });
  });

  it('leaves out an agent without a report and keeps what a partial report holds', () => {
    const partial = contextOf({ context: { promptChars: 10 }, agents: [{ name: 'a' }, { name: 'b', context: { promptChars: 10, models: [{ name: 'm' }, { lastPromptTokens: 5 }] } }, 'junk', null] });
    expect(partial?.toolChars).toBeUndefined();
    expect(partial?.agents).toEqual([{ agent: 'b', promptChars: 10, toolChars: undefined, tools: undefined, models: [{ name: 'm', lastPromptTokens: undefined, avgPromptTokens: undefined, samples: undefined }] }]);
  });

  it('claims nothing when nothing was reported, and ignores negative or non-numeric figures', () => {
    expect(contextOf(undefined)).toBeUndefined();
    expect(contextOf({ agents: [{ name: 'a' }] })).toBeUndefined();
    expect(contextOf({ context: { promptChars: -1, toolChars: 'x' }, agents: 'no' })).toBeUndefined();
  });

  it('is read by parseCrewList from the Crew status only', () => {
    const body = JSON.stringify({ items: [{ metadata: { name: 'c', namespace: 'n' }, status: full }, { metadata: { name: 'd', namespace: 'n' }, status: {} }] });
    const [c, d] = parseCrewList(body);
    expect(c.context?.agents).toHaveLength(2);
    expect(d.context).toBeUndefined();
  });
});

describe('figures', () => {
  it('formats counts and says "no report yet" for a missing one, never zero', () => {
    expect(charsText(14000)).toBe('14,000 chars');
    expect(charsText(0)).toBe('0 chars');
    expect(charsText(undefined)).toBe('no report yet');
    expect(tokensText(undefined)).toBe('no report yet');
  });
});

function vitals(crew: Partial<CrewSummary>): CrewVitals {
  const summary: CrewSummary = { name: 'demo', namespace: 'crew-demo', ready: true, phase: 'Ready', agents: 3, ...crew };
  return {
    name: 'demo', title: 'demo', context: 'lab', agents: ['coordinator', 'tooler', 'quiet'].map((name) => ({ name, capabilities: [], ready: true, promptRefs: [], object: { apiVersion: 'kubemoot.ai/v1alpha1', kind: 'Agent', metadata: { name } } })),
    agentsFrom: 'live', models: [], contents: [], contentsFrom: 'live', deployment: { namespace: 'crew-demo', crew: summary, channel: 'helm', release: 'demo', linked: true },
    conversations: { total: 0, turns: 0, errors: [] }, fitnessRunning: false,
  } as unknown as CrewVitals;
}

describe('the Context cost section', () => {
  it('shows the totals, each agent, and each model with last and average tokens', () => {
    const html = renderCrewPage(vitals({ context: contextOf(full) }));
    for (const text of ['Context cost', '5,200 chars', '14,000 chars', '2 of 3 agents reporting', 'coordinator', 'qwen3-8b', '910', '880.5 over 12 calls', '>21<', 'No report yet from quiet.']) expect(html).toContain(text);
  });

  it('says "no report yet" for the figures a partial report leaves out', () => {
    const html = renderCrewPage(vitals({ context: contextOf({ agents: [{ name: 'tooler', context: { promptChars: 7 } }] }) }));
    expect(html).toContain('7 chars');
    expect(html).toContain('no report yet');
    expect(html).toContain('no model report yet');
    expect(html).not.toMatch(/\d calls/);
  });

  it('shows the average of a model with one call, equal to its last, with "over 1 call"', () => {
    const html = renderCrewPage(vitals({ context: contextOf({ agents: [{ name: 'a', context: { models: [{ name: 'gpt-oss-20b', lastPromptTokens: 4300, avgPromptTokens: 4300, samples: 1 }] } }] }) }));
    expect(html).toContain('4,300 over 1 call<');
    expect(html).not.toContain('1 calls');
  });

  it('takes "N of M agents reporting" from the operator, and shows none without its count', () => {
    expect(renderCrewPage(vitals({ context: contextOf({ context: { reportingAgents: 1 }, agents: [] }) }))).toContain('1 of 3 agents reporting');
    expect(renderCrewPage(vitals({ context: contextOf({ context: { promptChars: 5 }, agents: [] }) }))).not.toContain('agents reporting');
  });

  it('says "No report yet." when no agent reported, and is absent for an undeployed crew', () => {
    expect(renderCrewPage(vitals({}))).toContain('No report yet.');
    const undeployed = { ...vitals({}), deployment: undefined } as CrewVitals;
    expect(renderCrewPage(undeployed)).not.toContain('Context cost');
  });
});
