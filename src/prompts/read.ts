import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { CREW_LABEL } from '../crew/details';
import type { KubeTransport } from '../k8s/request';
import { clusterPath, discoverKinds, listKind, type KubemootKind } from '../source/live';
import type { Manifest } from '../source/manifests';
import { errorText } from '../views/errors';
import type { PromptFile } from './model';
import { clusterPrompts, layerOf, localPrompts, moduleFile, type ChartFile, type ClusterCrew, type LocalSkill } from './sources';

const PROMPT_KIND = 'PromptModule';
const AGENT_KIND = 'Agent';
/** The folders of a chart that hold prompt files. */
const PROMPT_ROOTS = ['prompts', '.kubemoot'];
/** The deepest folder a chart's prompts are read from: the layout is at most prompts/agents/<agent>/<file>. */
const MAX_DEPTH = 4;

async function walk(dir: string, rel: string, depth: number): Promise<ChartFile[]> {
  if (depth > MAX_DEPTH) return [];
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
  const found = await Promise.all(
    entries.map(async (e): Promise<ChartFile[]> => {
      const next = `${rel}/${e.name}`;
      if (e.isDirectory()) return walk(path.join(dir, e.name), next, depth + 1);
      const file = path.join(dir, e.name);
      return e.isFile() ? [{ rel: next, path: file, text: await fs.readFile(file, 'utf8').catch(() => '') }] : [];
    }),
  );
  return found.flat();
}

/** The files under a chart's prompt folders, with their paths inside the chart. A chart without them has none. */
export async function chartFiles(root: string): Promise<ChartFile[]> {
  return (await Promise.all(PROMPT_ROOTS.map((d) => walk(path.join(root, d), d, 1)))).flat();
}

/** The prompts of a chart in the workspace, and the agents it renders (names are added by the caller from the rendered objects). */
export async function readLocal(root: string, agents: string[]): Promise<{ files: PromptFile[]; agents: string[]; skills: LocalSkill[] }> {
  const { files, skills } = localPrompts(await chartFiles(root));
  return { files, agents, skills };
}

async function listModules(client: KubeTransport, kind: KubemootKind, namespace: string): Promise<{ modules: Manifest[]; problem?: string }> {
  try {
    const body = JSON.parse(await client.request('GET', clusterPath(kind))) as { items?: Manifest[] };
    return { modules: (body.items ?? []).map((m) => ({ ...m, kind: PROMPT_KIND })) };
  } catch (err) {
    // An account limited to its namespace cannot list across the cluster: the Moot's own modules are still readable.
    return { modules: await listKind(client, kind, namespace), problem: `The base layer could not be read across the cluster (${errorText(err)}).` };
  }
}

/** The base-layer files of the cluster: the Kubemoot defaults, to compare a local crew's overrides against. Empty when they cannot be read. */
export async function readBase(client: KubeTransport): Promise<PromptFile[]> {
  const kinds = await discoverKinds(client);
  const kind = kinds.get(PROMPT_KIND);
  if (!kind) return [];
  const body = JSON.parse(await client.request('GET', clusterPath(kind))) as { items?: Manifest[] };
  return (body.items ?? []).filter((m) => layerOf(m).layer === 'base').map((m) => moduleFile({ ...m, kind: PROMPT_KIND }));
}

/** Reads a live crew's prompts: PromptModule and Agent objects only, never a ConfigMap or a Secret. */
export async function readCluster(client: KubeTransport, crew: { name: string; namespace: string }): Promise<ClusterCrew & { problem?: string }> {
  const kinds = await discoverKinds(client);
  const moduleKind = kinds.get(PROMPT_KIND);
  const agentKind = kinds.get(AGENT_KIND);
  if (!moduleKind || !agentKind) return { files: [], agents: [], problem: `The cluster does not serve ${moduleKind ? AGENT_KIND : PROMPT_KIND} objects.` };
  const [{ modules, problem }, agents] = await Promise.all([listModules(client, moduleKind, crew.namespace), listKind(client, agentKind, crew.namespace)]);
  return { ...clusterPrompts(modules, agents.filter((a) => a.metadata.labels?.[CREW_LABEL] === crew.name), crew), problem };
}
