import { objectOf, specOf, text } from '../crew/values';
import type { Manifest } from '../source/manifests';
import { ARCHETYPE_LABEL, CREW_ARCHETYPE_LAYER, LAYER_LABEL, MOOT_ARCHETYPE_LAYER, ROLE_LABEL } from './model';

/**
 * The archetypes that apply to a crew, as the operator resolved them: the names are read from `Moot.status.archetype` and
 * `Crew.status.archetype`, never worked out here. A name is empty when the operator reports none (an older operator, or the
 * archetype is not installed), and that side then has no archetype layer.
 */
export interface Archetypes {
  moot: string;
  crew: string;
  /** The roles the CrewArchetype declares, from its resource; empty when none is named. */
  roles: string[];
  /** The ArchetypeResolved message of the Moot and of the Crew, or why the operator names none. */
  notes: string[];
}

const RESOLVED = 'ArchetypeResolved';
const ROLE_CONDITION = 'ArchetypeRole';

const statusOf = (m: Manifest | undefined): Record<string, unknown> => objectOf(m?.status);

/** The archetype of a Crew or Moot: the one the operator reports in its status, else the one its spec names, or an empty name. */
export const archetypeOf = (m: Manifest | undefined): string => text(statusOf(m).archetype) ?? text(objectOf(objectOf(m?.spec).archetype).name) ?? '';

/** The condition of a resource's status with a type, when it has one. */
function conditionOf(m: Manifest | undefined, type: string): { status?: string; message?: string } | undefined {
  const list = statusOf(m).conditions;
  const found = Array.isArray(list) ? list.find((c: { type?: unknown }) => c?.type === type) : undefined;
  return found ? { status: text((found as { status?: unknown }).status), message: text((found as { message?: unknown }).message) } : undefined;
}

/** The Moot that owns a namespace: the one whose status.namespace names it, as the operator finds it. */
export const mootOfNamespace = (moots: Manifest[], namespace: string): Manifest | undefined => (namespace === '' ? undefined : moots.find((m) => text(statusOf(m).namespace) === namespace));

/** The names of the roles a CrewArchetype declares in spec.roles. */
export function rolesOf(archetype: Manifest | undefined): string[] {
  const roles = archetype ? specOf(archetype).roles : undefined;
  return Array.isArray(roles) ? roles.map((r: { name?: unknown }) => text(r?.name)).filter((n): n is string => n !== undefined) : [];
}

/** What to say about one resource: the operator's own ArchetypeResolved message, or that it reports no archetype. */
function noteFor(kind: string, m: Manifest | undefined, unread?: string): string {
  if (unread) return `The ${m?.kind ?? 'resource'} could not be read (${unread}), so its ${kind} is unknown and no ${kind} files are shown.`;
  const message = conditionOf(m, RESOLVED)?.message;
  if (message) return message;
  return `The operator reports no ${kind} for this ${m?.kind ?? 'resource'} (status.archetype is empty): an older operator, or none resolves, so no ${kind} files are shown.`;
}

/** The archetypes of a crew from the status of its Moot and Crew (either may be unknown) and the installed CrewArchetypes. */
export function resolveArchetypes(input: { crew?: Manifest; moot?: Manifest; crewArchetypes: Manifest[]; unread?: { crew?: string; moot?: string } }): Archetypes {
  const crew = archetypeOf(input.crew);
  const declared = input.crewArchetypes.find((a) => crew !== '' && a.metadata.name === crew);
  return { moot: archetypeOf(input.moot), crew, roles: rolesOf(declared), notes: [noteFor('MootArchetype', input.moot ?? ({ kind: 'Moot' } as Manifest), input.unread?.moot), noteFor('CrewArchetype', input.crew ?? ({ kind: 'Crew' } as Manifest), input.unread?.crew)] };
}

/** A short name for the crew's archetypes, for a row: `commons / panel`, and `none` for a side the operator names none for. */
export const archetypeSummary = (a: Archetypes): string => `${a.moot || 'none'} / ${a.crew || 'none'}`;

/** The discussion role of an Agent, from spec.discussRole. */
const roleOfAgent = (agent: Manifest): string | undefined => text(specOf(agent).discussRole);

/**
 * The note for an agent whose discussRole the CrewArchetype does not declare. The Agent's own ArchetypeRole condition says it
 * when the operator set one; otherwise it is worked out from the roles the CrewArchetype resource declares. Undefined when
 * the agent has no role, the role is declared, or no CrewArchetype applies.
 */
export function roleNote(a: Archetypes, agent: Manifest): string | undefined {
  const condition = conditionOf(agent, ROLE_CONDITION);
  const role = roleOfAgent(agent);
  if (condition) return condition.status === 'False' ? condition.message || undeclaredRole(a, role) : undefined;
  return role && a.crew !== '' && a.roles.length > 0 && !a.roles.includes(role) ? undeclaredRole(a, role) : undefined;
}

const undeclaredRole = (a: Archetypes, role: string | undefined): string => `CrewArchetype ${JSON.stringify(a.crew)} declares no role ${JSON.stringify(role ?? '')}, so the agent takes only the archetype's files that name no role.`;

/**
 * The PromptModules of the operator's namespace that make the two archetype layers for an agent: the files of the MootArchetype,
 * the files of the CrewArchetype that name no role, and those of the agent's own role.
 */
export function archetypeModulesFor(modules: Manifest[], operatorNamespace: string, a: Archetypes, agent: Manifest): Manifest[] {
  const role = roleOfAgent(agent);
  const of = (layer: string, name: string): Manifest[] =>
    name === '' ? [] : modules.filter((m) => (m.metadata.namespace ?? '') === operatorNamespace && m.metadata.labels?.[LAYER_LABEL] === layer && m.metadata.labels?.[ARCHETYPE_LABEL] === name);
  const crewFiles = of(CREW_ARCHETYPE_LAYER, a.crew).filter((m) => {
    const own = m.metadata.labels?.[ROLE_LABEL] ?? '';
    return own === '' || own === role;
  });
  return [...of(MOOT_ARCHETYPE_LAYER, a.moot), ...crewFiles];
}
