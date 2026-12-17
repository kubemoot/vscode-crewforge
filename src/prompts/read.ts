import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import type { KubeTransport } from '../k8s/request';
import { CREW_LABEL } from '../crew/related';
import { DEFAULT_OPERATOR_NAMESPACE } from '../memory/operatorTarget';
import { discoverKinds, listKind, type KubemootKind } from '../source/live';
import type { Manifest } from '../source/manifests';
import { errorText } from '../views/errors';
import type { PromptFile } from './model';
import { resolveModule } from './resolve';
import { clusterPrompts, layerOf, localPrompts, moduleOf, placeOf, type ChartFile, type ClusterCrew, type LocalSkill } from './sources';

const PROMPT_KIND = 'PromptModule';
const AGENT_KIND = 'Agent';
/** The folders of a chart that hold prompt files. */
const PROMPT_ROOTS = ['prompts', '.kubemoot'];
/** The deepest folder a chart's prompts are read from: the layout is at most prompts/agents/<agent>/<file>. */
const MAX_DEPTH = 4;
/** The largest prompt file read; a prompt is kilobytes, so a bigger file is skipped and said. */
export const MAX_FILE_BYTES = 1024 * 1024;
const SKILLS = /^prompts\/skills\/[^/]+\/SKILL\.md$/;

/** Whether a path inside a chart is a file the layers read: a prompt file of some layer, or a skill. */
export const isReadable = (rel: string): boolean => placeOf(rel) !== undefined || SKILLS.test(rel);

/** What reading a chart's prompt folders found, and the files it skipped, with why. */
export interface ChartRead {
  files: ChartFile[];
  skipped: string[];
}

const tooLarge = (rel: string): string => `${rel} is larger than ${MAX_FILE_BYTES / 1024 / 1024} MB and was not read`;

async function readOne(file: string, rel: string): Promise<{ file?: ChartFile; skipped?: string }> {
  const size = (await fs.stat(file).catch(() => undefined))?.size;
  if (size === undefined) return {};
  if (size > MAX_FILE_BYTES) return { skipped: tooLarge(rel) };
  const bytes = await fs.readFile(file).catch(() => undefined);
  if (!bytes) return {};
  if (bytes.length > MAX_FILE_BYTES) return { skipped: tooLarge(rel) };
  if (bytes.includes(0)) return { skipped: `${rel} is a binary file and was not read` };
  return { file: { rel, path: file, text: bytes.toString('utf8') } };
}

async function walk(dir: string, rel: string, depth: number): Promise<ChartRead[]> {
  if (depth > MAX_DEPTH) return [];
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
  return Promise.all(
    entries.map(async (e): Promise<ChartRead> => {
      const next = `${rel}/${e.name}`;
      if (e.isDirectory()) return merged(await walk(path.join(dir, e.name), next, depth + 1));
      if (!e.isFile() || !isReadable(next)) return { files: [], skipped: [] };
      const one = await readOne(path.join(dir, e.name), next);
      return { files: one.file ? [one.file] : [], skipped: one.skipped ? [one.skipped] : [] };
    }),
  );
}

const merged = (parts: ChartRead[]): ChartRead => ({ files: parts.flatMap((p) => p.files), skipped: parts.flatMap((p) => p.skipped) });

/** The prompt files under a chart's prompt folders, with their paths inside the chart. Files no layer reads are never opened. */
export async function chartFiles(root: string): Promise<ChartRead> {
  return merged((await Promise.all(PROMPT_ROOTS.map((d) => walk(path.join(root, d), d, 1)))).map(merged));
}

/** The prompts of a chart in the workspace, with a note for each file skipped. */
export async function readLocal(root: string, agents: string[]): Promise<{ files: PromptFile[]; agents: string[]; skills: LocalSkill[]; problem?: string }> {
  const read = await chartFiles(root);
  const { files, skills } = localPrompts(read.files);
  return { files, agents, skills, problem: read.skipped.length ? read.skipped.join('; ') : undefined };
}

const promptKind = async (client: KubeTransport): Promise<KubemootKind | undefined> => (await discoverKinds(client)).get(PROMPT_KIND);

/** The base-layer files of the operator's namespace: the Kubemoot defaults, to compare a local crew's overrides against. */
export async function readBase(client: KubeTransport, operatorNamespace = DEFAULT_OPERATOR_NAMESPACE): Promise<PromptFile[]> {
  const kind = await promptKind(client);
  if (!kind) return [];
  return (await listKind(client, kind, operatorNamespace)).filter((m) => layerOf(m).layer === 'base').map((m) => resolveModule(moduleOf(m, operatorNamespace)));
}

/** Reads a live crew's prompts: PromptModule and Agent objects only, never a ConfigMap or a Secret. */
export async function readCluster(client: KubeTransport, crew: { name: string; namespace: string }, operatorNamespace = DEFAULT_OPERATOR_NAMESPACE): Promise<ClusterCrew & { problem?: string }> {
  const kinds = await discoverKinds(client);
  const moduleKind = kinds.get(PROMPT_KIND);
  const agentKind = kinds.get(AGENT_KIND);
  if (!moduleKind || !agentKind) return { files: [], agents: [], problem: `The cluster does not serve ${moduleKind ? AGENT_KIND : PROMPT_KIND} objects.` };
  const [own, agents, base] = await Promise.all([
    listKind(client, moduleKind, crew.namespace),
    listKind(client, agentKind, crew.namespace),
    crew.namespace === operatorNamespace ? Promise.resolve<Manifest[] | string>([]) : listKind(client, moduleKind, operatorNamespace).catch((err: unknown) => `The base layer could not be read from ${operatorNamespace} (${errorText(err)}).`),
  ]);
  const problem = typeof base === 'string' ? base : undefined;
  const modules = [...own, ...(typeof base === 'string' ? [] : base)];
  return { ...clusterPrompts(modules, agents.filter((a) => a.metadata.labels?.[CREW_LABEL] === crew.name), crew, operatorNamespace), problem };
}
