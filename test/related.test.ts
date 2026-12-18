import { describe, expect, it } from 'vitest';
import {
  CATALOG_REASON,
  archetypeNameOf,
  archetypesOf,
  fitnessOf,
  liveOwn,
  mcpInfraOf,
  modelsOf,
  noRelated,
  notificationsOf,
  operatorOf,
  ownerOf,
  policiesOf,
  ragOf,
  schedulingResolvedMessage,
  recruitmentsOf,
  relatedOf,
  type Obj,
  type RelationInput,
} from '../src/crew/related';
import { namesOf } from '../src/crew/values';
import { obj } from './fakeCluster';

const NS = 'team-a';
const RELEASE = { 'app.kubernetes.io/instance': 'lab' };
const crew = obj('Crew', 'lab-ops', NS, {}, RELEASE);

function input(objects: Obj[], over: Partial<RelationInput> = {}): RelationInput {
  const pool = new Map<string, Obj[]>();
  for (const o of objects) pool.set(o.kind, [...(pool.get(o.kind) ?? []), o]);
  return { crew: 'lab-ops', namespace: NS, agents: [], skills: [], servers: [], pool, own: liveOwn(crew), missing: () => 'not found', ...over };
}

const summary = (items: { kind: string; name: string; sharedBy?: string; reason: string; object?: unknown }[]) => items.map((r) => `${r.kind}/${r.name}|${r.sharedBy ?? 'own'}|${r.reason}|${r.object ? 'found' : 'missing'}`);

describe('who owns an object', () => {
  it('is the crew for its label or its release, never for an object a controller owns', () => {
    const own = liveOwn(crew);
    expect(own(obj('Model', 'a', NS, {}, { 'kubemoot.ai/crew': 'lab-ops' }))).toBe(true);
    expect(own(obj('Model', 'b', NS, {}, RELEASE))).toBe(true);
    expect(own(obj('Model', 'c', NS, {}, { 'kubemoot.ai/crew': 'other' }))).toBe(false);
    const owned = obj('RAGSource', 'resume', NS, {}, RELEASE);
    owned.metadata.ownerReferences = [{ kind: 'Agent' }];
    expect(own(owned)).toBe(false);
    expect(liveOwn(obj('Crew', 'plain', NS))(obj('Model', 'b', NS, {}, RELEASE))).toBe(false);
  });

  it('names the owner of a shared object: its crew, its release, its namespace, or the cluster', () => {
    expect(ownerOf(obj('Model', 'a', NS, {}, { 'kubemoot.ai/crew': 'other' }))).toBe('crew other');
    expect(ownerOf(obj('Model', 'a', NS, {}, { 'app.kubernetes.io/instance': 'x' }))).toBe('release x');
    expect(ownerOf(obj('ModelServer', 'p', 'kubemoot'))).toBe('kubemoot');
    expect(ownerOf({ apiVersion: 'kubemoot.ai/v1alpha1', kind: 'MootArchetype', metadata: { name: 'consent-3' } })).toBe('the cluster');
  });

  it('reads the names of a reference list and skips anything else', () => {
    expect(namesOf([{ name: 'a' }, { name: '' }, {}, null, { name: 3 }])).toEqual(['a']);
    expect(namesOf('nope')).toEqual([]);
  });
});

