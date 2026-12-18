import { beforeEach, describe, expect, it } from 'vitest';
import { loadCrewDetails, missingText, type CrewDetails } from '../src/crew/details';
import type { CrewSummary } from '../src/k8s/crews';
import { KubeError, type KubeClient } from '../src/k8s/request';
import { discoverKinds } from '../src/source/live';
import { memberItem, membersOf, relatedView, sectionItem, sectionsOf, serverView, type DetailNode } from '../src/views/crewDetailsTree';
import { CrewTreeProvider, type CrewNode } from '../src/views/crewTree';
import { LiveDocuments, livePath, liveUri, showToolDetails } from '../src/views/liveDocuments';
import { FakeCluster, obj, seedCrew, seedInfrastructure } from './fakeCluster';
import { recorded, resetFake, ThemeIcon, Uri } from './vscodeFake';

const NS = 'team-a';
const CATALOG = `/api/v1/namespaces/${NS}/services/lab-gateway:8080/proxy/tools`;
const summary: CrewSummary = { name: 'lab-ops', namespace: NS, ready: true, phase: 'Ready', labels: { 'app.kubernetes.io/instance': 'lab', 'app.kubernetes.io/managed-by': 'Helm', 'helm.sh/chart': 'lab-crew-0.4.0' } };

type Section = Extract<DetailNode, { kind: 'section' }>;
type Member = Extract<DetailNode, { kind: 'member' }>;

let cluster: FakeCluster;
beforeEach(() => {
  resetFake();
  cluster = seedInfrastructure(seedCrew(new FakeCluster()));
});

const details = async (): Promise<CrewDetails> => loadCrewDetails(cluster, await discoverKinds(cluster), NS, 'lab-ops');
const leaves = (d: CrewDetails, section: string) => membersOf((sectionsOf(summary, d) as Section[]).find((s) => s.section === section)!) as Member[];
const shown = (members: Member[]) => members.map((m) => `${m.view.label}|${m.view.description ?? ''}`);

