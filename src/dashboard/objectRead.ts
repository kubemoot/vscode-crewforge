import { KubeError, type KubeTransport } from '../k8s/request';
import { clusterPath, objectPath, type KubemootKind } from '../source/live';
import type { Located } from '../source/locate';
import type { Manifest } from '../source/manifests';
import type { SourceEntry } from '../source/service';
import { errorText } from '../views/errors';
import type { ObjectTarget, ObjectView } from './objectPage';

/** Where a leaf's page reads from. */
export interface ObjectReads {
  client: KubeTransport;
  kinds(client: KubeTransport): Promise<Map<string, KubemootKind>>;
  /** The objects a source renders, where each starts in its files. */
  located(entry: SourceEntry): Promise<Located[]>;
  /** The Moot's space a source is deployed in, when it is. */
  deployedIn(entry: SourceEntry): Promise<string | undefined>;
}

const NO_SOURCE = 'No local source is open for this crew, so there is nothing to show from it.';

/** The live object by kind and name, or why it cannot be shown. A 404 is "not deployed", never an error. */
async function readLive(reads: ObjectReads, target: ObjectTarget): Promise<Pick<ObjectView, 'live' | 'noLive'>> {
  if (target.namespace === undefined) return { noLive: `${target.name} is not deployed in any Moot CrewForge reads.` };
  try {
    const kind = (await reads.kinds(reads.client)).get(target.kind);
    if (!kind) return { noLive: `The cluster does not serve ${target.kind} among the Kubemoot kinds, so CrewForge cannot read it.` };
    const path = kind.namespaced ? objectPath(kind, target.namespace, target.name) : clusterPath(kind, target.name);
    return { live: JSON.parse(await reads.client.request('GET', path)) as Manifest };
  } catch (err) {
    if (err instanceof KubeError && err.status === 404) return { noLive: `${target.kind} ${target.name} is not on the cluster.` };
    if (err instanceof KubeError && err.status === 403) return { noLive: `No permission to read ${target.kind} ${target.name}.` };
    return { noLive: `Cannot read ${target.kind} ${target.name}: ${errorText(err)}` };
  }
}

/** The objects of the source that are this one, by kind and name. */
async function readSource(reads: ObjectReads, target: ObjectTarget, entry?: SourceEntry): Promise<Pick<ObjectView, 'located' | 'noSource'>> {
  if (!entry) return { noSource: NO_SOURCE };
  try {
    const all = await reads.located(entry);
    return { located: all.filter((l) => l.manifest.kind === target.kind && l.manifest.metadata.name === target.name) };
  } catch (err) {
    return { noSource: `Cannot read the source: ${errorText(err)}` };
  }
}

/** Reads what the page of a leaf object shows. A source leaf that is deployed has its Moot found from the deployment. */
export async function readObject(reads: ObjectReads, target: ObjectTarget, entry?: SourceEntry): Promise<ObjectView> {
  const namespace = target.namespace ?? (entry ? await reads.deployedIn(entry).catch(() => undefined) : undefined);
  const known: ObjectTarget = { ...target, namespace };
  return { target: known, ...(await readSource(reads, known, entry)), ...(await readLive(reads, known)) };
}
