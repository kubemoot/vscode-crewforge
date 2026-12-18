import { CATALOG_REASON, noRelated } from '../src/crew/related';
import { CrewTreeProvider, type CrewNode } from '../src/views/crewTree';
import { describe, expect, it } from 'vitest';
import { loadCrewDetails, type CrewDetails } from '../src/crew/details';
import type { CrewSummary } from '../src/k8s/crews';
import { discoverKinds } from '../src/source/live';
import { GROUP_ORDER, LIVE_ORDER } from '../src/crew/groups';
import { agentView, bucketTools, memberContext, memberItem, membersOf, promptView, sectionItem, sectionsOf, serverView, serverWords, skillView, toolBucketItem, toolServerItem, type DetailNode } from '../src/views/crewDetailsTree';
import { FakeCluster, obj, seedCrew } from './fakeCluster';
import { ThemeIcon, TreeItemCollapsibleState } from './vscodeFake';

const summary: CrewSummary = {
  name: 'lab-ops',
  namespace: 'team-a',
  ready: true,
  phase: 'Ready',
  labels: { 'helm.sh/chart': 'lab-crew-0.4.0', 'helm.toolkit.fluxcd.io/name': 'lab', 'helm.toolkit.fluxcd.io/namespace': 'flux-system' },
};

async function details(): Promise<CrewDetails> {
  const cluster = seedCrew(new FakeCluster());
  return loadCrewDetails(cluster, await discoverKinds(cluster), 'team-a', 'lab-ops');
}

type Section = Extract<DetailNode, { kind: 'section' }>;
type Member = Extract<DetailNode, { kind: 'member' }>;

describe('one count for the tree and the page', () => {
  it('lists as many rows under Prompts and Policies as the page counts for them', async () => {
    const d = await details();
    const sections = sectionsOf(summary, d) as Section[];
    const { liveCounts } = await import('../src/crew/groups');
    for (const group of ['prompts', 'policies'] as const) {
      const section = sections.find((x) => x.section === group) as Section;
      const count = liveCounts(d).find((c) => c.group === group)?.count;
      expect(membersOf(section), group).toHaveLength(count ?? -1);
    }
  });
});

describe('crew sections', () => {
  it('lists every group in order, each with a summary, an id, and its relationship rule', async () => {
    const sections = sectionsOf(summary, await details()) as Section[];
    // The groups this crew has nothing in (RAG Sources, Notifications, Fitness) are not in the tree.
    expect(sections.map((s) => s.section)).toEqual(['agents', 'prompts', 'skills', 'models', 'tools', 'policies', 'archetypes', 'deployment']);
    expect(GROUP_ORDER).toContain('mcp');
    expect(LIVE_ORDER).not.toContain('mcp');
    const items = sections.map(sectionItem);
    expect(items.map((i) => `${i.label}|${i.description ?? ''}`)).toEqual([
      'Agents|Not all ready',
      'Prompts|',
      'Skills|',
      "Models|the cluster's model catalog",
      'Tools|',
      'Policies|',
      'Archetypes|',
      'Deployment|',
    ]);
    expect(items[0]).toMatchObject({ contextValue: 'crewSection-agents', id: 'section:team-a/lab-ops:agents', collapsibleState: TreeItemCollapsibleState.Collapsed });
    expect(items[3].collapsibleState).toBe(TreeItemCollapsibleState.None);
    for (const item of items) {
      expect(String(item.tooltip)).not.toContain('\n');
      expect(String(item.tooltip).length).toBeLessThanOrEqual(100);
    }
  });

  it('leaves out a group with nothing in it, except one whose empty line says something', () => {
    const empty: CrewDetails = { crew: obj('Crew', 'x', 'n'), agents: [], skills: [], promptModules: [], mcpServers: [], tools: [], related: noRelated(), problems: [] };
    const sections = sectionsOf(summary, empty) as Section[];
    expect(sections.map((s) => s.section)).toEqual(['models', 'deployment']);
    const models = sectionItem(sections[0]);
    expect(models.collapsibleState).toBe(TreeItemCollapsibleState.None);
    expect(models.description).toBe("the cluster's model catalog");
    // An empty group still renders if asked for, as none, so a page can reveal it.
    const skills = sectionItem({ kind: 'section', crew: summary, section: 'skills', details: empty });
    expect(skills.description).toBe('none');
    expect(membersOf({ kind: 'section', crew: summary, section: 'agents', details: empty })).toEqual([]);
  });

  it('shows each member with its facts, and opens a live object on click', async () => {
    const sections = sectionsOf(summary, await details()) as Section[];
    const leaves = (i: number) => (membersOf(sections[i]) as Member[]).map((m) => memberItem(m));
    const agents = leaves(0);
    expect(agents.map((i) => `${i.label}|${i.description}`)).toEqual(['coordinator|Ready', 'k8s|Pending']);
    // The role and capabilities moved to the agent's page, whose Overview is built from the view.
    expect((membersOf(sections[0]) as Member[]).map((m) => m.view.description)).toEqual(['coordinator · reasoning', 'tooler · tool-calling, kubernetes · Pending']);
    expect((agents[0].iconPath as ThemeIcon).id).toBe('pass-filled');
    expect((agents[1].iconPath as ThemeIcon).id).toBe('circle-large-outline');
    expect(agents[0].command?.command).toBe('crewforge.openObjectPage');
    expect(agents[0].contextValue).toBe('liveObject:Agent');
    expect((agents[0].command?.arguments?.[0] as Member).view.ref).toEqual({ kind: 'Agent', name: 'coordinator', namespace: 'team-a' });
    expect(agents[1].tooltip).toBe('Agent k8s');

    const prompts = leaves(1);
    expect(prompts.map((i) => `${i.label}|${i.description}`)).toEqual(['rules|undefined', 'shared|undefined', 'gone|Missing', 'style|undefined']);
    expect((membersOf(sections[1]) as Member[]).map((m) => m.view.description)).toEqual(['order 5 · ADL · 2 agents', 'order 50 · prose · 1 agent', 'missing · 1 agent', 'order 100 · prose · 1 agent']);
    expect(String(prompts[1].tooltip)).not.toContain('\n');
    // A missing object opens the page that says it is missing, and its menu has Open and Copy Name.
    expect(prompts[2].command?.command).toBe('crewforge.openObjectPage');
    expect(prompts[2].contextValue).toBe('liveObject-missing:PromptModule');
    expect((prompts[0].iconPath as ThemeIcon).id).toBe('symbol-structure');
    expect((prompts[3].iconPath as ThemeIcon).id).toBe('symbol-text');

    expect(leaves(2).map((i) => `${i.label}|${i.description}`)).toEqual(['runbook|undefined']);
    const deployment = (membersOf(sections.find((s) => s.section === 'deployment')!) as Member[]).map((m) => m.view);
    expect(deployment.map((v) => `${v.label}: ${v.description}`)).toEqual(['lab-ops: Crew', 'Channel: GitOps (Flux)', 'Chart: lab-crew 0.4.0', 'Flux HelmRelease: flux-system/lab']);
    // The Crew is a row like any kind's: it opens its object page (Source, Live and Diff tabs, read-only YAML).
    expect(deployment[0].ref).toEqual({ kind: 'Crew', name: 'lab-ops', namespace: 'team-a' });
    expect(memberContext(deployment[0])).toBe('liveObject:Crew');
    expect(deployment[1].ref).toEqual({ kind: 'Crew', name: 'lab-ops', namespace: 'team-a' });
    expect(deployment[3].ref).toEqual({ kind: 'HelmRelease', name: 'lab', namespace: 'flux-system' });
  });
});

