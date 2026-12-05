import type { Connection } from '../connection';
import { confirmModal } from '../views/confirm';
import { listMoots } from '../k8s/moot';

/** The name of the Moot that runs in a namespace, or the namespace itself when no Moot object says otherwise. */
export async function mootNameIn(connection: Connection, namespace: string): Promise<string> {
  const moots = await listMoots(connection.client, []);
  return moots.find((m) => m.namespace === namespace)?.name ?? namespace;
}

/** The last step of a deploy: names the crew, the Moot and the cluster it goes to, and goes on only when the person says Deploy. */
export async function confirmDeploy(connection: Connection, crew: string, namespace: string): Promise<boolean> {
  const moot = await mootNameIn(connection, namespace);
  return confirmModal(`Deploy ${crew} to ${moot} (${connection.context})`, 'Deploy');
}