describe('a live crew with its infrastructure', () => {
  it('reads every kind it may use: namespace kinds, the system namespace model servers, and the cluster-scoped kinds', async () => {
    await details();
    const paths = cluster.calls.map((c) => c.path);
    expect(paths).toContain('/apis/kubemoot.ai/v1alpha1/namespaces/kubemoot/modelservers');
    for (const plural of ['mootarchetypes', 'crewarchetypes', 'moots', 'busaccesses']) expect(paths).toContain(`/apis/kubemoot.ai/v1alpha1/${plural}`);
    for (const plural of ['recruitments', 'rerankmodels']) expect(paths).toContain(`/apis/kubemoot.ai/v1alpha1/namespaces/${NS}/${plural}`);
    expect(paths).toContain('/apis/kubemoot.ai/v1alpha1/kubemootconfigs');
    expect(paths).toContain(`/apis/kubemoot.ai/v1alpha1/namespaces/${NS}/notificationsinks`);
    expect(cluster.calls.every((c) => c.method === 'GET')).toBe(true);
  });

  it('shows its Models and the model server they run on, the shared ones marked with their owner', async () => {
    const d = await details();
    expect(shown(leaves(d, 'models'))).toEqual([
      'big|Model · shared · qwen3:32b · latencyClass high (retired) · 32768 context',
      'qwen-8b|Model · qwen3:8b · small · 40960 context',
      'ollama|ModelServer · shared · ollama · http://ollama:11434',
    ]);
    const [big, mine, server] = leaves(d, 'models').map(memberItem);
    expect(big.contextValue).toBe('liveObject-shared:Model');
    expect(String(big.tooltip)).not.toContain('\n');
    expect(leaves(d, 'models')[0].view.tooltip).toContain('Shared: owned by crew other. CrewForge shows it read-only.');
    expect(mine).toMatchObject({ contextValue: 'liveObject:Model', command: { command: 'crewforge.openObjectPage' } });
    expect(leaves(d, 'models')[1].view.tooltip).toContain('Capabilities: tool-calling');
    expect((mine.iconPath as ThemeIcon).id).toBe('pass-filled');
    expect(String(server.tooltip)).toBe('ModelServer kubemoot/ollama');
    expect(leaves(d, 'models')[2].view.ref).toEqual({ kind: 'ModelServer', name: 'ollama', namespace: 'kubemoot' });
  });

  it('shows its RAG sources with the embedding model, its MCP infrastructure, policies, notifications, fitness, and the operator', async () => {
    const d = await details();
    expect(shown(leaves(d, 'rag'))).toEqual(['docs|RAGSource · git: https://example.com/docs.git · main · docs/ · indexed 2026-09-30T08:00:00Z', 'nomic|EmbeddingModel · nomic-embed-text · 768 dimensions']);
    expect(leaves(d, 'rag')[0].view.tooltip).toContain('Chunking: 800 characters, 50 overlap');
    const servers = d.mcpServers.map((m) => serverView(summary, m));
    expect(servers.map((v) => `${v.label}|${v.description ?? ''}`)).toEqual(['helm-tools|', 'kubernetes|ready · 2 tools', 'web|']);
    expect(servers[0].tooltip).toContain("registered with the agents' gateway");
    expect(shown(leaves(d, 'deployment')).filter((x) => /^lab-(gateway|quality)\|/.test(x))).toEqual(['lab-gateway|MCPGateway · kubemoot · 2 servers', 'lab-quality|MCPQualityPolicy · 1 allowed · 0 blocked · AI review on']);
    expect(shown(leaves(d, 'policies'))).toEqual(['lab-ops|CrewSchedulingPolicy · rules for no phases']);
    // The CrewArchetype the Crew names, with its phases; this cluster has no Moot, so no MootArchetype is named.
    expect(shown(leaves(d, 'archetypes'))).toEqual(['panel|CrewArchetype · shared · triage, mulling, synthesis']);
    expect(shown(leaves(d, 'recruitments'))).toEqual(['r1|Recruitment · Pending · agent']);
    expect(shown(leaves(d, 'notifications'))).toEqual(['pager|NotificationSink · shared · ntfy.example.com · every agent']);
    expect(shown(leaves(d, 'fitness'))).toEqual(['lab-ops-smoke|CrewFitnessSuite · 1 scenario, 1 each']);
    expect(shown(leaves(d, 'deployment')).at(-1)).toBe('default|KubemootConfig · shared · operator defaults');
    expect(d.gateway?.metadata.name).toBe('lab-gateway');
    expect((sectionsOf(summary, d) as Section[]).map((s) => sectionItem(s).description)).toEqual(['Not all ready', ...Array<undefined>(11).fill(undefined)]);
  });

  it('marks a named object that is missing, and one a namespace account cannot read', async () => {
    cluster.failures.set('/apis/kubemoot.ai/v1alpha1/namespaces/kubemoot/modelservers', new KubeError('forbidden', 403));
    cluster.failures.set('/apis/kubemoot.ai/v1alpha1/crewarchetypes', new KubeError('forbidden', 403));
    const d = await details();
    expect(d.problems).toEqual([]);
    const server = leaves(d, 'models')[2];
    expect(server.view).toMatchObject({ description: 'ModelServer · shared · ModelServer · not found', icon: 'warning', ref: undefined });
    expect(server.view.tooltip).toContain('a Model runs on it; this account cannot read it');
    expect(d.related.archetypes[0]).toMatchObject({ kind: 'CrewArchetype', name: 'panel' });
    expect(d.related.archetypes[0].object).toBeUndefined();
    expect(d.related.archetypes[0].reason).toContain('this account cannot read it');
    expect(missingText(new Set())('Model')).toBe('not found');
  });

  it("reports a namespace kind it cannot read, and reads no system namespace for a crew in it", async () => {
    cluster.failures.set(`/apis/kubemoot.ai/v1alpha1/namespaces/${NS}/ragsources`, new KubeError('ragsources is forbidden', 403));
    expect((await details()).problems).toEqual(['RAGSource: ragsources is forbidden']);
    const system = seedCrew(new FakeCluster(), 'kubemoot');
    await loadCrewDetails(system, await discoverKinds(system), 'kubemoot', 'lab-ops');
    expect(system.calls.filter((c) => c.path.endsWith('/namespaces/kubemoot/modelservers'))).toHaveLength(1);
  });

  it('reads no cluster-scoped kind the cluster does not serve', async () => {
    const kinds = await discoverKinds(cluster);
    kinds.delete('MootArchetype');
    kinds.set('KubemootConfig', { kind: 'KubemootConfig', plural: 'kubemootconfigs', namespaced: true });
    const d = await loadCrewDetails(cluster, kinds, NS, 'lab-ops');
    expect(d.related.operator).toEqual([]);
    expect(cluster.calls.some((c) => c.path === '/apis/kubemoot.ai/v1alpha1/mootarchetypes')).toBe(false);
  });

  it('reads odd server tool lists and cluster lists without failing', async () => {
    const kube = cluster.objects.find((o) => o.kind === 'MCPServer' && o.metadata.name === 'kubernetes')!;
    kube.status = { ready: true, tools: [{ description: 'no name' }, null, { name: 'pods_list', description: 'List pods' }, { name: 'pods_list' }] };
    cluster.objects.find((o) => o.kind === 'MCPServer' && o.metadata.name === 'web')!.status = { tools: 'not a list' };
    cluster.bodies.set('/apis/kubemoot.ai/v1alpha1/kubemootconfigs', '{}');
    cluster.bodies.set('/apis/kubemoot.ai/v1alpha1/crewarchetypes', JSON.stringify({ items: [{ metadata: { name: 'panel' } }] }));
    const d = await details();
    expect(d.tools.find((t) => t.name === 'pods_list')).toMatchObject({ server: 'kubernetes', description: 'List pods' });
    expect(d.related.operator).toEqual([]);
    expect(d.related.archetypes[0].object).toMatchObject({ apiVersion: 'kubemoot.ai/v1alpha1', kind: 'CrewArchetype' });
  });

  it('shows a related object without readiness in its own icon', () => {
    const view = relatedView({ kind: 'MCPCatalog', name: 'cat', namespace: NS, object: obj('MCPCatalog', 'cat', NS), reason: 'a gateway reads it' });
    expect(view).toMatchObject({ icon: 'library', shared: false, description: 'MCPCatalog' });
    expect(view.color).toBeUndefined();
  });
});

