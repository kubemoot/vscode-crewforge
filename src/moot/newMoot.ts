import { mootPath } from '../k8s/paths';
import { KubeError, type KubeTransport } from '../k8s/request';

/** A namespace pattern: lowercase letters, digits and hyphens with exactly one `*`, which stands for the Moot's name. */
export function patternProblem(value: string, name?: string): string | undefined {
  const v = value.trim();
  if (!v) return undefined;
  if (!/^[a-z0-9*-]+$/.test(v) || v.split('*').length !== 2) return 'The pattern holds lowercase letters, digits and hyphens, and exactly one *, which stands for the Moot\'s name.';
  if (name) {
    const result = v.replaceAll('*', name);
    if (result.length > 63 || !/^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/.test(result)) return `The pattern gives "${result}", which is not a valid name for a Moot's space.`;
  }
  return undefined;
}

/** The delete a Moot's removal sends: the Moot resource only; the operator removes its crews and data. */
export async function deleteMoot(client: KubeTransport, name: string): Promise<void> {
  try {
    await client.request('DELETE', mootPath(name));
  } catch (err) {
    if (err instanceof KubeError && err.status === 404) return;
    if (err instanceof KubeError && err.status === 403) throw new Error(`Your account may not delete the Moot ${name} (delete on moots, name ${name}). CrewForge changed nothing.`, { cause: err });
    throw err;
  }
}
