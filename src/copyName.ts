import { CREW_ACTIONS, MOOT_ACTIONS, SOURCE_ACTIONS } from './actionModel';
import type { CrewNode } from './views/crewTree';
import type { SourceNode } from './views/sourceTree';

type Node = SourceNode | CrewNode;

const NAMES: Record<string, (node: never) => string | undefined> = {
  member: (n: Extract<CrewNode, { kind: 'member' }>) => n.view.ref?.name ?? n.view.missing?.name ?? n.view.label,
  declared: (n: Extract<SourceNode, { kind: 'declared' }>) => n.item.object?.name ?? n.item.label,
  resource: (n: Extract<SourceNode, { kind: 'resource' }>) => n.drift.name,
  run: (n: Extract<SourceNode, { kind: 'run' }>) => n.run.name,
  crew: (n: Extract<CrewNode, { kind: 'crew' }>) => n.crew.name,
  namespace: (n: Extract<CrewNode, { kind: 'namespace' }>) => n.group.moot?.name ?? n.group.namespace,
  source: (n: Extract<SourceNode, { kind: 'source' }>) => n.entry.crewName ?? n.entry.source.label,
};

/** The name a row shows: a leaf's label, an object's or resource's name, a run's, a crew's, a Moot's, or a crew source's. */
export function nameOf(node?: Node): string | undefined {
  return node ? NAMES[node.kind]?.(node as never) : undefined;
}

/** One Copy Name command: its id suffix, its title, and the context values of the rows it is offered on in each view. */
export interface CopyName {
  key: string;
  title: string;
  crews?: string;
  sources?: string;
}

/** The kinds that have their own Copy Name, by the Kubernetes kind and the words a person reads for it. */
export const OBJECT_KINDS: Record<string, string> = {
  Agent: 'Agent',
  PromptModule: 'Prompt',
  Skill: 'Skill',
  Model: 'Model',
  MCPServer: 'MCP Server',
  EmbeddingModel: 'Embedding Model',
  RAGSource: 'RAG Source',
  CrewSchedulingPolicy: 'Policy',
  NotificationSink: 'Notification Sink',
};

const OTHER_KINDS = `(?!(${Object.keys(OBJECT_KINDS).join('|')})$)`;

/** Every Copy Name command: kind-specific titles ("Copy Agent Name"), so the menu says what it copies. */
export const COPY_NAMES: CopyName[] = [
  { key: 'Moot', title: 'Copy Moot Name', crews: MOOT_ACTIONS.rows },
  { key: 'Crew', title: 'Copy Crew Name', crews: CREW_ACTIONS.rows },
  { key: 'Source', title: 'Copy Crew Source Name', sources: SOURCE_ACTIONS.rows },
  ...Object.entries(OBJECT_KINDS).map(([kind, words]) => ({ key: kind, title: `Copy ${words} Name`, crews: `^liveObject(-shared|-missing)?:${kind}$`, sources: `^declared-object:${kind}$` })),
  { key: 'Object', title: 'Copy Object Name', crews: `^liveObject(-shared|-missing)?:${OTHER_KINDS}`, sources: `^(declared-object:${OTHER_KINDS}|resource-)` },
  { key: 'Tool', title: 'Copy Tool Name', crews: '^tool$' },
  { key: 'Scenario', title: 'Copy Scenario Name', crews: '^liveScenario$', sources: '^declared-scenario$' },
  { key: 'Run', title: 'Copy Run Name', crews: '^liveObject-run', sources: '^run$' },
];

export const copyNameId = (c: CopyName): string => `crewforge.copyName.${c.key}`;

/** The Copy Name command of a leaf object's kind: its own when it has one, else Copy Object Name. */
export function copyNameFor(kind: string): CopyName {
  const own = kind in OBJECT_KINDS ? COPY_NAMES.find((c) => c.key === kind) : undefined;
  return own ?? (COPY_NAMES.find((c) => c.key === 'Object') as CopyName);
}