describe('the Tools group of a live crew', () => {
  const tree = () => Object.assign(new CrewTreeProvider(() => ({ source: '/k/config', context: 'lab', client: cluster as unknown as KubeClient })), { grouped: true });

  async function toolsSection(provider: CrewTreeProvider): Promise<CrewNode> {
    const [ns] = await provider.getChildren();
    const [crewNode] = await provider.getChildren(ns);
    return (await provider.getChildren(crewNode)).find((n) => n.kind === 'section' && n.section === 'tools')!;
  }

  /** The "Other tools" node, which exists once an agent enables a tool no server of the crew lists. */
  async function bucketOf(provider: CrewTreeProvider): Promise<CrewNode> {
    const k8s = cluster.objects.find((o) => o.kind === 'Agent' && o.metadata.name === 'k8s')!;
    (k8s.spec as { enabledTools: string[] }).enabledTools.push('ghost');
    return (await provider.getChildren(await toolsSection(provider))).find((n) => n.kind === 'toolBucket')!;
  }

  it('lists one group, Tools, with the crew MCP servers, each expanding to the tools the agents use from it, and no MCP Servers group', async () => {
    const provider = tree();
    const [ns] = await provider.getChildren();
    const [crewNode] = await provider.getChildren(ns);
    const groups = (await provider.getChildren(crewNode)).map((n) => (n.kind === 'section' ? n.section : n.kind));
    expect(groups).toContain('tools');
    expect(groups).not.toContain('mcp');
    const servers = await provider.getChildren(await toolsSection(provider));
    expect(servers.map((n) => provider.getTreeItem(n).label)).toEqual(['helm-tools', 'kubernetes', 'web']);
    expect(servers.map((n) => provider.getTreeItem(n).description)).toEqual(['Not ready', 'Ready', 'Not ready']);
    const kubernetes = servers.find((n) => provider.getTreeItem(n).label === 'kubernetes')!;
    const tools = (await provider.getChildren(kubernetes)) as Member[];
    expect(tools.map((t) => t.view.label)).toEqual(['helm_list', 'pods_list']);
    expect(cluster.calls.filter((c) => c.path === CATALOG)).toHaveLength(0);
    await showToolDetails(new LiveDocuments(), tools[1], (crew) => provider.catalogFor(crew));
    expect(recorded.shownDocuments).toEqual(['crewforge-live:/team-a/lab-ops/tools/pods_list.md (markdown)']);
    // Progress shows while the gateway's catalog is read and again while the document opens, before either returns.
    expect(recorded.progressTitles).toEqual(['Reading the tools of lab-ops from its gateway', 'Reading pods_list.md from the cluster']);
    // Opening a tool's page is the one read of the catalog, so its description and inputs are there.
    expect(cluster.calls.filter((c) => c.path === CATALOG)).toHaveLength(1);
  });

  it('never spins: the other-tools node reads the catalog once, and a gateway that does not answer ends as unavailable', async () => {
    cluster.hangs.add(CATALOG);
    const provider = tree();
    provider.catalogDeadlineMs = 20;
    const bucket = await bucketOf(provider);
    const tools = (await provider.getChildren(bucket)) as Member[];
    await provider.getChildren(bucket);
    expect(cluster.calls.filter((c) => c.path === CATALOG)).toHaveLength(1);
    expect(tools[0].view.label).toBe('Tool catalog unavailable');
    expect(tools[0].view.tooltip).toContain('did not answer in time');
  });

  it('says on each tool when the catalog cannot be read', async () => {
    cluster.failures.set(CATALOG, new KubeError('services "lab-gateway" is forbidden', 403));
    const provider = tree();
    const tools = (await provider.getChildren(await bucketOf(provider))) as Member[];
    expect(tools[0].view.tooltip).toContain(`services "lab-gateway" is forbidden`);
    expect(shown(tools).at(-1)).toBe('ghost|no server offers it · k8s · catalog unreadable');
  });

  it('warns about a tool no server of the crew offers', async () => {
    const provider = tree();
    const tools = (await provider.getChildren(await bucketOf(provider))) as Member[];
    const ghost = tools.find((t) => t.view.label === 'ghost')!;
    expect(ghost.view).toMatchObject({ description: 'no server offers it · k8s', icon: 'warning', color: 'list.warningForeground' });
    expect(ghost.view.tooltip).toContain('No MCP server of this crew lists it.');
  });

  it('finds a group of a crew for revealing it, with the crew as its parent', async () => {
    const provider = tree();
    const node = await provider.sectionNode(summary, 'models');
    expect(node).toMatchObject({ kind: 'section', section: 'models' });
    expect(provider.getParent(node)).toEqual({ kind: 'crew', crew: summary });
    expect(provider.getTreeItem(node).id).toBe('section:team-a/lab-ops:models');
  });

  it('opens nothing for a node that is not a tool', async () => {
    const documents = new LiveDocuments();
    await showToolDetails(documents, undefined);
    await showToolDetails(documents, { kind: 'member', crew: summary, view: { label: 'x', tooltip: '', icon: 'tag' } } as Member);
    expect(recorded.shownDocuments).toEqual([]);
  });
});

