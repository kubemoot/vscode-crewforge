import { checkName, MOOT_NAME, namespacedMootsPath } from '../k8s/paths';
import { KubeError, type KubeTransport } from '../k8s/request';
import { KUBEMOOT_GROUP } from '../source/manifests';
import { MOOT_KIND } from './manifest';

/** The named namespace is not on the cluster; CrewForge creates no namespaces, so nothing was changed. */
export class MootNamespaceMissingError extends Error {
  constructor(name: string) {
    super(`There is no ${name} on this cluster to make a Moot in. CrewForge does not create namespaces: ask for ${name} to be created, or deploy to a Moot that exists. Nothing was changed.`);
    this.name = 'MootNamespaceMissingError';
  }
}

/** Whether the namespace is there: true, false, or undefined when the account may not read namespaces. */
async function exists(client: KubeTransport, namespace: string): Promise<boolean | undefined> {
  try {
    await client.request('GET', `/api/v1/namespaces/${namespace}`);
    return true;
  } catch (err) {
    if (err instanceof KubeError && err.status === 404) return false;
    if (err instanceof KubeError && err.status === 403) return undefined;
    throw err;
  }
}

/** The Moot a new one starts as: identity required, no anonymous caller, person memory off. */
export function secureMoot(namespace: string): Record<string, unknown> {
  return {
    apiVersion: `${KUBEMOOT_GROUP}/v1alpha1`,
    kind: MOOT_KIND,
    metadata: { name: MOOT_NAME, namespace },
    spec: { door: { access: { allowAnonymous: false } }, memory: { personScope: { enabled: false } } },
  };
}

/** What creating a Moot did. */
export interface NewMootResult {
  /** False when the namespace already had its Moot, which is left as it is. */
  mootCreated: boolean;
}

/**
 * Creates the Moot named moot with the secure defaults in an existing namespace; an existing Moot
 * is not touched. A namespace that is not there is said plainly, and nothing is changed.
 */
export async function createMoot(client: KubeTransport, namespace: string): Promise<NewMootResult> {
  checkName('namespace', namespace);
  if ((await exists(client, namespace)) === false) throw new MootNamespaceMissingError(namespace);
  try {
    await client.request('POST', namespacedMootsPath(namespace), secureMoot(namespace));
    return { mootCreated: true };
  } catch (err) {
    if (err instanceof KubeError && err.status === 409) return { mootCreated: false };
    if (err instanceof KubeError && err.status === 403) throw new Error(`Your account may not create a Moot named ${namespace} (create on moots). CrewForge changed nothing.`, { cause: err });
    throw err;
  }
}
