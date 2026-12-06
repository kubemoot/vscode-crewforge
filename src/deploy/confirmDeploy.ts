import type { Connection } from '../connection';
import { confirmModal } from '../views/confirm';
import { listMoots } from '../k8s/moot';

/** The name of the Moot that runs in a namespace, or the namespace itself when no Moot object says otherwise. */
export async function mootNameIn(connection: Connection, namespace: string): Promise<string> {
  const moots = await listMoots(connection.client, []);
  return moots.find((m) => m.namespace === namespace)?.name ?? namespace;
}

/** What each channel is called to a person, and the steps it takes, so the one confirmation can say how many. */
export const CHANNEL_STEPS: Record<string, { label: string; steps: string[] }> = {
  helm: { label: 'a Helm chart', steps: ['stamp the release version where the chart holds the placeholder', 'install or upgrade the chart (helm upgrade --install)', "record who deployed it on the crew"] },
  bundle: { label: 'plain manifests', steps: ['render the manifests and stamp the release version', 'apply them (kubectl apply --server-side)', 'record who deployed it on the crew'] },
};

/**
 * The last step of a deploy: names the crew, the Moot, the cluster and the way it goes (when known), with the number of steps,
 * and goes on only when the person says Deploy. It is the one confirmation, asked after the Moot and the channel are chosen.
 */
export async function confirmDeploy(connection: Connection, crew: string, namespace: string, channel?: string): Promise<boolean> {
  const moot = await mootNameIn(connection, namespace);
  const how = channel ? CHANNEL_STEPS[channel] : undefined;
  if (!how) return confirmModal(`Deploy ${crew} to ${moot} (${connection.context})`, 'Deploy');
  const list = how.steps.map((s, i) => `${i + 1}. ${s}`).join('\n');
  return confirmModal(`Deploy ${crew} to ${moot} (${connection.context}) as ${how.label}`, 'Deploy', `Step 3 of 3. This deploy takes ${how.steps.length} steps:\n${list}`);
}
