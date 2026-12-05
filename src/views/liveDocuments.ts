import * as vscode from 'vscode';
import { connect, yamlFormat, type Connection } from '../connection';
import { bundleObjects, loadCrewDetails } from '../crew/details';
import { checkName } from '../k8s/paths';
import { clusterPath, discoverKinds, objectPath, type KubemootKind } from '../source/live';
import { dumpYaml, joinDocuments, KUBEMOOT_GROUP, toLiveYaml, type Manifest, type YamlFormat } from '../source/manifests';
import { NORMALIZED_NOTE, normalizedYaml } from '../source/normalize';
import { toolDocument, type ToolCatalog } from '../crew/toolCatalog';
import type { CrewSummary } from '../k8s/crews';
import type { DetailNode, ObjectRef } from './crewDetailsTree';
import { errorText } from './errors';
import { redact } from './notify';
import { LOG_TAIL_LINES, logsPath } from '../dashboard/runtime';

export const LIVE_SCHEME = 'crewforge-live';

/**
 * What a live document shows: one object, normalized as Compare with Live shows it or
 * raw with all the server's metadata, or a crew's Crew, Agents, PromptModules, and
 * Skills together.
 */
export type LiveTarget = { kind: 'object'; ref: ObjectRef; raw?: boolean } | { kind: 'bundle'; namespace: string; crew: string } | { kind: 'text'; path: string; text: string; language: string }
  | { kind: 'logs'; namespace: string; pod: string; container: string; previous?: boolean };

/** The Flux kinds a crew's Deployment section can name, and where the API server serves them. */
const FLUX_PATHS: Record<string, string> = {
  HelmRelease: 'helm.toolkit.fluxcd.io/v2/namespaces/{ns}/helmreleases',
  Kustomization: 'kustomize.toolkit.fluxcd.io/v1/namespaces/{ns}/kustomizations',
};

/** The API path of a live object: a Kubemoot kind the cluster serves, or a Flux kind. */
export function livePath(ref: ObjectRef, kinds: Map<string, KubemootKind>): string {
  const kubemoot = kinds.get(ref.kind);
  if (kubemoot) return kubemoot.namespaced ? objectPath(kubemoot, ref.namespace, ref.name) : clusterPath(kubemoot, ref.name);
  const flux = FLUX_PATHS[ref.kind];
  if (!flux) throw new Error(`CrewForge cannot read ${ref.kind} objects`);
  return `/apis/${flux.replace('{ns}', checkName('namespace', ref.namespace))}/${encodeURIComponent(ref.name)}`;
}

export function liveUri(target: LiveTarget): vscode.Uri {
  return vscode.Uri.parse(`${LIVE_SCHEME}:${documentPath(target)}`);
}

/** Where a live document lives under the live scheme: `/<namespace>/<kind>/<name>[.raw].yaml`, or a bundle's file. */
function documentPath(target: LiveTarget): string {
  if (target.kind === 'bundle') return `/${target.namespace}/${target.crew}.bundle.yaml`;
  if (target.kind === 'text') return target.path;
  if (target.kind === 'logs') return `/${target.namespace}/Pod/${target.pod}/${target.container}${target.previous ? '.previous' : ''}.log`;
  const { namespace, kind, name } = target.ref;
  const raw = target.raw ? '.raw' : '';
  return `/${namespace || 'cluster'}/${kind}/${name}${raw}.yaml`;
}

/** Runs a read from the cluster under a progress notification that shows at once and ends when the read does. */
export function reading<T>(title: string, task: () => Thenable<T>): Thenable<T> {
  return vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title }, () => task());
}

/** The language a live document is shown in. */
function documentLanguage(target: LiveTarget): string {
  if (target.kind === 'text') return target.language;
  return target.kind === 'logs' ? 'log' : 'yaml';
}

/**
 * Read-only YAML documents of live objects. The object is read when the document opens
 * and again each time it is shown, so reopening it from the tree shows the cluster now.
 */
