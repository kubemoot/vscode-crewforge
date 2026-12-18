import { describe, expect, it } from 'vitest';
import type { KubeTransport } from '../src/k8s/request';
import { archetypeModulesFor, archetypeOf, archetypeSummary, mootOfNamespace, resolveArchetypes, rolesOf, roleNote, type Archetypes } from '../src/prompts/archetype';
import { effectiveFor, replacedBy } from '../src/prompts/merge';
import { layerRank, rankOf } from '../src/prompts/model';
import { previewOf, sectionMarker } from '../src/prompts/preview';
import { readArchetypes, readCluster } from '../src/prompts/read';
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
const cond = (message: string, status = 'True'): Record<string, unknown> => ({ type: 'ArchetypeResolved', status, message });
/** A Moot as the operator reports it: the archetype that applies in status, with the ArchetypeResolved message. */
const mootNamed = (archetype = '', message = 'MootArchetype "commons" applies'): Manifest => obj('Moot', 'm', {}, { status: { namespace: NS, archetype, conditions: [cond(message)] } });
const crewNamed = (archetype = '', message = 'CrewArchetype "panel" applies'): Manifest => obj('Crew', 'c', {}, { status: { archetype, conditions: [cond(message)] } }, NS);
const crewArchetype = (name: string, roles: string[]): Manifest => obj('CrewArchetype', name, { roles: roles.map((r) => ({ name: r })) });
const mootArchetype = (name: string): Manifest => obj('MootArchetype', name);
const prompt = (name: string, namespace: string, labels: Record<string, string>, file: string, content: string): Manifest => ({ apiVersion: 'kubemoot.ai/v1alpha1', kind: 'PromptModule', metadata: { name, namespace, labels }, spec: { file, content } });
const archFile = (layer: string, archetype: string, file: string, content: string, role?: string): Manifest => prompt(`${archetype}-${role ?? 'any'}-${file}`, OPS, { 'kubemoot.ai/layer': layer, 'kubemoot.ai/archetype': archetype, ...(role ? { 'kubemoot.ai/role': role } : {}) }, file, content);
const agent = (name: string, discussRole?: string): Manifest => ({ apiVersion: 'kubemoot.ai/v1alpha1', kind: 'Agent', metadata: { name, namespace: NS, labels: { 'kubemoot.ai/crew': 'c' } }, spec: discussRole ? { discussRole } : {} });
const panel = (roles = ['coordinator', 'analyst']): Archetypes => resolveArchetypes({ moot: mootNamed('commons'), crew: crewNamed('panel'), crewArchetypes: [crewArchetype('panel', roles)] });
const system = (mods: Manifest[], agents: Manifest[], who: string, a: Archetypes | undefined = panel()): string => effectiveFor(clusterPrompts(mods, agents, crew, OPS, a).files, who).system.map((f) => f.body).join('\n\n');

