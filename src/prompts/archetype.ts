import { objectOf, specOf, strings, text } from '../crew/values';
import type { Manifest } from '../source/manifests';
import { ARCHETYPE_LABEL, LAYER_LABEL, ROLE_LABEL } from './model';

/** The archetypes an install applies when a Moot or a Crew names none: the operator chart's archetypes.defaultMoot and defaultCrew. */
export interface ArchetypeDefaults {
  moot: string;
  crew: string;
}

/** What the operator uses when the chart passes no default (archetype_resolve.go). */
export const INSTALL_DEFAULTS: ArchetypeDefaults = { moot: 'commons', crew: 'panel' };

/** The archetype a Moot or a Crew resolves to, and why. */
export interface ArchetypeChoice {
  name: string;
  /** True when the resource named none and the install's default applies. */
  defaulted: boolean;
  /** The name the Crew asked for when the Moot's allowedCrewArchetypes does not list it; `name` is then the Moot's default. */
  refused?: string;
}

/** The two archetypes that apply to a crew, with whether each is installed and which roles the CrewArchetype declares. */
export interface Archetypes {
  moot: ArchetypeChoice & { installed: boolean };
  crew: ArchetypeChoice & { installed: boolean; roles: string[] };
}

const archetypeNameOf = (m: Manifest | undefined): string | undefined => text(objectOf(specOf(m ?? ({} as Manifest)).archetype).name);

/** The MootArchetype of a Moot: the one it names, else the install's default. */
export function chooseMootArchetype(moot: Manifest | undefined, defaults: ArchetypeDefaults = INSTALL_DEFAULTS): ArchetypeChoice {
  const named = archetypeNameOf(moot);
  return named ? { name: named, defaulted: false } : { name: defaults.moot, defaulted: true };
}

const allowedOf = (moot: Manifest | undefined): string[] => strings(specOf(moot ?? ({} as Manifest)).allowedCrewArchetypes);

/** The CrewArchetype a crew runs on when it names none or names one the Moot does not allow: the install default when the Moot allows it, else the first one listed. */
export function mootDefaultCrewArchetype(moot: Manifest | undefined, defaults: ArchetypeDefaults = INSTALL_DEFAULTS): string {
  const allowed = allowedOf(moot);
  return allowed.length === 0 || allowed.includes(defaults.crew) ? defaults.crew : allowed[0];
}

/** The CrewArchetype of a crew: the one it names when the Moot allows it, else the Moot's default. A crew that is not known takes the Moot's default. */
export function chooseCrewArchetype(crew: Manifest | undefined, moot: Manifest | undefined, defaults: ArchetypeDefaults = INSTALL_DEFAULTS): ArchetypeChoice {
  const fallback = mootDefaultCrewArchetype(moot, defaults);
  const named = archetypeNameOf(crew);
  if (!named) return { name: fallback, defaulted: true };
  const allowed = allowedOf(moot);
  return allowed.length > 0 && !allowed.includes(named) ? { name: fallback, defaulted: false, refused: named } : { name: named, defaulted: false };
}

/** The Moot that owns a namespace: the one whose status.namespace names it, as the operator finds it. */
export const mootOfNamespace = (moots: Manifest[], namespace: string): Manifest | undefined =>
  namespace === '' ? undefined : moots.find((m) => text(objectOf((m as { status?: unknown }).status).namespace) === namespace);

/** The names of the roles a CrewArchetype declares in spec.roles. */
export const rolesOf = (archetype: Manifest | undefined): string[] => {
  const roles = archetype ? specOf(archetype).roles : undefined;
  return Array.isArray(roles) ? roles.map((r: { name?: unknown }) => text(r?.name)).filter((n): n is string => n !== undefined) : [];
};

const hasName = (list: Manifest[], name: string): Manifest | undefined => list.find((m) => m.metadata.name === name);

/** The archetypes of a crew: its Crew and its Moot (either may be unknown) resolved against the installed archetypes. */
export function resolveArchetypes(input: { crew?: Manifest; moot?: Manifest; mootArchetypes: Manifest[]; crewArchetypes: Manifest[]; defaults?: ArchetypeDefaults }): Archetypes {
  const defaults = input.defaults ?? INSTALL_DEFAULTS;
  const moot = chooseMootArchetype(input.moot, defaults);
  const crew = chooseCrewArchetype(input.crew, input.moot, defaults);
  const crewArchetype = hasName(input.crewArchetypes, crew.name);
  return { moot: { ...moot, installed: hasName(input.mootArchetypes, moot.name) !== undefined }, crew: { ...crew, installed: crewArchetype !== undefined, roles: rolesOf(crewArchetype) } };
}

const KIND_MOOT = 'MootArchetype';
const KIND_CREW = 'CrewArchetype';

function noteOf(kind: string, c: ArchetypeChoice & { installed: boolean }): string {
  if (c.refused) return `${kind} ${c.refused} is not in the Moot's allowedCrewArchetypes; ${c.name} applies instead.`;
  if (!c.installed) return `${kind} ${c.name} is not installed, so no ${kind} files reach the agents.`;
  return c.defaulted ? `${kind} ${c.name} applies: spec.archetype names none, so this is the install default.` : `${kind} ${c.name} applies.`;
}

/** What to tell a person about the archetypes of a crew, one line for the MootArchetype and one for the CrewArchetype. */
export const archetypeNotes = (a: Archetypes): string[] => [noteOf(KIND_MOOT, a.moot), noteOf(KIND_CREW, a.crew)];

/** A short name for the crew's archetypes, for a row: `commons / panel`, with `(install default)` for a default used. */
export function archetypeSummary(a: Archetypes): string {
  const part = (c: ArchetypeChoice): string => `${c.name}${c.defaulted ? ' (install default)' : ''}`;
  return `${part(a.moot)} / ${part(a.crew)}`;
}

/**
 * The note for an agent whose discussRole the CrewArchetype does not declare, as the operator's ArchetypeRole condition says it,
 * or undefined when the agent has no role, the role is declared, or the archetype is not installed.
 */
export function roleNote(a: Archetypes, role: string | undefined): string | undefined {
  if (!role || !a.crew.installed || a.crew.roles.includes(role)) return undefined;
  return `CrewArchetype ${JSON.stringify(a.crew.name)} declares no role ${JSON.stringify(role)}, so the agent takes only the archetype's files that name no role (condition ArchetypeRole, reason ArchetypeRoleUnknown).`;
}

/**
 * The PromptModules of the operator's namespace that make the two archetype layers for an agent: the files of the MootArchetype,
 * the files of the CrewArchetype that name no role, and those of the agent's own role.
 */
export function archetypeModulesFor(modules: Manifest[], operatorNamespace: string, a: Archetypes, role: string | undefined): Manifest[] {
  const of = (layer: string, name: string): Manifest[] =>
    modules.filter((m) => (m.metadata.namespace ?? '') === operatorNamespace && m.metadata.labels?.[LAYER_LABEL] === layer && m.metadata.labels?.[ARCHETYPE_LABEL] === name);
  const crewFiles = of('crew-archetype', a.crew.name).filter((m) => {
    const own = m.metadata.labels?.[ROLE_LABEL] ?? '';
    return own === '' || own === role;
  });
  return [...of('moot-archetype', a.moot.name), ...crewFiles];
}
