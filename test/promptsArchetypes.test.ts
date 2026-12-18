import { describe, expect, it } from 'vitest';
import type { KubeTransport } from '../src/k8s/request';
import { archetypeModulesFor, archetypeNotes, archetypeSummary, chooseCrewArchetype, chooseMootArchetype, mootDefaultCrewArchetype, mootOfNamespace, resolveArchetypes, rolesOf, roleNote, type Archetypes } from '../src/prompts/archetype';
import { effectiveFor, replacedBy } from '../src/prompts/merge';
import { layerRank, rankOf } from '../src/prompts/model';
import { previewOf, sectionMarker } from '../src/prompts/preview';
import { readArchetypes, readCluster, readLocalArchetypes } from '../src/prompts/read';
import { resolveModule } from '../src/prompts/resolve';
import { clusterPrompts, layerOf, moduleOf } from '../src/prompts/sources';
import { crewItems } from '../src/prompts/tree';
import { discoverKinds } from '../src/source/live';
import type { Manifest } from '../src/source/manifests';
import { ROLE_FILE_SYSTEM, SIX_LAYER_SYSTEM } from './promptsFixtures';

const OPS = 'kubemoot';
const NS = 'moot-ns';
const crew = { name: 'c', namespace: NS };
const obj = (kind: string, name: string, spec: Record<string, unknown> = {}, extra: Record<string, unknown> = {}, namespace?: string): Manifest => ({ apiVersion: 'kubemoot.ai/v1alpha1', kind, metadata: { name, namespace }, spec, ...extra });
const mootNamed = (archetype?: string, allowed?: string[]): Manifest => obj('Moot', 'm', { ...(archetype ? { archetype: { name: archetype } } : {}), ...(allowed ? { allowedCrewArchetypes: allowed } : {}) }, { status: { namespace: NS } });
const crewNamed = (archetype?: string): Manifest => obj('Crew', 'c', archetype ? { archetype: { name: archetype } } : {}, {}, NS);
const crewArchetype = (name: string, roles: string[]): Manifest => obj('CrewArchetype', name, { roles: roles.map((r) => ({ name: r })) });
const mootArchetype = (name: string): Manifest => obj('MootArchetype', name);
const prompt = (name: string, namespace: string, labels: Record<string, string>, file: string, content: string): Manifest => ({ apiVersion: 'kubemoot.ai/v1alpha1', kind: 'PromptModule', metadata: { name, namespace, labels }, spec: { file, content } });
const archFile = (layer: string, archetype: string, file: string, content: string, role?: string): Manifest => prompt(`${archetype}-${role ?? 'any'}-${file}`, OPS, { 'kubemoot.ai/layer': layer, 'kubemoot.ai/archetype': archetype, ...(role ? { 'kubemoot.ai/role': role } : {}) }, file, content);
const agent = (name: string, discussRole?: string): Manifest => ({ apiVersion: 'kubemoot.ai/v1alpha1', kind: 'Agent', metadata: { name, namespace: NS, labels: { 'kubemoot.ai/crew': 'c' } }, spec: discussRole ? { discussRole } : {} });
const panel = (roles = ['coordinator', 'analyst']): Archetypes => resolveArchetypes({ moot: mootNamed(), crew: crewNamed(), mootArchetypes: [mootArchetype('commons')], crewArchetypes: [crewArchetype('panel', roles)] });
const system = (mods: Manifest[], agents: Manifest[], who: string, a: Archetypes | undefined = panel()): string => effectiveFor(clusterPrompts(mods, agents, crew, OPS, a).files, who).system.map((f) => f.body).join('\n\n');