describe('the archetypes the operator reports (status.archetype)', () => {
  it('reads the names from the status of the Moot and the Crew, and an empty name when there is none', () => {
    expect(archetypeOf(crewNamed('debate'))).toBe('debate');
    expect(archetypeOf(crewNamed(''))).toBe('');
    // Until the status carries it, the name the Crew declares in spec.archetype stands, and the status wins when both are set.
    expect(archetypeOf(obj('Crew', 'c', { archetype: { name: 'ring' } }))).toBe('ring');
    expect(archetypeOf(obj('Crew', 'c', { archetype: { name: 'ring' } }, { status: { archetype: 'debate' } }))).toBe('debate');
    expect(archetypeOf(obj('Crew', 'c'))).toBe('');
    expect(archetypeOf(undefined)).toBe('');
    const a = resolveArchetypes({ moot: mootNamed('swarm'), crew: crewNamed('debate'), crewArchetypes: [crewArchetype('debate', ['judge'])] });
    expect(a).toMatchObject({ moot: 'swarm', crew: 'debate', roles: ['judge'] });
    expect(archetypeSummary(a)).toBe('swarm / debate');
  });

  it('works nothing out itself: a Crew with no spec.archetype takes whatever the status says', () => {
    expect(resolveArchetypes({ crew: crewNamed('whatever-the-operator-chose'), crewArchetypes: [] }).crew).toBe('whatever-the-operator-chose');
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
  it("shows the operator's ArchetypeResolved message as it is: install default, not allowed, not installed", () => {
    const defaulted = 'spec.archetype names no CrewArchetype, so the install\'s default "panel" applies; name one to choose how it is coordinated';
    const refused = 'CrewArchetype "hierarchy" is not in the Moot\'s allowedCrewArchetypes; "debate" applies instead';
    const a = resolveArchetypes({ moot: mootNamed('commons', 'MootArchetype "commons" is not installed, so no archetype files reach the agents'), crew: crewNamed('debate', refused), crewArchetypes: [] });
    expect(a.notes).toEqual(['MootArchetype "commons" is not installed, so no archetype files reach the agents', refused]);
    expect(resolveArchetypes({ crew: crewNamed('panel', defaulted), crewArchetypes: [] }).notes[1]).toBe(defaulted);
  });

  it('says why no archetype layer is shown when the status carries no name or no message (an older operator, or nothing resolves)', () => {
    const a = resolveArchetypes({ moot: obj('Moot', 'm'), crew: obj('Crew', 'c'), crewArchetypes: [] });
    expect(a).toMatchObject({ moot: '', crew: '' });
    expect(a.notes[0]).toMatch(/reports no MootArchetype for this Moot.*older operator/);
    expect(a.notes[1]).toMatch(/reports no CrewArchetype for this Crew/);
    expect(resolveArchetypes({ crewArchetypes: [] }).notes[0]).toMatch(/for this Moot/);
    expect(archetypeSummary(a)).toBe('none / none');
  });

  const rolePlay = (spec: Record<string, unknown>, conditions?: unknown[]): Manifest => ({ ...agent('x'), spec, status: { conditions } } as Manifest);

  it("reads the Agent's ArchetypeRole condition when it carries one", () => {
    const flagged = rolePlay({ discussRole: 'poet' }, [{ type: 'ArchetypeRole', status: 'False', reason: 'ArchetypeRoleUnknown', message: 'CrewArchetype "panel" declares no role "poet"' }]);
    expect(roleNote(panel(), flagged)).toBe('CrewArchetype "panel" declares no role "poet"');
  });

  it('works out an undeclared role when there is no condition, and notes nothing for a declared role, no role or no archetype', () => {
    expect(roleNote(panel(), rolePlay({ discussRole: 'poet' }))).toMatch(/declares no role "poet"/);
    expect(roleNote(panel(), rolePlay({ discussRole: 'coordinator' }))).toBeUndefined();
    expect(roleNote(panel(), rolePlay({}))).toBeUndefined();
    expect(roleNote(panel([]), rolePlay({ discussRole: 'poet' }))).toBeUndefined();
    expect(roleNote(resolveArchetypes({ crewArchetypes: [] }), rolePlay({ discussRole: 'poet' }))).toBeUndefined();
  });

  it('falls back to the generic text when a False ArchetypeRole condition has no message', () => {
    expect(roleNote(panel(), rolePlay({ discussRole: 'poet' }, [{ type: 'ArchetypeRole', status: 'False', message: '' }]))).toMatch(/declares no role "poet"/);
    expect(roleNote(panel(), rolePlay({}, [{ type: 'ArchetypeRole', status: 'False' }]))).toMatch(/declares no role ""/);
  });

  it('trusts a cleared condition: a present ArchetypeRole condition that is not False means the role is declared', () => {
    expect(roleNote(panel(), rolePlay({ discussRole: 'poet' }, [{ type: 'ArchetypeRole', status: 'True', message: 'ok' }]))).toBeUndefined();
  });
});

describe('which modules make the archetype layers', () => {
  const mods = [archFile('moot-archetype', 'commons', 'asking.md', 'a'), archFile('moot-archetype', 'other', 'x.md', 'x'), archFile('crew-archetype', 'panel', 'part.md', 'p'), archFile('crew-archetype', 'panel', 'open.md', 'o', 'coordinator'), archFile('crew-archetype', 'panel', 'craft.md', 'c', 'analyst'), archFile('crew-archetype', 'debate', 'd.md', 'd'), prompt('wrong-ns', 'elsewhere', { 'kubemoot.ai/layer': 'moot-archetype', 'kubemoot.ai/archetype': 'commons' }, 'w.md', 'w')];
  const names = (role?: string): string[] => archetypeModulesFor(mods, OPS, panel(), agent('x', role)).map((m) => String(m.spec && (m.spec as { file: string }).file)).sort();

  it('takes the Moot archetype files, the role-less crew files and the agent role files, from the operator namespace only', () => {
    expect(names('coordinator')).toEqual(['asking.md', 'open.md', 'part.md']);
    expect(names('analyst')).toEqual(['asking.md', 'craft.md', 'part.md']);
  });

  it('adds no file for a side the operator names no archetype for', () => {
    const none = resolveArchetypes({ crewArchetypes: [] });
    expect(archetypeModulesFor(mods, OPS, none, agent('x', 'coordinator'))).toEqual([]);
    expect(archetypeModulesFor(mods, OPS, { ...none, crew: 'panel' }, agent('x')).map((m) => m.metadata.name)).toEqual(['panel-any-part.md']);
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
    expect(text).toContain('MootArchetype "commons" applies');
    expect(text.indexOf('ma')).toBeLessThan(text.indexOf('open'));
  });

  it('has no Archetypes section without notes', () => {
    expect(previewOf(effectiveFor(files.files, 'boss'), 'c')).not.toContain('## Archetypes');
  });

  it('lists the archetype layers with their files and role, an Archetypes row, and the role note on an agent row', () => {
    const rows = crewItems({ ...files, skills: [] }, 'k');
    expect(rows.map((r) => r.label)).toEqual(['Archetypes', 'Moot archetype', 'Crew archetype', 'boss', 'poet']);
    expect(rows[0]).toMatchObject({ description: 'commons / panel' });
    expect(rows[0].tooltip).toContain('CrewArchetype "panel" applies');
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
  '/crews': list(crewNamed('panel')), '/moots': list(mootNamed('commons')),
  '/mootarchetypes': list(mootArchetype('commons')), '/crewarchetypes': list(crewArchetype('panel', ['coordinator'])),
  ...over,
});

describe('reading the archetypes from the cluster', () => {
  it('reads a live crew with the archetype layers, the operator message and the role note', async () => {
    const out = await readCluster(cluster(full()), crew, 'kubemoot');
    expect(effectiveFor(out.files, 'boss').system.map((f) => f.file).sort()).toEqual(['ma.md', 'open.md', 'part.md']);
    expect(effectiveFor(out.files, 'poet').system.map((f) => f.file).sort()).toEqual(['ma.md', 'part.md']);
    expect(out.archetypes?.summary).toBe('commons / panel');
    expect(out.archetypes?.notes).toEqual(['MootArchetype "commons" applies', 'CrewArchetype "panel" applies']);
    expect(Object.keys(out.archetypes?.roleNotes ?? {})).toEqual(['poet']);
  });

  it('follows the status: another archetype, and none when the operator names none', async () => {
    const other = full({ '/crews': list(crewNamed('debate')), '/crewarchetypes': list(crewArchetype('debate', [])) });
    const a = await readArchetypes(cluster(other), await discoverKinds(cluster(other)), { crew: 'c', namespace: NS });
    expect(a.archetypes).toMatchObject({ moot: 'commons', crew: 'debate', roles: [] });
    const silent = full({ '/crews': list(obj('Crew', 'c', {}, {}, NS)), '/moots': list(obj('Moot', 'm', {}, { status: { namespace: NS } })) });
    const out = await readCluster(cluster(silent), crew, 'kubemoot');
    expect(out.files).toEqual([]);
    expect(out.archetypes?.summary).toBe('none / none');
    expect(out.archetypes?.notes[0]).toMatch(/older operator/);
  });

  it('has no archetype layers and no problem when the cluster serves no archetype kinds', async () => {
    const old = { request: async (_m: string, p: string) => (p.endsWith('/v1alpha1') ? JSON.stringify({ resources: [{ name: 'promptmodules', kind: 'PromptModule', namespaced: true }, { name: 'agents', kind: 'Agent', namespaced: true }] }) : list()) } as KubeTransport;
    expect(await readArchetypes(old, await discoverKinds(old), { crew: 'c', namespace: NS })).toEqual({});
    expect((await readCluster(old, crew, 'kubemoot')).archetypes).toBeUndefined();
  });

  it('says so, as a problem and as the note of the row, when the CrewArchetype list cannot be read', async () => {
    const broken = cluster(full({ '/crewarchetypes': new Error('forbidden') }));
    const read = await readArchetypes(broken, await discoverKinds(broken), { crew: 'c', namespace: NS });
    expect(read).toEqual({ problem: expect.stringContaining('could not be read (') });
    const out = await readCluster(broken, crew, 'kubemoot');
    expect(out.problem).toMatch(/archetypes could not be read.*forbidden/);
    expect(out.archetypes).toMatchObject({ summary: 'not read', notes: [expect.stringContaining('forbidden')] });
    expect(effectiveFor(out.files, 'boss').system.map((f) => f.file)).toEqual([]);
  });

  it('says a failed read of the Moot or the Crew failed, not that the operator reports none', async () => {
    const t = cluster(full({ '/moots': new Error('moots forbidden'), '/crews': new Error('crews forbidden') }));
    const read = await readArchetypes(t, await discoverKinds(t), { crew: 'c', namespace: NS });
    expect(read.archetypes).toMatchObject({ moot: '', crew: '' });
    expect(read.archetypes?.notes[0]).toMatch(/Moot could not be read \(moots forbidden\)/);
    expect(read.archetypes?.notes[1]).toMatch(/Crew could not be read \(crews forbidden\)/);
    expect(read.archetypes?.notes.join(' ')).not.toMatch(/older operator/);
    const onlyMoot = cluster(full({ '/moots': new Error('x') }));
    const mixed = await readArchetypes(onlyMoot, await discoverKinds(onlyMoot), { crew: 'c', namespace: NS });
    expect(mixed.archetypes).toMatchObject({ moot: '', crew: 'panel' });
    expect(mixed.archetypes?.notes[1]).toBe('CrewArchetype "panel" applies');
  });
});
