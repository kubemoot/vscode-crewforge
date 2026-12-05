/** API server paths for Kubernetes resources CrewForge reads. */

const DNS_LABEL = /^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/;

/** Returns value when it is a valid Kubernetes name (DNS label), else throws naming the kind. */
export function checkName(kind: string, value: string): string {
  if (!DNS_LABEL.test(value) || value.length > 63) {
    throw new Error(`${kind} "${value}" is not a valid Kubernetes name`);
  }
  return value;
}

/** Where Kubernetes states what a name may be. */
export const NAMES_URL = 'https://kubernetes.io/docs/concepts/overview/working-with-objects/names/#names';

/** The rule for a name, in one line. */
export const NAME_RULE = 'use lowercase letters, digits and hyphens, start and end with a letter or digit, at most 63 characters';

/** What is wrong with a Moot's name (surrounding space is ignored), or undefined: the one check every place that takes a Moot name uses. */
export function mootNameProblem(name: string): string | undefined {
  return nameProblem('Moot name', name.trim());
}

/** Why value is not a valid Kubernetes name, or undefined when it is; for input validation. The message states the rule in one line. */
export function nameProblem(kind: string, value: string): string | undefined {
  if (value.trim() === '') return 'Enter a name.';
  try {
    checkName(kind, value.trim());
    return undefined;
  } catch (err) {
    return `${(err as Error).message}: ${NAME_RULE}.`;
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

/** One Moot, which is cluster scoped and named for its project. */
export function mootPath(name: string): string {
  return `${MOOTS_CLUSTER_PATH}/${checkName('Moot name', name)}`;
}

/** Every Moot, cluster wide: for an account that holds a cluster-wide grant on moots. */
export const MOOTS_CLUSTER_PATH = '/apis/kubemoot.ai/v1alpha1/moots';

/** The Moots the caller may view, as the operator's reports API lists them: a MootList of full Moots. */
export const MOOTS_PATH = '/apis/reports.kubemoot.ai/v1alpha1/moots';
