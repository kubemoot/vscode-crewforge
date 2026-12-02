/** API server paths for Kubernetes resources CrewForge reads. */

const DNS_LABEL = /^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/;

/** Returns value when it is a valid Kubernetes name (DNS label), else throws naming the kind. */
export function checkName(kind: string, value: string): string {
  if (!DNS_LABEL.test(value) || value.length > 63) {
    throw new Error(`${kind} "${value}" is not a valid Kubernetes name`);
  }
  return value;
}

/** Why value is not a valid Kubernetes name, or undefined when it is; for input validation. */
export function nameProblem(kind: string, value: string): string | undefined {
  try {
    checkName(kind, value.trim());
    return undefined;
  } catch (err) {
    return (err as Error).message;
  }
}

/** Every Crew the credentials can list, across namespaces. */
export const CREWS_PATH = '/apis/kubemoot.ai/v1alpha1/crews';

/** One Crew. */
export function crewPath(namespace: string, crew: string): string {
  return `${namespacedCrewsPath(namespace)}/${encodeURIComponent(crew)}`;
}

/** Crews in one namespace. */
export function namespacedCrewsPath(namespace: string): string {
  return `/apis/kubemoot.ai/v1alpha1/namespaces/${checkName('namespace', namespace)}/crews`;
}

/** The one name a Moot has: a namespace holds at most one, and the API server refuses any other. */
export const MOOT_NAME = 'moot';

/** The Moot of a namespace. */
export function mootPath(namespace: string): string {
  return `${namespacedMootsPath(namespace)}/${MOOT_NAME}`;
}

/** Moots in one namespace. */
export function namespacedMootsPath(namespace: string): string {
  return `/apis/kubemoot.ai/v1alpha1/namespaces/${checkName('namespace', namespace)}/moots`;
}

/** Every Moot the credentials can list, across namespaces. */
export const MOOTS_PATH = '/apis/kubemoot.ai/v1alpha1/moots';
