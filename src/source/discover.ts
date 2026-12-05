import * as path from 'node:path';
import { crewOf, parseManifests } from './manifests';

/**
 * A crew's source in the workspace: a Helm chart whose templates define a Crew, or a
 * folder of plain manifests (a bundle) that contains one.
 */
export interface CrewSource {
  kind: 'helm' | 'bundle';
  /** The chart directory, or the folder holding the bundle's Crew manifest. */
  root: string;
  /** The folder name, for display. */
  label: string;
  /** The name people read: the Crew's display name when its file sets one, else the Crew's name (a bundle) or the folder name. */
  title?: string;
}

export type ReadText = (file: string) => Promise<string>;

const CREW_TEMPLATE = /^kind:\s*Crew\s*$/m;
const KUBEMOOT_API = /^apiVersion:\s*kubemoot\.ai\//m;

/**
 * Finds crew sources among workspace files. `charts` are the Chart.yaml paths, `yamls`
 * every other YAML file; a YAML file inside a chart never counts as a bundle.
 */
export async function discoverSources(charts: string[], yamls: string[], read: ReadText): Promise<CrewSource[]> {
  const chartRoots = charts.map((c) => path.dirname(c));
  const insideChart = (file: string) => chartRoots.some((root) => file.startsWith(root + path.sep));
  const helm = await titled(chartRoots, (root) => isCrewChart(root, yamls, read));
  const bundles = new Map<string, string | undefined>();
  for (const file of yamls.filter((f) => !insideChart(f))) {
    const found = await definesCrew(file, read);
    if (found && !bundles.has(path.dirname(file))) bundles.set(path.dirname(file), found.title);
  }
  const sources: CrewSource[] = [
    ...helm.map(({ item: root, title }) => ({ kind: 'helm' as const, root, label: path.basename(root), title: title ?? path.basename(root) })),
    ...[...bundles].map(([root, title]) => ({ kind: 'bundle' as const, root, label: path.basename(root), title: title ?? path.basename(root) })),
  ];
  return sources.sort((a, b) => a.root.localeCompare(b.root));
}

const DISPLAY_NAME = /kubemoot\.ai\/display-name:[ \t]*["']?([^"'\n]*)/m;

/** A Crew a file declares, with its display name when the file sets one; the name is read from the text, as a chart's templates are not plain YAML. */
interface FoundCrew {
  title?: string;
}

const crewIn = (text: string): FoundCrew | undefined => (KUBEMOOT_API.test(text) && CREW_TEMPLATE.test(text) ? { title: DISPLAY_NAME.exec(text)?.[1]?.trim() || undefined } : undefined);

/** A chart is a crew chart when one of its templates declares a Kubemoot Crew. */
async function isCrewChart(root: string, yamls: string[], read: ReadText): Promise<FoundCrew | undefined> {
  const templates = path.join(root, 'templates') + path.sep;
  for (const file of yamls.filter((f) => f.startsWith(templates))) {
    const found = crewIn(await read(file));
    if (found) return found;
  }
  return undefined;
}

async function definesCrew(file: string, read: ReadText): Promise<FoundCrew | undefined> {
  const text = await read(file);
  const found = crewIn(text);
  if (!found) return undefined;
  try {
    const crew = crewOf(parseManifests(text));
    return crew ? { title: found.title ?? crew.metadata.name } : undefined;
  } catch {
    return undefined;
  }
}

async function titled<T>(items: T[], find: (item: T) => Promise<FoundCrew | undefined>): Promise<{ item: T; title?: string }[]> {
  const found = await Promise.all(items.map(find));
  return items.flatMap((item, i) => (found[i] ? [{ item, title: found[i]?.title }] : []));
}