export class LiveDocuments implements vscode.TextDocumentContentProvider {
  private readonly targets = new Map<string, LiveTarget>();
  private readonly changed = new vscode.EventEmitter<vscode.Uri>();
  readonly onDidChange = this.changed.event;

  constructor(
    private readonly connectTo: () => Connection = () => connect(),
    private readonly format: () => YamlFormat = yamlFormat,
  ) {}

  async provideTextDocumentContent(uri: vscode.Uri): Promise<string> {
    const target = this.targets.get(uri.toString());
    if (!target) return '# This live document is gone; open it again from the Moots view.\n';
    try {
      return await this.render(target);
    } catch (err) {
      return `# Cannot read it: ${redact(errorText(err)).replaceAll('\n', '\n# ')}\n`;
    }
  }

  /** What an open live document shows, so a command on it can show the same object another way. */
  targetOf(uri: vscode.Uri): LiveTarget | undefined {
    return this.targets.get(uri.toString());
  }

  /** Opens the live YAML of a target, or a page of text such as a tool's details, as a read-only document. */
  async show(target: LiveTarget): Promise<void> {
    const uri = liveUri(target);
    this.targets.set(uri.toString(), target);
    this.changed.fire(uri);
    // The read happens as the document opens, so the progress shows at once and ends with the read.
    const document = await reading(`Reading ${uri.path.split('/').pop()} from the cluster`, () => vscode.workspace.openTextDocument(uri));
    await vscode.languages.setTextDocumentLanguage(document, documentLanguage(target));
    await vscode.window.showTextDocument(document, { preview: true });
  }

  /** The last lines of a container's log as the cluster holds them now; an empty log says so. */
  private async logs(target: Extract<LiveTarget, { kind: 'logs' }>): Promise<string> {
    const { client } = this.connectTo();
    const text = await client.request('GET', logsPath(target));
    const which = `${target.namespace}/${target.pod}/${target.container}${target.previous ? ' (the run before the last restart)' : ''}`;
    return `# The last ${LOG_TAIL_LINES} lines of the log of ${which}. Open it again for the log now.\n${text.trim() ? redact(text) : '# The container has written no log.\n'}`;
  }

  private async render(target: LiveTarget): Promise<string> {
    if (target.kind === 'text') return target.text;
    if (target.kind === 'logs') return this.logs(target);
    const { client } = this.connectTo();
    const format = this.format();
    const kinds = await discoverKinds(client);
    if (target.kind === 'bundle') {
      const details = await loadCrewDetails(client, kinds, target.namespace, target.crew);
      return joinDocuments(bundleObjects(details).map((m) => toLiveYaml(m, format)), format);
    }
    const read = JSON.parse(await client.request('GET', livePath(target.ref, kinds))) as Manifest;
    const object = { ...read, apiVersion: read.apiVersion ?? `${KUBEMOOT_GROUP}/v1alpha1`, kind: read.kind ?? target.ref.kind };
    if (target.raw) return `# ${target.ref.kind}/${target.ref.name} as the API server holds it, with all its metadata and status.\n${dumpYaml(object, format)}`;
    return `${NORMALIZED_NOTE}\n# Show Live YAML (raw) shows everything.\n${normalizedYaml(object, format)}`;
  }
}

/** Opens a read-only page about a tool of a crew: where it comes from, what it does, who enables it, and its input schema. */
export async function showToolDetails(documents: Pick<LiveDocuments, 'show'>, node?: { kind: string }, catalogOf?: (crew: CrewSummary) => Promise<ToolCatalog>): Promise<void> {
  const member = node as DetailNode | undefined;
  if (member?.kind !== 'member' || !member.view.tool) return;
  const { info } = member.view.tool;
  const known = member.view.tool.catalog;
  const catalog = known ?? (catalogOf ? await reading(`Reading the tools of ${member.crew.name} from its gateway`, () => catalogOf(member.crew)) : undefined);
  const { namespace, name } = member.crew;
  await documents.show({ kind: 'text', path: `/${namespace}/${name}/tools/${encodeURIComponent(info.name)}.md`, text: toolDocument(info, catalog), language: 'markdown' });
}