describe('Models', () => {
  it('lists every Model in the namespace, own or shared, then the model servers they run on, from the namespace before the system namespace', () => {
    const items = modelsOf(
      input([
        obj('Model', 'mine', NS, { serverRef: 'local' }, RELEASE),
        obj('Model', 'theirs', NS, { serverRef: 'ollama' }, { 'kubemoot.ai/crew': 'other' }),
        obj('Model', 'elsewhere', 'team-b', { serverRef: 'x' }),
        obj('Model', 'bare', NS, {}, RELEASE),
        obj('ModelServer', 'local', NS, {}, RELEASE),
        obj('ModelServer', 'ollama', 'kubemoot'),
        obj('ModelServer', 'ollama', 'other-ns'),
      ]),
    );
    expect(summary(items)).toEqual([
      'Model/bare|own|declared for this crew|found',
      'Model/mine|own|declared for this crew|found',
      'Model/theirs|crew other|in the Moot, so the scheduler may bind it|found',
      'ModelServer/local|own|a Model runs on it|found',
      'ModelServer/ollama|kubemoot|a Model runs on it|found',
    ]);
  });

  it("lists the model servers of the crew's namespace, then the system namespace, when the namespace has no Models: the crew selects from the catalog", () => {
    const items = modelsOf(
      input([
        obj('Model', 'elsewhere', 'team-b', { serverRef: 'x' }),
        obj('ModelServer', 'vllm-gpu', 'kubemoot'),
        obj('ModelServer', 'ollama-gpu', 'kubemoot'),
        obj('ModelServer', 'local', NS, {}, RELEASE),
        obj('ModelServer', 'stray', 'other-ns'),
      ]),
    );
    expect(summary(items)).toEqual([
      `ModelServer/local|own|${CATALOG_REASON}|found`,
      `ModelServer/ollama-gpu|kubemoot|${CATALOG_REASON}|found`,
      `ModelServer/vllm-gpu|kubemoot|${CATALOG_REASON}|found`,
    ]);
  });

  it('lists each catalog model server once for a crew in the system namespace, and nothing when none was read', () => {
    const servers = [obj('ModelServer', 'ollama-gpu', 'kubemoot')];
    expect(summary(modelsOf(input(servers, { namespace: 'kubemoot' })))).toEqual([`ModelServer/ollama-gpu|kubemoot|${CATALOG_REASON}|found`]);
    expect(modelsOf(input([]))).toEqual([]);
  });

  it('keeps a model server no namespace has as missing and shared with the cluster, saying why', () => {
    const items = modelsOf(input([obj('Model', 'm', NS, { serverRef: 'gone' }, RELEASE)], { missing: (k) => `${k} cannot be read` }));
    expect(summary(items).at(-1)).toBe('ModelServer/gone|the cluster|a Model runs on it; ModelServer cannot be read|missing');
  });
});

describe('RAG sources', () => {
  it('lists what agents name, then what they were matched to, then what skills name, then the crew own, then their embedding models', () => {
    const agent = obj('Agent', 'k8s', NS, { ragSources: [{ name: 'docs' }] });
    agent.status = { autoDiscoveredRAGSources: [{ name: 'auto' }, { name: 'docs' }] };
    const skill = obj('Skill', 'runbook', NS, { ragSources: [{ name: 'skill-docs' }, { name: 'auto' }] });
    const items = ragOf(
      input(
        [
          obj('RAGSource', 'docs', NS, { embeddingModelRef: 'nomic' }, RELEASE),
          obj('RAGSource', 'auto', NS, { embeddingModelRef: 'nomic' }),
          obj('RAGSource', 'own-only', NS, {}, RELEASE),
          obj('RAGSource', 'stranger', NS, {}),
          obj('EmbeddingModel', 'nomic', NS, {}, RELEASE),
          obj('EmbeddingModel', 'spare', NS, {}, RELEASE),
        ],
        { agents: [agent], skills: [skill] },
      ),
    );
    expect(summary(items)).toEqual([
      'RAGSource/auto|team-a|matched to k8s by its keywords|found',
      'RAGSource/docs|own|named by k8s|found',
      'RAGSource/own-only|own|declared for this crew|found',
      'RAGSource/skill-docs|own|named by skill runbook; not found|missing',
      'EmbeddingModel/nomic|own|a RAG source embeds with it|found',
      'EmbeddingModel/spare|own|declared for this crew|found',
    ]);
  });
});