describe('member views', () => {
  it('describes agents without a role or capabilities, and a not-ready agent without a phase', () => {
    const view = agentView(summary, { name: 'a', capabilities: [], ready: false, promptRefs: [], object: obj('Agent', 'a', 'n') });
    expect(view.description).toBe('no role · no capabilities declared · not ready');
    expect(view.tooltip).toBe('Agent a\nRole: not set\nCapabilities: no capabilities declared\nState: not ready');
  });

  it('marks a skill that is not ready, and a server named but missing or not ready', () => {
    expect(skillView(summary, { name: 's', order: 1, ready: false, object: obj('Skill', 's', 'n') })).toMatchObject({ description: 'order 1 · not ready', icon: 'warning' });
    const missing = serverView(summary, { name: 'm', reason: 'named by an agent or skill, but not found' });
    expect(missing).toMatchObject({ description: 'missing', icon: 'warning' });
    expect(missing.ref).toBeUndefined();
    expect(serverView(summary, { name: 'm', ready: false, reason: 'labeled for this crew', object: obj('MCPServer', 'm', 'n') })).toMatchObject({ description: 'not ready', icon: 'circle-large-outline' });
    expect(promptView(summary, { name: 'p', order: 1, usedBy: ['a'], shared: false }).tooltip).toBe('PromptModule p is named by a but does not exist.');
  });
});

