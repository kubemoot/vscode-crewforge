import { checkName, MOOTS_CLUSTER_PATH, mootPath } from '../k8s/paths';
import { readMootByName, type MootCondition, type MootObject } from '../k8s/moot';
import { KubeError, type KubeTransport } from '../k8s/request';
import { KUBEMOOT_GROUP } from '../source/manifests';
import { MOOT_KIND } from './manifest';

/** A namespace pattern: lowercase letters, digits and hyphens with exactly one `*`, which stands for the Moot's name. */
export function patternProblem(value: string, name?: string): string | undefined {
  const v = value.trim();
  if (!v) return undefined;
  if (!/^[a-z0-9*-]+$/.test(v) || v.split('*').length !== 2) return 'The pattern holds lowercase letters, digits and hyphens, and exactly one *, which stands for the Moot\'s name.';
  if (name) {
    const result = v.replaceAll('*', name);
    if (result.length > 63 || !/^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/.test(result)) return `The pattern gives "${result}", which is not a valid namespace name.`;
  }
  return undefined;
}

/** The Moot a new one starts as: cluster scoped, identity required, no anonymous caller, person memory off. */
export function secureMoot(name: string, namespacePattern?: string): Record<string, unknown> {
  return {
    apiVersion: `${KUBEMOOT_GROUP}/v1alpha1`,
    kind: MOOT_KIND,
    metadata: { name },
    spec: { ...(namespacePattern ? { namespacePattern } : {}), door: { access: { allowAnonymous: false } }, memory: { personScope: { enabled: false } } },
  };
}

/** What creating a Moot did. */
export interface NewMootResult {
  /** False when a Moot of that name already existed, which is left as it is. */
  mootCreated: boolean;
}

/**
 * Creates the cluster-scoped Moot `name` with the secure defaults; an existing Moot is not touched. The operator makes the
 * Moot's namespace: CrewForge creates and changes no namespace.
 */
export async function createMoot(client: KubeTransport, name: string, namespacePattern?: string): Promise<NewMootResult> {
  checkName('Moot name', name);
  try {
    await client.request('POST', MOOTS_CLUSTER_PATH, secureMoot(name, namespacePattern?.trim() || undefined));
    return { mootCreated: true };
  } catch (err) {
    if (err instanceof KubeError && err.status === 409) return { mootCreated: false };
    if (err instanceof KubeError && err.status === 403) throw new Error(`Your account may not create a Moot named ${name} (create on moots). CrewForge changed nothing.`, { cause: err });
    throw err;
  }
}

/** How a wait for a Moot's namespace is paced: a pause between reads, and the most reads before giving up (a safety net, not flow control). */
export interface WaitOptions {
  pause?: (ms: number) => Promise<void>;
  reads?: number;
  intervalMs?: number;
}

/**
 * The namespace a Moot owns, once the operator has made it (status.namespace). Each read is a state: a namespace is the answer,
 * `NamespaceAvailable=False` is thrown with the operator's words (the pattern's namespace exists and is not this Moot's), and
 * anything else is read again.
 */
export async function waitForNamespace(client: KubeTransport, name: string, options: WaitOptions = {}): Promise<string> {
  const { pause = sleep, reads = 60, intervalMs = 1000 } = options;
  for (let read = 0; read < reads; read++) {
    const { namespace, refused } = namespaceOf(await readMootByName(client, name));
    if (namespace) return namespace;
    if (refused) throw new Error(refusal(name, refused));
    await pause(intervalMs);
  }
  throw new Error(`The Moot ${name} has no namespace yet: the operator has not made it. Check the operator and try again; nothing was deployed. A Moot left without a namespace can be removed with kubectl delete moot ${name}.`);
}

/** What a read Moot says of its namespace: the one it owns, or the condition that refuses it one. */
function namespaceOf(moot: MootObject | undefined): { namespace?: string; refused?: MootCondition } {
  const refused = moot?.status?.conditions?.find((c) => c.type === 'NamespaceAvailable' && c.status === 'False');
  return { namespace: moot?.status?.namespace, refused };
}

const sleep = (ms: number): Promise<void> => new Promise<void>((r) => setTimeout(r, ms));

/** What the operator said when it refused the Moot its namespace. */
function refusal(name: string, condition: MootCondition): string {
  const why = [condition.reason ?? 'refused', condition.message].filter(Boolean).join(': ');
  return `The Moot ${name} cannot have its namespace: ${why}. Nothing was deployed. Remove the Moot with kubectl delete moot ${name}, or fix the pattern and make it again.`;
}

/** The delete a Moot's removal sends: the Moot resource only; the operator removes its crews, data and namespace. */
export async function deleteMoot(client: KubeTransport, name: string): Promise<void> {
  try {
    await client.request('DELETE', mootPath(name));
  } catch (err) {
    if (err instanceof KubeError && err.status === 404) return;
    if (err instanceof KubeError && err.status === 403) throw new Error(`Your account may not delete the Moot ${name} (delete on moots, name ${name}). CrewForge changed nothing.`, { cause: err });
    throw err;
  }
}
