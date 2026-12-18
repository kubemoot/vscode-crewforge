import { describe, expect, it } from 'vitest';
import { catalogOf, chunkingText, contextLength, factsOf, gatewayPort, hostOf, indexes, modelCapabilities, modelSize } from '../src/crew/kindFacts';
import type { Obj, Related } from '../src/crew/related';
import { obj } from './fakeCluster';

const NS = 'team-a';
const related = (o: Obj, over: Partial<Related> = {}): Related => ({ kind: o.kind, name: o.metadata.name, namespace: NS, object: o, reason: 'test', ...over });
const withStatus = (o: Obj, status: Record<string, unknown>): Obj => ({ ...o, status });

describe('Model facts', () => {
  it('give a crew-local Model its size from the size label or its parameters, and its abilities from labels and spec', () => {
    const model = withStatus(
      obj('Model', 'qwen-8b', NS, { model: 'qwen3:8b', serverRef: 'ollama', acceleratorMemoryMiB: 5120, parameters: '8B', capabilities: ['vision', 'tool-calling'] }, { contextWindow: '40960', 'capability/tool-calling': 'true', 'capability/reasoning': 'true', 'capability/off': 'false' }),
      { ready: true, state: 'Available' },
    );
    const facts = factsOf(related(model));
    expect(facts.description).toBe('qwen3:8b · small · 40960 context');
    expect(facts.lines).toEqual(['Model: qwen3:8b', 'Server: ollama', 'Parameters: 8B', 'Size: small', 'Capabilities: reasoning, tool-calling, vision', 'Context length: 40960', 'Accelerator memory (MiB): 5120', 'State: Available']);
    expect(facts).toMatchObject({ icon: 'chip', ready: true });
    expect(modelSize(obj('Model', 'm', NS, { parameters: '32B' }, { 'kubemoot.ai/size': 'medium' }))).toBe('medium');
    expect(modelSize(obj('Model', 'm', NS, { parameters: '32B' }))).toBe('large');
    expect(modelSize(obj('Model', 'm', NS, { parameters: 'lots' }))).toBeUndefined();
  });

  it('show the deprecated vramMib of a Model that has no acceleratorMemoryMiB, and prefer the new name', () => {
    const old = factsOf(related(obj('Model', 'old', NS, { model: 'm', vramMib: 7000 })));
    expect(old.lines).toContain('Accelerator memory (MiB): 7000');
    const both = factsOf(related(obj('Model', 'both', NS, { model: 'm', acceleratorMemoryMiB: 8000, vramMib: 7000 })));
    expect(both.lines).toContain('Accelerator memory (MiB): 8000');
  });

  it('mark the retired latencyClass of an older Model, and show it only when the Model has no size', () => {
    const legacy = factsOf(related(obj('Model', 'old', NS, { model: 'qwen3:32b' }, { latencyClass: 'high' })));
    expect(legacy.description).toBe('qwen3:32b · latencyClass high (retired)');
    expect(legacy.lines).toContain('latencyClass (retired; use size): high');
    const both = factsOf(related(obj('Model', 'both', NS, { model: 'qwen3:8b', parameters: '8B' }, { latencyClass: 'low' })));
    expect(both.description).toBe('qwen3:8b · small');
  });

  it('take the context length from the spec, then what the server reported, then the label', () => {
    expect(contextLength(obj('Model', 'm', NS, { contextLength: 8192 }, { contextWindow: '1' }))).toBe('8192');
    expect(contextLength(withStatus(obj('Model', 'm', NS, {}, { contextWindow: '1' }), { modelInfo: { contextLength: 4096 } }))).toBe('4096');
    expect(contextLength(obj('Model', 'm', NS, {}, { contextWindow: '1' }))).toBe('1');
    expect(contextLength(obj('Model', 'm', NS))).toBeUndefined();
    expect(modelCapabilities(obj('Model', 'm', NS))).toEqual([]);
    expect(factsOf(related(obj('Model', 'm', NS))).lines).toEqual(['Capabilities: none labeled']);
  });
});