describe('Tools: one group listing MCP servers, each expanding to its tools', () => {
  type Server = Extract<DetailNode, { kind: 'toolServer' }>;
  type Bucket = Extract<DetailNode, { kind: 'toolBucket' }>;

  it('lists each server with Ready, Not ready or Missing, and one short tooltip', async () => {
    const d = await details();
    expect(serverWords({ name: 'a', ready: true, object: {} } as never)).toBe('Ready');
    expect(serverWords({ name: 'a', ready: false, object: {} } as never)).toBe('Not ready');
    expect(serverWords({ name: 'a', ready: false } as never)).toBe('Missing');
    const tools = sectionsOf(summary, d).find((n) => n.kind === 'section' && n.section === 'tools') as Section;
    const children = membersOf(tools);
    expect(children.length).toBeGreaterThan(0);
    for (const child of children.filter((c): c is Server => c.kind === 'toolServer')) {
      const item = toolServerItem(child);
      expect(item.description).toMatch(/^(Ready|Not ready|Missing)$/);
      expect(String(item.tooltip)).not.toContain('\n');
      expect(String(item.tooltip).length).toBeLessThanOrEqual(100);
    }
  });

  it('opens an MCP server on its page like every other leaf, and a missing one on the page that says it is missing', () => {
    const row = (server: object) => toolServerItem({ kind: 'toolServer', crew: summary, server, details: { tools: [] } } as never);
    const live = row({ name: 'k8s', ready: true, object: {} });
    expect(live.command).toMatchObject({ command: 'crewforge.openObjectPage' });
    expect(live.contextValue).toBe('liveObject:MCPServer');
    const gone = row({ name: 'gone', reason: 'named by an agent, but not found' });
    expect(gone.command).toMatchObject({ command: 'crewforge.openObjectPage' });
    expect(gone.contextValue).toBe('liveObject-missing:MCPServer');
  });

  it('gives a fact without an object no context value and no page to open', () => {
    const item = memberItem({ kind: 'member', crew: summary, view: { label: 'Tool catalog unavailable', tooltip: 'x', icon: 'info' } } as never);
    expect(item.contextValue).toBeUndefined();
    expect(item.command).toBeUndefined();
  });

  it('puts the tools no server lists in a bucket that says so, and reads the catalog only when it expands', () => {
    const bucket = { kind: 'toolBucket', crew: summary, details: { tools: [{ name: 'orphan', agents: ['a'] }] } } as unknown as Bucket;
    const item = toolBucketItem(bucket);
    expect(item.label).toBe('Other tools');
    expect(item.collapsibleState).toBe(TreeItemCollapsibleState.Collapsed);
    expect(item.id).toBe('toolBucket:team-a/lab-ops');
    expect(String(item.tooltip).length).toBeLessThanOrEqual(100);
    const unreadable = bucketTools(bucket, { unreadable: 'the crew\'s Moot has no MCPGateway' } as never);
    expect(unreadable[0]).toMatchObject({ kind: 'member', view: { label: 'Tool catalog unavailable' } });
    expect(unreadable).toHaveLength(2);
  });
});

describe('tree ids never collide', () => {
  const server = (name: string) => ({ kind: 'ModelServer', name, reason: CATALOG_REASON, object: { metadata: { name }, status: { ready: true, models: [{ name: 'qwen3:14b', size: 'medium', capabilities: [], present: true }] } } });

  it('gives two ModelServers that serve one model one row, and the same row under two crews two ids', async () => {
    const base = await details();
    const withModels = { ...base, related: { ...base.related, models: [], policies: [], rag: [], mcp: [], notifications: [], fitness: [], operator: [], ...{ servers: [] } } } as CrewDetails;
    const twin = { ...withModels, related: { ...withModels.related, models: [server('ollama-laptop'), server('vllm-cpu')] } } as unknown as CrewDetails;
    const tree = new CrewTreeProvider(() => ({ source: '/k', context: 'lab', client: new FakeCluster() as never }));
    const modelsOf = (crew: CrewSummary) => ({ kind: 'section', crew, section: 'models', details: twin }) as CrewNode;
    const other = { ...summary, name: 'other-ops' };
    const first = await tree.getChildren(modelsOf(summary));
    const second = await tree.getChildren(modelsOf(other));
    expect(first.filter((n) => (n as { view: { status?: string } }).view.status === 'Available').map((n) => (n as { view: { label: string } }).view.label)).toEqual(['qwen3:14b']);
    const ids = [...first, ...second].map((n) => String(tree.getTreeItem(n).id));
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('keeps equal siblings apart by order, leaves the first row its plain id, and tells the same message under two parents apart', async () => {
    const { markRepeats, pathId, withRepeat } = await import('../src/views/treeIds');
    const rows = [{ id: 'a' }, { id: 'b' }, { id: 'a' }, { id: 'a' }];
    markRepeats(rows, (r) => r.id);
    const ids = rows.map((r) => String(withRepeat({ id: r.id } as never, r).id));
    expect(ids).toEqual(['a', 'b', 'a#1', 'a#2']);
    expect(pathId('section:x', 'No fitness runs')).not.toBe(pathId('section:y', 'No fitness runs'));
    expect(markRepeats([{}], () => undefined)).toHaveLength(1);
  });
});

describe('a crew whose scenario ConfigMaps cannot be read', () => {
  it('says so as a problem and lists no scenarios, and still reads the rest', async () => {
    const cluster = seedCrew(new FakeCluster());
    const path = `/api/v1/namespaces/team-a/configmaps?labelSelector=${encodeURIComponent('kubemoot.ai/crew=lab-ops,kubemoot.ai/fitness-kind=scenarios')}`;
    cluster.failures.set(path, new Error('forbidden'));
    const details = await loadCrewDetails(cluster, await discoverKinds(cluster), 'team-a', 'lab-ops');
    expect(details.scenarios).toEqual([]);
    expect(details.problems.join(' ')).toContain('fitness scenario ConfigMaps: forbidden');
    expect(details.agents.length).toBeGreaterThan(0);
  });
});