describe('choosing the archetypes as the operator does (archetype_resolve.go)', () => {
  it('takes the one a Moot or Crew names, else the install default, and says a default was used', () => {
    expect(chooseMootArchetype(mootNamed('swarm'))).toEqual({ name: 'swarm', defaulted: false });
    expect(chooseMootArchetype(mootNamed())).toEqual({ name: 'commons', defaulted: true });
    expect(chooseMootArchetype(undefined, { moot: 'custom', crew: 'x' })).toEqual({ name: 'custom', defaulted: true });
    expect(chooseCrewArchetype(crewNamed('debate'), undefined)).toEqual({ name: 'debate', defaulted: false });
    expect(chooseCrewArchetype(crewNamed(), mootNamed())).toEqual({ name: 'panel', defaulted: true });
    expect(chooseCrewArchetype(undefined, undefined)).toEqual({ name: 'panel', defaulted: true });
    expect(chooseCrewArchetype(obj('Crew', 'c', { archetype: { name: '' } }), undefined).defaulted).toBe(true);
  });

  it('applies the Moot allow-list: the default when allowed, else the first listed, and a named one outside the list is refused', () => {
    expect(mootDefaultCrewArchetype(mootNamed(undefined, ['debate', 'panel']))).toBe('panel');
    expect(mootDefaultCrewArchetype(mootNamed(undefined, ['debate', 'hierarchy']))).toBe('debate');
    expect(mootDefaultCrewArchetype(mootNamed(undefined, []))).toBe('panel');
    expect(chooseCrewArchetype(crewNamed('hierarchy'), mootNamed(undefined, ['debate']))).toEqual({ name: 'debate', defaulted: false, refused: 'hierarchy' });
    expect(chooseCrewArchetype(crewNamed('debate'), mootNamed(undefined, ['debate']))).toEqual({ name: 'debate', defaulted: false });
    expect(chooseCrewArchetype(crewNamed(), mootNamed(undefined, ['debate']))).toEqual({ name: 'debate', defaulted: true });
  });

  it('finds the Moot of a namespace by its status, and none for an unknown or empty namespace', () => {
    expect(mootOfNamespace([mootNamed()], NS)?.metadata.name).toBe('m');
    expect(mootOfNamespace([mootNamed()], 'other')).toBeUndefined();
    expect(mootOfNamespace([mootNamed()], '')).toBeUndefined();
    expect(mootOfNamespace([obj('Moot', 'x')], NS)).toBeUndefined();
  });

  it('reads the declared roles, none for a missing archetype or malformed roles', () => {
    expect(rolesOf(crewArchetype('p', ['a', 'b']))).toEqual(['a', 'b']);
    expect(rolesOf(undefined)).toEqual([]);
    expect(rolesOf(obj('CrewArchetype', 'p', { roles: 'nope' }))).toEqual([]);
    expect(rolesOf(obj('CrewArchetype', 'p', { roles: [{ name: 3 }, null, { name: 'ok' }] }))).toEqual(['ok']);
  });
});

