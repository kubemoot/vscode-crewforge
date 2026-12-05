import { describe, expect, it } from 'vitest';
import { differsDetail, stateFrom, stateWords } from '../src/loop/state';
import { chartVersionBanner } from '../src/source/normalize';

const node = (namespace: string, drift: unknown[] = [], version?: string, deployed?: string) =>
  ({
    kind: 'deployment',
    entry: { chart: version ? { version } : undefined },
    deployment: { namespace, crew: { labels: deployed ? { 'helm.sh/chart': `oguide-${deployed}` } : {} } },
    drift,
  }) as never;
const d = (kind: string, name: string, state: string, paths: string[] = []) => ({ kind, name, state, paths });

describe('a source row says where the crew is deployed, in Moot words', () => {
  it('says Not deployed, Deployed to Moot X, and Deployed to N Moots, each with ", edited" when the source differs', () => {
    expect(stateWords({ kind: 'not-deployed' })).toBe('Not deployed');
    expect(stateWords({ kind: 'unknown', reason: 'x' })).toBe('Unknown');
    expect(stateWords(stateFrom([node('oguide')]))).toBe('Deployed to Moot oguide');
    expect(stateWords(stateFrom([node('oguide'), node('test-a-new-moot')]))).toBe('Deployed to 2 Moots');
    expect(stateWords(stateFrom([node('oguide', [d('Crew', 'c', 'changed', ['spec.x'])])]))).toBe('Deployed to Moot oguide, edited');
    expect(stateWords(stateFrom([node('a', [d('Crew', 'c', 'changed')]), node('b')]))).toBe('Deployed to 2 Moots, edited');
    expect(stateWords({ kind: 'in-sync', deployment: node('ns') })).toBe('Deployed to Moot ns');
  });

  it('names what differs in the tooltip: how many objects, from which Moot, and of which kinds', () => {
    expect(differsDetail({ kind: 'not-deployed' })).toBeUndefined();
    const three = [d('Crew', 'c', 'changed'), d('PromptModule', 'a', 'changed'), d('PromptModule', 'b', 'missing'), d('Skill', 's', 'in-sync')];
    expect(differsDetail(stateFrom([node('oguide', three)]))).toBe('3 objects differ from what runs in Moot oguide: Crew, 2 PromptModules');
    expect(differsDetail(stateFrom([node('oguide', [d('Crew', 'c', 'changed')])]))).toBe('1 object differs from what runs in Moot oguide: Crew');
    expect(differsDetail({ kind: 'changed', deployment: { deployment: { namespace: 'x' }, drift: undefined } } as never)).toBe('');
  });
});

describe('the chart version is a difference only when the source holds a real one', () => {
  it('ignores the 0.0.0 that git holds against any deployed version, and shows 1.2.0 against 1.3.0', () => {
    expect(chartVersionBanner('0.0.0', '0.6.0-rc.1_e2d8d2267ad8')).toBeUndefined();
    expect(chartVersionBanner('1.2.0', '1.3.0')).toBe('Chart version differs: source 1.2.0, deployed 1.3.0');
    expect(stateFrom([node('oguide', [], '0.0.0', '0.6.0-rc.1')]).kind).toBe('in-sync');
    const edited = stateFrom([node('oguide', [], '1.2.0', '1.3.0')]);
    expect(edited.kind).toBe('changed');
    expect(differsDetail(edited)).toBe('Chart version differs: source 1.2.0, deployed 1.3.0');
  });

  it('puts both reasons in the tooltip when the version and objects differ', () => {
    const both = stateFrom([node('oguide', [d('Crew', 'c', 'changed')], '1.2.0', '1.3.0')]);
    expect(differsDetail(both)).toBe('Chart version differs: source 1.2.0, deployed 1.3.0. 1 object differs from what runs in Moot oguide: Crew');
  });
});