describe('MCP infrastructure', () => {
  it("lists the namespace's gateways (the first is the agents'), the policies and catalogs they name, and reports on the crew's servers", () => {
    const items = mcpInfraOf(
      input(
        [
          obj('MCPGateway', 'b-gw', NS, { catalogRefs: ['cat'], qualityPolicyRef: 'q' }),
          obj('MCPGateway', 'a-gw', NS, { qualityPolicyRef: 'q' }, RELEASE),
          obj('MCPGateway', 'far', 'team-b', {}),
          obj('MCPCatalog', 'cat', NS, { qualityPolicyRef: 'cat-q' }),
          obj('MCPQualityPolicy', 'q', NS, {}, RELEASE),
          obj('MCPServerReport', 'r-kube', NS, { serverName: 'kubernetes' }),
          obj('MCPServerReport', 'r-other', NS, { serverName: 'other' }),
        ],
        { servers: ['kubernetes'] },
      ),
    );
    expect(summary(items)).toEqual([
      "MCPGateway/a-gw|own|the agents' gateway|found",
      'MCPGateway/b-gw|team-a|another gateway in the Moot|found',
      'MCPQualityPolicy/cat-q|own|a gateway or catalog applies it; not found|missing',
      'MCPQualityPolicy/q|own|a gateway or catalog applies it|found',
      'MCPCatalog/cat|team-a|a gateway reads it|found',
      'MCPServerReport/r-kube|team-a|reports on a server the crew uses|found',
    ]);
  });

  it('is empty without gateways or reports', () => {
    expect(mcpInfraOf(input([]))).toEqual([]);
  });
});