describe('notes', () => {
  it('says an install default was used, a name applies, an archetype is missing, or one was refused', () => {
    expect(archetypeNotes(panel())).toEqual(['MootArchetype commons applies: spec.archetype names none, so this is the install default.', 'CrewArchetype panel applies: spec.archetype names none, so this is the install default.']);
    expect(archetypeSummary(panel())).toBe('commons (install default) / panel (install default)');
    const named = resolveArchetypes({ moot: mootNamed('swarm'), crew: crewNamed('debate'), mootArchetypes: [mootArchetype('swarm')], crewArchetypes: [crewArchetype('debate', [])] });
    expect(archetypeNotes(named)).toEqual(['MootArchetype swarm applies.', 'CrewArchetype debate applies.']);
    expect(archetypeSummary(named)).toBe('swarm / debate');
    const missing = resolveArchetypes({ mootArchetypes: [], crewArchetypes: [] });
    expect(archetypeNotes(missing)[1]).toMatch(/panel is not installed/);
    const refused = resolveArchetypes({ moot: mootNamed(undefined, ['debate']), crew: crewNamed('hierarchy'), mootArchetypes: [], crewArchetypes: [crewArchetype('debate', [])] });
    expect(archetypeNotes(refused)[1]).toMatch(/hierarchy is not in the Moot's allowedCrewArchetypes; debate applies instead/);
  });

  it('notes an undeclared role, and nothing for a declared role, no role or an archetype that is not installed', () => {
    expect(roleNote(panel(), 'poet')).toMatch(/declares no role "poet".*ArchetypeRoleUnknown/);
    expect(roleNote(panel(), 'coordinator')).toBeUndefined();
    expect(roleNote(panel(), undefined)).toBeUndefined();
    expect(roleNote(panel(), '')).toBeUndefined();
    expect(roleNote(resolveArchetypes({ mootArchetypes: [], crewArchetypes: [] }), 'poet')).toBeUndefined();
  });
});

describe('which modules make the archetype layers', () => {
  const mods = [archFile('moot-archetype', 'commons', 'asking.md', 'a'), archFile('moot-archetype', 'other', 'x.md', 'x'), archFile('crew-archetype', 'panel', 'part.md', 'p'), archFile('crew-archetype', 'panel', 'open.md', 'o', 'coordinator'), archFile('crew-archetype', 'panel', 'craft.md', 'c', 'analyst'), archFile('crew-archetype', 'debate', 'd.md', 'd'), prompt('wrong-ns', 'elsewhere', { 'kubemoot.ai/layer': 'moot-archetype', 'kubemoot.ai/archetype': 'commons' }, 'w.md', 'w')];
  const names = (role?: string): string[] => archetypeModulesFor(mods, OPS, panel(), role).map((m) => String(m.spec && (m.spec as { file: string }).file)).sort();

  it('takes the Moot archetype files, the role-less crew files and the agent role files, from the operator namespace only', () => {
    expect(names('coordinator')).toEqual(['asking.md', 'open.md', 'part.md']);
    expect(names('analyst')).toEqual(['asking.md', 'craft.md', 'part.md']);
  });

  it('gives an agent with an unknown role or none only the role-less files', () => {
    expect(names('poet')).toEqual(['asking.md', 'part.md']);
    expect(names(undefined)).toEqual(['asking.md', 'part.md']);
  });
});

describe('ranks and the merge (promptlayers_test.go)', () => {
  it('orders base < moot-archetype < moot < crew-archetype < crew < agent, and a role file above a role-less one of its layer', () => {
    const order = ['base', 'moot-archetype', 'moot', 'crew-archetype', 'crew', 'agent'] as const;
    expect(order.map(layerRank)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(rankOf({ layer: 'crew-archetype', role: 'coordinator' })).toBeGreaterThan(rankOf({ layer: 'crew-archetype' }));
    expect(rankOf({ layer: 'crew-archetype', role: 'coordinator' })).toBeLessThan(rankOf({ layer: 'crew' }));
  });

  it('joins one module of each layer as the operator does', () => {
    const mods = [
      prompt('b', OPS, { 'kubemoot.ai/layer': 'base' }, 'b.md', 'base'),
      archFile('moot-archetype', 'commons', 'ma.md', 'moot archetype'),
      prompt('m', NS, { 'kubemoot.ai/layer': 'moot' }, 'm.md', 'moot'),
      archFile('crew-archetype', 'panel', 'ca.md', 'crew archetype'),
      prompt('c', NS, {}, 'c.md', 'crew'),
      prompt('a', NS, { 'kubemoot.ai/layer': 'agent', 'kubemoot.ai/agent': 'w' }, 'a.md', 'agent'),
    ];
    expect(system(mods, [{ ...agent('w'), spec: { promptRefs: ['c'] } }], 'w')).toBe(SIX_LAYER_SYSTEM);
  });

  it('lets a role file replace a role-less file of one name, and keeps the role in the result', () => {
    const mods = [archFile('crew-archetype', 'panel', 'x.md', 'general'), archFile('crew-archetype', 'panel', 'x.md', 'role', 'coordinator'), archFile('crew-archetype', 'panel', 'y.md', 'plain'), prompt('c', NS, {}, 'c.md', 'crew')];
    const files = clusterPrompts(mods, [{ ...agent('w', 'coordinator'), spec: { discussRole: 'coordinator', promptRefs: ['c'] } }], crew, OPS, panel()).files;
    const out = effectiveFor(files, 'w');
    expect(out.system.map((f) => f.body).join('\n\n')).toBe(ROLE_FILE_SYSTEM);
    expect(out.system.find((f) => f.file === 'x.md')).toMatchObject({ role: 'coordinator', layer: 'crew-archetype', archetype: 'panel' });
    expect(replacedBy(files, out.system.find((f) => f.file === 'x.md')!)?.body).toBe('general');
  });

  it('reports two role files of one name in one role as a conflict', () => {
    const one = archFile('crew-archetype', 'panel', 'x.md', '1', 'coordinator');
    const two = { ...archFile('crew-archetype', 'panel', 'x.md', '2', 'coordinator'), metadata: { ...one.metadata, name: 'two' } };
    const out = effectiveFor(clusterPrompts([one, two], [agent('w', 'coordinator')], crew, OPS, panel()).files, 'w');
    expect(out.conflicts).toHaveLength(1);
  });

  it('gives each agent its own role files, scoped, and an unknown role only the role-less files', () => {
    const mods = [archFile('crew-archetype', 'panel', 'part.md', 'all'), archFile('crew-archetype', 'panel', 'open.md', 'open', 'coordinator')];
    const agents = [agent('boss', 'coordinator'), agent('poet', 'poet'), agent('plain')];
    const got = clusterPrompts(mods, agents, crew, OPS, panel());
    expect(system(mods, agents, 'boss')).toBe('all\n\nopen');
    expect(system(mods, agents, 'poet')).toBe('all');
    expect(system(mods, agents, 'plain')).toBe('all');
    expect(got.files.find((f) => f.file === 'open.md')?.scope).toEqual(['boss']);
    expect(got.archetypes?.roleNotes).toEqual({ poet: expect.stringContaining('"poet"') });
  });

  it('adds no archetype layer when the cluster serves none', () => {
    const mods = [archFile('crew-archetype', 'panel', 'part.md', 'all')];
    expect(clusterPrompts(mods, [agent('w')], crew, OPS).files).toEqual([]);
    expect(clusterPrompts(mods, [agent('w')], crew, OPS).archetypes).toBeUndefined();
  });
});

describe('module labels', () => {
  it('reads the archetype and role labels on an archetype layer only, and the new layer labels', () => {
    expect(layerOf(archFile('moot-archetype', 'commons', 'a.md', 'x')).layer).toBe('moot-archetype');
    expect(layerOf(archFile('crew-archetype', 'panel', 'a.md', 'x', 'coordinator')).layer).toBe('crew-archetype');
    expect(moduleOf(archFile('crew-archetype', 'panel', 'a.md', 'x', 'coordinator'), OPS)).toMatchObject({ archetype: 'panel', role: 'coordinator' });
    expect(moduleOf(archFile('moot-archetype', 'commons', 'a.md', 'x', 'coordinator'), OPS).role).toBeUndefined();
    expect(moduleOf(archFile('moot-archetype', 'commons', 'a.md', 'x', 'coordinator'), OPS).archetype).toBe('commons');
    const plain = moduleOf(prompt('c', NS, { 'kubemoot.ai/archetype': 'panel', 'kubemoot.ai/role': 'coordinator' }, 'c.md', 'x'), OPS);
    expect([plain.archetype, plain.role]).toEqual([undefined, undefined]);
  });

  it('keeps the role on a module the operator leaves out', () => {
    const bad = resolveModule({ ...moduleOf(archFile('crew-archetype', 'panel', 'bad.md', '---\nuse: banana\n---\n', 'coordinator'), OPS) });
    expect(bad).toMatchObject({ role: 'coordinator', archetype: 'panel' });
    expect(bad.error).toMatch(/banana/);
  });
});

describe('preview and tree', () => {
  const files = clusterPrompts([archFile('moot-archetype', 'commons', 'a.md', 'ma'), archFile('crew-archetype', 'panel', 'open.md', 'open', 'coordinator')], [agent('boss', 'coordinator'), agent('poet', 'poet')], crew, OPS, panel());

  it('shows each section with its layer and role, and the archetype notes', () => {
    const boss = files.files.find((f) => f.file === 'open.md')!;
    expect(sectionMarker(boss)).toBe('<!-- from open.md, crew-archetype layer, role coordinator, kubemoot/panel-coordinator-open.md -->');
    const text = previewOf(effectiveFor(files.files, 'boss'), 'c', [...(files.archetypes?.notes ?? [])]);
    expect(text).toContain('### open.md (crew-archetype layer, role coordinator)');
    expect(text).toContain('### a.md (moot-archetype layer)');
    expect(text).toContain('## Archetypes');
    expect(text).toContain('install default');
    expect(text.indexOf('ma')).toBeLessThan(text.indexOf('open'));
  });

  it('has no Archetypes section without notes', () => {
    expect(previewOf(effectiveFor(files.files, 'boss'), 'c')).not.toContain('## Archetypes');
  });

  it('lists the archetype layers with their files and role, an Archetypes row, and the role note on an agent row', () => {
    const rows = crewItems({ ...files, skills: [] }, 'k');
    expect(rows.map((r) => r.label)).toEqual(['Archetypes', 'Moot archetype', 'Crew archetype', 'boss', 'poet']);
    expect(rows[0]).toMatchObject({ description: 'commons (install default) / panel (install default)' });
    expect(rows[0].tooltip).toContain('install default');
    const crewArch = rows[2].children?.[0];
    expect(crewArch).toMatchObject({ label: 'open.md', description: 'system - role coordinator' });
    expect(crewArch?.tooltip).toContain('role coordinator');
    expect(rows[4].description).toContain('role not declared');
    expect(rows[4].tooltip).toContain('declares no role');
    expect(rows[3].description).not.toContain('role not declared');
  });

  it('has no Archetypes row for a crew without archetypes', () => {
    expect(crewItems({ files: [], agents: ['a'], skills: [] }, 'k').map((r) => r.label)).toEqual(['a']);
  });
});

const KINDS = JSON.stringify({ resources: [
  { name: 'promptmodules', kind: 'PromptModule', namespaced: true }, { name: 'agents', kind: 'Agent', namespaced: true }, { name: 'crews', kind: 'Crew', namespaced: true },
  { name: 'moots', kind: 'Moot', namespaced: false }, { name: 'mootarchetypes', kind: 'MootArchetype', namespaced: false }, { name: 'crewarchetypes', kind: 'CrewArchetype', namespaced: false },
] });
const list = (...items: Manifest[]): string => JSON.stringify({ items });

function cluster(routes: Record<string, string | Error>): KubeTransport {
  return { request: async (_m: string, p: string) => {
    if (p.endsWith('/v1alpha1')) return KINDS;
    const hit = Object.entries(routes).find(([k]) => p.endsWith(k));
    if (!hit) return list();
    if (hit[1] instanceof Error) throw hit[1];
    return hit[1];
  } } as KubeTransport;
}
const full = (over: Record<string, string | Error> = {}): Record<string, string | Error> => ({
  '/promptmodules': list(archFile('moot-archetype', 'commons', 'ma.md', 'ma'), archFile('crew-archetype', 'panel', 'part.md', 'part'), archFile('crew-archetype', 'panel', 'open.md', 'open', 'coordinator')),
  '/agents': list(agent('boss', 'coordinator'), agent('poet', 'poet')),
  '/crews': list(crewNamed()), '/moots': list(mootNamed()),
  '/mootarchetypes': list(mootArchetype('commons')), '/crewarchetypes': list(crewArchetype('panel', ['coordinator'])),
  ...over,
});

describe('reading the archetypes from the cluster', () => {
  it('reads a live crew with the archetype layers, the install default note and the role note', async () => {
    const out = await readCluster(cluster(full()), crew, 'kubemoot');
    const boss = effectiveFor(out.files, 'boss');
    expect(boss.system.map((f) => f.file).sort()).toEqual(['ma.md', 'open.md', 'part.md']);
    expect(effectiveFor(out.files, 'poet').system.map((f) => f.file).sort()).toEqual(['ma.md', 'part.md']);
    expect(out.archetypes?.summary).toBe('commons (install default) / panel (install default)');
    expect(Object.keys(out.archetypes?.roleNotes ?? {})).toEqual(['poet']);
  });

  it('uses the settings defaults, a named archetype and the Moot allow-list', async () => {
    const routes = full({ '/crews': list(crewNamed('hierarchy')), '/moots': list(mootNamed('swarm', ['debate'])), '/crewarchetypes': list(crewArchetype('debate', [])), '/mootarchetypes': list(mootArchetype('swarm')) });
    const a = await readArchetypes(cluster(routes), await discoverKinds(cluster(routes)), { crew: 'c', namespace: NS });
    expect(a).toMatchObject({ moot: { name: 'swarm', installed: true }, crew: { name: 'debate', refused: 'hierarchy', installed: true } });
    const other = await readArchetypes(cluster(full()), await discoverKinds(cluster(full())), { crew: 'c', namespace: NS }, { moot: 'tribe', crew: 'cell' });
    expect(other).toMatchObject({ moot: { name: 'tribe', installed: false }, crew: { name: 'cell', installed: false } });
  });

  it('has no archetype layers when the cluster serves no archetype kinds, or an archetype list fails', async () => {
    const old = { request: async (_m: string, p: string) => (p.endsWith('/v1alpha1') ? JSON.stringify({ resources: [{ name: 'promptmodules', kind: 'PromptModule', namespaced: true }, { name: 'agents', kind: 'Agent', namespaced: true }] }) : list()) } as KubeTransport;
    expect(await readArchetypes(old, await discoverKinds(old), { crew: 'c', namespace: NS })).toBeUndefined();
    const broken = cluster(full({ '/crewarchetypes': new Error('forbidden') }));
    expect(await readArchetypes(broken, await discoverKinds(broken), { crew: 'c', namespace: NS })).toBeUndefined();
    expect((await readCluster(broken, crew, 'kubemoot')).archetypes).toBeUndefined();
  });

  it('falls back to the defaults when the Moot or Crew cannot be read', async () => {
    const t = cluster(full({ '/moots': new Error('forbidden'), '/crews': new Error('forbidden') }));
    expect(await readArchetypes(t, await discoverKinds(t), { crew: 'c', namespace: NS })).toMatchObject({ moot: { defaulted: true }, crew: { defaulted: true } });
  });

  it('reads the archetype files of a workspace chart from its rendered Crew and agents, by role', async () => {
    const rendered = [crewNamed('panel'), agent('boss', 'coordinator'), agent('poet', 'poet')];
    const out = await readLocalArchetypes(cluster(full()), rendered, 'kubemoot');
    expect(effectiveFor(out.files, 'boss').system.map((f) => f.file).sort()).toEqual(['ma.md', 'open.md', 'part.md']);
    expect(effectiveFor(out.files, 'poet').system.map((f) => f.file).sort()).toEqual(['ma.md', 'part.md']);
    expect(out.archetypes?.summary).toBe('commons (install default) / panel');
    expect(Object.keys(out.archetypes?.roleNotes ?? {})).toEqual(['poet']);
  });

  it('gives a chart nothing when the archetypes cannot be read, and the defaults when it has no Crew', async () => {
    expect(await readLocalArchetypes(cluster(full({ '/mootarchetypes': new Error('x') })), [agent('a')], 'kubemoot')).toEqual({ files: [] });
    const out = await readLocalArchetypes(cluster(full()), [agent('boss', 'coordinator')], 'kubemoot');
    expect(out.archetypes?.summary).toBe('commons (install default) / panel (install default)');
  });
});