describe('live documents of cluster-scoped objects and of text', () => {
  it('reads a cluster-scoped object by its cluster path, and names its document under cluster', async () => {
    const kinds = await discoverKinds(cluster);
    expect(livePath({ kind: 'MootArchetype', name: 'commons', namespace: '' }, kinds)).toBe('/apis/kubemoot.ai/v1alpha1/mootarchetypes/commons');
    expect(liveUri({ kind: 'object', ref: { kind: 'MootArchetype', name: 'commons', namespace: '' } }).toString()).toBe('crewforge-live:/cluster/MootArchetype/commons.yaml');
    const documents = new LiveDocuments(() => ({ source: '/k', context: 'lab', client: cluster as unknown as KubeClient }));
    await documents.show({ kind: 'object', ref: { kind: 'MootArchetype', name: 'commons', namespace: '' } });
    expect(await documents.provideTextDocumentContent(Uri.parse('crewforge-live:/cluster/MootArchetype/commons.yaml') as never)).toContain('name: commons');
  });

  it('shows a page of text as given, in its language', async () => {
    const documents = new LiveDocuments(() => {
      throw new Error('no cluster read for text');
    });
    await documents.show({ kind: 'text', path: '/n/c/tools/t.md', text: '# Tool t\n', language: 'markdown' });
    expect(await documents.provideTextDocumentContent(Uri.parse('crewforge-live:/n/c/tools/t.md') as never)).toBe('# Tool t\n');
  });
});