describe('policies, notifications, fitness, and the operator', () => {
  it('lists the policy the crew names in schedulingPolicyRef, with the crews that name it; a policy names no crew', () => {
    const named = { ...crew, spec: { schedulingPolicyRef: 'sched' } };
    const sibling = obj('Crew', 'lab-two', NS, { schedulingPolicyRef: 'sched' });
    const stranger = obj('Crew', 'lab-three', NS, { schedulingPolicyRef: 'other' });
    const items = policiesOf(
      input(
        [
          obj('CrewSchedulingPolicy', 'sched', NS, {}),
          obj('CrewSchedulingPolicy', 'other', NS, {}),
          obj('Crew', 'lab-ops', NS, { schedulingPolicyRef: 'sched' }),
          sibling,
          stranger,
        ],
        { crewObject: named },
      ),
    );
    expect(summary(items)).toEqual(['CrewSchedulingPolicy/sched|own|this crew names it in spec.schedulingPolicyRef|found']);
    expect(items[0].usedBy).toEqual(['lab-ops', 'lab-two']);
    expect(policiesOf(input([]))).toEqual([]);
  });

  it('keeps a policy the crew names but no policy answers to as missing, with the operator message', () => {
    const named = { ...crew, spec: { schedulingPolicyRef: 'gone' }, status: { conditions: [{ type: 'SchedulingPolicyResolved', status: 'False', message: 'no policy gone; the default applies' }] } };
    expect(summary(policiesOf(input([obj('CrewSchedulingPolicy', 'sched', NS, {})], { crewObject: named })))).toEqual(['CrewSchedulingPolicy/gone|own|this crew names it in spec.schedulingPolicyRef; no policy gone; the default applies; not found|missing']);
    expect(schedulingResolvedMessage(named)).toBe('no policy gone; the default applies');
    expect(schedulingResolvedMessage(undefined)).toBeUndefined();
  });

  it('names an archetype from the status the operator wrote, else from the spec', () => {
    expect(archetypeNameOf(obj('Crew', 'c', NS, { archetype: { name: 'panel' } }))).toBe('panel');
    expect(archetypeNameOf({ ...obj('Crew', 'c', NS, { archetype: { name: 'panel' } }), status: { archetype: 'ring' } })).toBe('ring');
    expect(archetypeNameOf({ ...obj('Moot', 'm', ''), status: { archetype: '' } })).toBeUndefined();
  });

  it("lists the MootArchetype of the Crew's Moot, then the CrewArchetype the Crew runs on (order follows containment), each missing when it is not installed", () => {
    const crewObject = obj('Crew', 'lab-ops', NS, { archetype: { name: 'panel' } });
    const moot = { ...obj('Moot', 'team', '', { archetype: { name: 'commons' } }), status: { namespace: NS } };
    const panel: Obj = { apiVersion: 'kubemoot.ai/v1alpha1', kind: 'CrewArchetype', metadata: { name: 'panel' } };
    expect(summary(archetypesOf(input([moot, panel], { crewObject })))).toEqual(["MootArchetype/commons|the cluster|the crew's Moot runs on it; not found|missing", 'CrewArchetype/panel|the cluster|the crew runs on it|found']);
    expect(archetypesOf(input([], { crewObject: obj('Crew', 'lab-ops', NS, {}) }))).toEqual([]);
    expect(archetypesOf(input([moot]))).toHaveLength(1);
  });

  it('lists the Recruitments the crew asked for or that formed it, and not another crew\'s', () => {
    const items = recruitmentsOf(
      input([
        obj('Recruitment', 'lab-ops-r1', NS, { crew: 'lab-ops' }),
        { ...obj('Recruitment', 'sub-r2', NS, { crew: 'other' }), status: { crew: 'lab-ops' } },
        obj('Recruitment', 'other-r3', NS, { crew: 'other' }),
        obj('Recruitment', 'lab-ops-elsewhere', 'elsewhere', { crew: 'lab-ops' }),
      ]),
    );
    expect(summary(items)).toEqual(['Recruitment/lab-ops-r1|own|the crew asked for help|found', 'Recruitment/sub-r2|own|it formed this crew|found']);
  });

  it("lists the operator's side of a crew: its Moot, the bus access for its Moot, and its defaults", () => {
    const moot = { ...obj('Moot', 'team', ''), status: { namespace: NS } };
    const items = operatorOf(input([obj('KubemootConfig', 'default', ''), moot, obj('BusAccess', 'ba-1', '', { namespace: NS }), obj('BusAccess', 'ba-2', '', { namespace: 'elsewhere' })]));
    expect(summary(items)).toEqual(['Moot/team|the Kubemoot operator|the Moot the crew runs in|found', 'BusAccess/ba-1|the Kubemoot operator|a grant of access to the bus of the Moot the crew runs in|found', 'KubemootConfig/default|the Kubemoot operator|the defaults every crew runs with|found']);
  });

  it('lists sinks that fire for the crew: no agent filter, a filter naming its agent, or its own', () => {
    const items = notificationsOf(
      input(
        [
          obj('NotificationSink', 'all', NS, { webhook: {} }),
          obj('NotificationSink', 'mine', NS, { agents: ['k8s'] }),
          obj('NotificationSink', 'theirs', NS, { agents: ['elsewhere'] }),
          obj('NotificationSink', 'own-filtered', NS, { agents: ['elsewhere'] }, RELEASE),
          obj('NotificationSink', 'far', 'team-b', {}),
        ],
        { agents: [obj('Agent', 'k8s', NS)] },
      ),
    );
    expect(summary(items)).toEqual([
      'NotificationSink/all|team-a|fires for every agent in the Moot|found',
      'NotificationSink/mine|team-a|fires for agents of this crew|found',
      'NotificationSink/own-filtered|own|declared for this crew; its filter names other agents|found',
    ]);
  });

  it("lists the crew's suites and its own runs, leaving the runs a suite made to the suite", () => {
    const made = obj('CrewFitness', 'suite-run-1', NS, { crewRef: 'lab-ops' });
    made.metadata.ownerReferences = [{ kind: 'CrewFitnessSuite' }];
    const labeled = obj('CrewFitness', 'suite-run-2', NS, { crewRef: 'lab-ops' }, { 'kubemoot.ai/fitness-suite': 'smoke' });
    const items = fitnessOf(input([obj('CrewFitnessSuite', 'smoke', NS, { crewRef: 'lab-ops' }), obj('CrewFitness', 'one-off', NS, { crewRef: 'lab-ops' }), made, labeled, obj('CrewFitness', 'other', NS, { crewRef: 'x' })]));
    expect(summary(items)).toEqual(['CrewFitness/one-off|own|its crewRef names this crew|found', 'CrewFitnessSuite/smoke|own|its crewRef names this crew|found']);
  });

  it("lists the operator's KubemootConfig as shared", () => {
    const items = operatorOf(input([{ apiVersion: 'kubemoot.ai/v1alpha1', kind: 'KubemootConfig', metadata: { name: 'default' } }]));
    expect(summary(items)).toEqual(['KubemootConfig/default|the Kubemoot operator|the defaults every crew runs with|found']);
  });

  it('gathers every group, and has an empty set of groups', () => {
    expect(Object.keys(relatedOf(input([])))).toEqual(Object.keys(noRelated()));
    expect(Object.values(noRelated()).every((g) => g.length === 0)).toBe(true);
  });
});
