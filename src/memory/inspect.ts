import type { KubeTransport } from '../k8s/request';
import { groupByTopic, type MemoryFact, type ParsedExport, type TopicGroup } from './ompi';
import { FACT_NAME, type MemoryScope } from './relay';

/** The open memory interchange format version CrewForge imports: the one the operator and kmctl speak. */
export const SUPPORTED_PROTOCOL = '0.6';

/** What narrows the list of facts: text anywhere in the fact, one topic, one agent. An empty one narrows nothing. */
export interface FactFilter {
  search: string;
  topic: string;
  agent: string;
}

/** The facts that match, in topic and key order. */
export function filterFacts(facts: MemoryFact[], filter: FactFilter): TopicGroup[] {
  const needle = filter.search.trim().toLowerCase();
  const matches = (f: MemoryFact): boolean => {
    if (filter.topic && f.topic !== filter.topic) return false;
    if (filter.agent && f.learnedBy !== filter.agent) return false;
    return !needle || [f.topic, f.key, f.value, f.learnedBy].some((text) => text.toLowerCase().includes(needle));
  };
  return groupByTopic(facts.filter(matches));
}

/** The distinct topics and agents of the facts, for the filters; an unknown writer is left out. */
export function filterChoices(facts: MemoryFact[]): { topics: string[]; agents: string[] } {
  const sorted = (values: string[]) => [...new Set(values.filter(Boolean))].sort((a, b) => a.localeCompare(b));
  return { topics: sorted(facts.map((f) => f.topic)), agents: sorted(facts.map((f) => f.learnedBy)) };
}

/** Which fact a button names: carried in the button as JSON. */
export function factArg(f: Pick<MemoryFact, 'topic' | 'key'>): string {
  return JSON.stringify([f.topic, f.key]);
}

/** The fact a button's argument names, or undefined when it is not one. */
export function factOf(arg: string | undefined, facts: MemoryFact[]): MemoryFact | undefined {
  try {
    const [topic, key] = JSON.parse(arg ?? '') as unknown[];
    return facts.find((f) => f.topic === topic && f.key === key);
  } catch {
    return undefined;
  }
}

/** Why a fact cannot be changed here, or undefined: the operator takes only topics and keys of letters, digits, dots, hyphens and underscores. */
export function unchangeable(f: MemoryFact): string | undefined {
  return FACT_NAME.test(f.topic) && FACT_NAME.test(f.key) ? undefined : 'its topic or key is not one the operator can change';
}

/** What a fact is called in a sentence. */
export function factName(f: Pick<MemoryFact, 'topic' | 'key'>): string {
  return `${f.topic}/${f.key}`;
}

/** The import's protocol problem, or undefined when CrewForge imports the export's version (the same major and minor). */
export function protocolProblem(version: string): string | undefined {
  const [major, minor] = version.split('.');
  const [wantMajor, wantMinor] = SUPPORTED_PROTOCOL.split('.');
  if (!version) return `The export names no open memory interchange format version. CrewForge imports version ${SUPPORTED_PROTOCOL}.`;
  if (major === wantMajor && minor === wantMinor) return undefined;
  return `The export is in version ${version} of the open memory interchange format; CrewForge imports version ${SUPPORTED_PROTOCOL}.`;
}

/** What an export holds, in a line: its facts and topics. */
export function exportSummary(parsed: ParsedExport): string {
  const topics = groupByTopic(parsed.facts).map((g) => `${g.topic || '(no topic)'} (${g.facts.length})`);
  const count = `${parsed.facts.length} ${parsed.facts.length === 1 ? 'fact' : 'facts'}`;
  return topics.length ? `${count} in ${topics.join(', ')}` : count;
}

/**
 * Whether the caller may change the memory, as the cluster itself answers: update on the Crew in its namespace, or on the
 * Moot (cluster scoped, by its own name) for the Moot's memory. Undefined when the cluster does not answer or the Moot's name
 * is not known, so a page never greys a button on a guess.
 */
export async function mayChange(api: KubeTransport, namespace: string, crew: string, scope: MemoryScope, mootName?: string): Promise<boolean | undefined> {
  if (scope === 'moot' && !mootName) return undefined;
  const target = scope === 'moot' ? { resource: 'moots', name: mootName } : { resource: 'crews', namespace, name: crew };
  const review = {
    apiVersion: 'authorization.k8s.io/v1',
    kind: 'SelfSubjectAccessReview',
    spec: { resourceAttributes: { verb: 'update', group: 'kubemoot.ai', ...target } },
  };
  try {
    const answer = JSON.parse(await api.request('POST', '/apis/authorization.k8s.io/v1/selfsubjectaccessreviews', review)) as { status?: { allowed?: boolean } };
    return typeof answer.status?.allowed === 'boolean' ? answer.status.allowed : undefined;
  } catch {
    return undefined;
  }
}