describe('RAG facts', () => {
  it('say what a source indexes, its chunking, its embedding model, and when it was last indexed', () => {
    const rag = withStatus(
      obj('RAGSource', 'docs', NS, { source: { type: 'git', git: { url: 'https://x/docs.git', branch: 'main', paths: ['docs/', 'adr/'] } }, embeddingModelRef: 'nomic', vectorStore: { type: 'pgvector', collection: 'docs' }, chunking: { chunkSize: 800, chunkOverlap: 80 } }),
      { conditions: [{ type: 'Ready', status: 'True' }], phase: 'Ready', indexingStats: { lastIndexed: '2026-09-30T08:00:00Z', documentCount: 12 } },
    );
    const facts = factsOf(related(rag));
    expect(facts.description).toBe('git: https://x/docs.git · main · docs/, adr/ · indexed 2026-09-30T08:00:00Z');
    expect(facts.lines).toEqual([
      'Indexes git: https://x/docs.git · main · docs/, adr/',
      'Chunking: 800 characters, 80 overlap',
      'Embedding model: nomic',
      'Vector store: pgvector · docs',
      'Last indexed: 2026-09-30T08:00:00Z',
      'Documents: 12',
      'Phase: Ready',
    ]);
    expect(facts.ready).toBe(true);
  });

  it('name every source type, and the CRD chunking defaults', () => {
    const of = (type: string, field: string, value: Record<string, unknown>) => indexes({ source: { type, [field]: value } });
    expect(of('s3', 's3', { bucket: 'b', prefix: 'p/' })).toBe('s3: b · p/');
    expect(of('url', 'url', { urls: ['https://a', 'https://b'] })).toBe('url: https://a, https://b');
    expect(of('document', 'document', { urls: ['https://d.pdf'] })).toBe('document: https://d.pdf');
    expect(of('nats-kv', 'natsKV', { bucket: 'kv', key: 'k' })).toBe('nats-kv: kv · k');
    expect(of('mcp-registry', 'mcpRegistry', { url: 'https://r' })).toBe('mcp-registry: https://r');
    expect(of('git', 'git', {})).toBe('git');
    expect(indexes({ source: { type: 'ftp' } })).toBe('ftp');
    expect(indexes(undefined)).toBe('unknown source');
    expect(chunkingText(undefined)).toBe('512 characters, 50 overlap');
    const fresh = factsOf(related(withStatus(obj('RAGSource', 'new', NS, {}), { conditions: [{ type: 'Ready', status: 'False' }] })));
    expect(fresh.description).toBe('unknown source · not indexed yet');
    expect(fresh.lines).toContain('Last indexed: not yet');
    expect(fresh.ready).toBe(false);
  });

  it('describe an embedding model', () => {
    const facts = factsOf(related(obj('EmbeddingModel', 'nomic', NS, { model: 'nomic-embed-text', serverRef: 'ollama', dimensions: 768, batchSize: 32 })));
    expect(facts.description).toBe('nomic-embed-text · 768 dimensions');
    expect(facts.lines).toEqual(['Model: nomic-embed-text', 'Server: ollama', 'Dimensions: 768', 'Batch size: 32']);
    expect(factsOf(related(obj('EmbeddingModel', 'e', NS, { model: 'm' }))).description).toBe('m');
  });
});

describe('MCP and model server facts', () => {
  it('describe a model server, a gateway, a quality policy, a catalog, and a report', () => {
    const server = factsOf(related(withStatus(obj('ModelServer', 'ollama', 'kubemoot', { type: 'ollama', endpoint: 'http://o:11434', scheduling: { weight: 100, memoryMiB: 24000 } }), { ready: false, phase: 'Pending' })));
    expect(server).toMatchObject({ description: 'ollama · http://o:11434', ready: false });
    expect(server.lines).toEqual(['Type: ollama', 'Endpoint: http://o:11434', 'Weight: 100', 'Memory budget (MiB): 24000', 'Phase: Pending']);

    const models = [
      { name: 'qwen3:14b', present: true, size: 'medium', capabilities: ['tool-calling', 'reasoning'] },
      { name: 'qwen3:32b', present: false, size: '', capabilities: [] },
      { present: true },
      'not an entry',
    ];
    const offering = factsOf(related(withStatus(obj('ModelServer', 'ollama-gpu', 'kubemoot', { type: 'ollama', endpoint: 'http://o:11434' }), { models })));
    expect(offering.description).toBe('ollama · http://o:11434 · 2 models');
    expect(offering.lines.slice(-3)).toEqual(['Model catalog:', '  qwen3:14b · medium · tool-calling, reasoning', '  qwen3:32b · size unknown · not on the server yet']);
    expect(catalogOf(withStatus(obj('ModelServer', 'm', 'kubemoot'), { models: 'odd' }))).toEqual([]);

    const gateway = factsOf(related(withStatus(obj('MCPGateway', 'gw', NS, { port: 9090, qualityPolicyRef: 'q', catalogRefs: ['c'] }), { ready: true, mcpServers: ['a', 'b'] })));
    expect(gateway.description).toBe('kubemoot · 2 servers');
    expect(gateway.lines).toContain('Port: 9090');
    expect(gateway.lines).toContain('Catalogs: c');
    expect(gatewayPort(obj('MCPGateway', 'gw', NS))).toBe(8080);

    const policy = factsOf(related(obj('MCPQualityPolicy', 'q', NS, { allowing: [{}, {}], blocking: [{}], considering: { enabled: false, agentRef: 'judge' } })));
    expect(policy.description).toBe('2 allowed · 1 blocked · AI review off');
    expect(policy.lines[0]).toMatch(/^Governs which discovered MCP servers/);
    expect(factsOf(related(obj('MCPQualityPolicy', 'q', NS))).description).toBe('0 allowed · 0 blocked · AI review on');

    expect(factsOf(related(obj('MCPCatalog', 'c', NS, { type: 'official-registry', url: 'https://r', queries: ['k8s'], syncInterval: '24h' }))).lines).toEqual([
      'Discovers MCP servers for a gateway to consider.',
      'Type: official-registry',
      'URL: https://r',
      'Queries: k8s',
      'Sync interval: 24h',
    ]);
    expect(factsOf(related(withStatus(obj('MCPServerReport', 'r', NS, { serverName: 'kube' }), { verdict: 'use' }))).description).toBe('use · kube');
    expect(factsOf(related(obj('MCPServerReport', 'r', NS))).description).toBe('untested');
  });
});

describe('policy, notification, fitness, and operator facts', () => {
  it('say what a scheduling policy governs, and mark one that failed validation', () => {
    const csp = factsOf(related(obj('CrewSchedulingPolicy', 'p', NS, { crewRef: 'c', rules: [{ phase: 'mulling' }, { phase: 'triage' }], qualityBias: { reasoning: '0.7', odd: { x: 1 } } })));
    expect(csp.description).toBe('rules for mulling, triage');
    expect(csp.lines.join('\n')).not.toContain('Archetype');
    expect(csp.lines).toContain('Quality bias: reasoning 0.7, odd ');
    expect(csp.ready).toBeUndefined();
    const bad = factsOf(related(withStatus(obj('CrewSchedulingPolicy', 'p', NS, {}), { validationError: 'phase vote is not in panel' })));
    expect(bad).toMatchObject({ description: 'rules for no phases · invalid', ready: false });
  });

  it('give a CrewArchetype its description, roles, signals, phases in order, files and conditions', () => {
    const archetype = withStatus(
      obj('CrewArchetype', 'panel', '', {
        description: 'Sociocracy',
        phases: [{ name: 'triage' }, { name: 'synthesis' }],
        roles: [{ name: 'coordinator', description: 'Settles the turn' }, { name: 'tooler' }],
        signals: [{ name: 'agree', meaning: 'Your finding stands' }],
      }),
      { valid: true, files: [{ files: ['participation.md'] }, { role: 'coordinator', files: ['opening.md', 'decision.md'] }], conditions: [{ type: 'SignalsDeclared', status: 'False', reason: 'UndeclaredSignal', message: 'opening.md lists vote' }] },
    );
    const facts = factsOf(related(archetype));
    expect(facts.description).toBe('triage, synthesis');
    expect(facts).toMatchObject({ icon: 'workflow', ready: true });
    expect(facts.lines).toEqual(
      expect.arrayContaining([
        'Sociocracy',
        'Phases: triage, synthesis',
        'Role coordinator: Settles the turn',
        'Role tooler',
        'Signal agree: Your finding stands',
        'Files: participation.md, coordinator/opening.md, coordinator/decision.md',
        'Condition SignalsDeclared: False (UndeclaredSignal) opening.md lists vote',
      ]),
    );
    expect(factsOf(related(withStatus(obj('CrewArchetype', 'p', '', { phases: [] }), { valid: false }))).lines).toContain('Files: none resolved');
  });

  it('give a MootArchetype its description, recruit limits, files and validity', () => {
    const facts = factsOf(related(withStatus(obj('MootArchetype', 'commons', '', { description: 'Crews ask each other', recruit: { scope: 'both', maxPerDiscussion: 2 } }), { valid: false, files: ['asking-a-crew.md'], message: 'no such file' })));
    expect(facts.description).toBe('Crews ask each other · invalid');
    expect(facts.ready).toBe(false);
    expect(facts.lines).toEqual(expect.arrayContaining(['Recruit scope: both', 'Recruit per discussion: 2', 'Files: asking-a-crew.md', 'Valid: false', 'Message: no such file']));
  });

  it('give a Recruitment its phase, scope, purpose and whether its conversation ended', () => {
    const ended = withStatus(obj('Recruitment', 'lab-r1', NS, { crew: 'lab', scope: 'agent', purpose: 'Needs a reviewer' }), { phase: 'Retired', conversationEnded: true, agents: ['lab-helper'], decision: { outcome: 'approve' } });
    const facts = factsOf(related(ended));
    expect(facts.description).toBe('Retired · agent · conversation ended');
    expect(facts.lines).toEqual(expect.arrayContaining(['Needs a reviewer', 'Phase: Retired', 'Conversation ended: true', 'Agents made: lab-helper', 'Decision: approve']));
    const open = factsOf(related(withStatus(obj('Recruitment', 'lab-r2', NS, { crew: 'lab', scope: 'crew' }), { phase: 'Ready' })));
    expect(open).toMatchObject({ description: 'Ready · crew', ready: true });
    expect(open.lines).toContain('Conversation ended: false');
    expect(factsOf(related(obj('Recruitment', 'r', NS, {}))).description).toBe('Pending');
  });

  it('show a RAG source without any rerank fact, and have no RerankModel kind', () => {
    const facts = factsOf(related(obj('RAGSource', 'docs', NS, { embeddingModelRef: 'e', rerank: { modelRef: 'bge' } })));
    expect(facts.lines.join('\n')).not.toMatch(/rerank/i);
    expect(factsOf(related(obj('RerankModel', 'bge', NS, {}))).lines.join('\n')).not.toMatch(/reorders what a RAG source retrieved/);
  });

  it('give a Moot and a BusAccess their facts', () => {
    const moot = factsOf(related(withStatus(obj('Moot', 'team', '', { archetype: { name: 'commons' } }), { namespace: 'team-a', doorAddress: 'door:8080' })));
    expect(moot.description).toBe('team-a · commons');
    expect(moot.lines).toEqual(expect.arrayContaining(['Space: team-a', 'Archetype: commons', 'Door: door:8080']));
    const access = factsOf(related(withStatus(obj('BusAccess', 'ba', '', { namespace: 'team-a', write: true, duration: '15m', reason: 'debugging a stuck thread' }), { phase: 'Active', expiresAt: '2026-12-17T10:00:00Z' })));
    expect(access.description).toBe('Active · team-a');
    expect(access.lines).toEqual(expect.arrayContaining(['Moot space: team-a', 'Write access: true', 'Expires: 2026-12-17T10:00:00Z']));
  });

  it("say where a sink sends concerns by host only, since the rest of its URL may be a secret", () => {
    const sink = factsOf(related(withStatus(obj('NotificationSink', 'pager', NS, { webhook: { url: 'https://ntfy.example.com/secret-topic' }, agents: ['k8s'], channels: ['general'], priority: 'high' }), { ready: true, lastFiredAt: '2026-09-30T09:00:00Z' })));
    expect(sink.description).toBe('ntfy.example.com · 1 agent');
    expect(sink.lines.join('\n')).not.toContain('secret-topic');
    expect(sink.lines).toContain('Last fired: 2026-09-30T09:00:00Z');
    expect(factsOf(related(obj('NotificationSink', 'n', NS, {}))).description).toBe('every agent');
    expect(hostOf('not a url')).toBeUndefined();
    expect(hostOf(42)).toBeUndefined();
  });

  it('describe fitness suites and runs, and the operator config', () => {
    expect(factsOf(related(withStatus(obj('CrewFitnessSuite', 's', NS, { scripts: [{}, {}], iterations: 3, description: 'Smoke' }), { phase: 'Running' }))).description).toBe('2 scenarios, 3 each · Running');
    expect(factsOf(related(obj('CrewFitnessSuite', 's', NS, {}))).description).toBe('0 scenarios, 1 each');
    expect(factsOf(related(obj('CrewFitness', 'f', NS, { testRef: 'hello' }))).description).toBe('hello');
    expect(factsOf(related({ apiVersion: 'kubemoot.ai/v1alpha1', kind: 'KubemootConfig', metadata: { name: 'default' }, status: { ready: true } } as Obj)).lines).toEqual(['The images and defaults the operator gives every crew.', 'Ready: true']);
  });

  it('say why a missing object is missing, and fall back for a kind they do not know', () => {
    expect(factsOf({ kind: 'RAGSource', name: 'gone', reason: 'named by k8s; not found' })).toEqual({ description: 'RAGSource · not found', lines: ['named by k8s; not found'], icon: 'warning' });
    expect(factsOf(related(obj('Widget', 'w', NS)))).toEqual({ description: 'Widget', lines: [], icon: 'symbol-misc' });
  });
});
