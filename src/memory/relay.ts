import * as http from 'node:http';
import { KubeConfig, PortForward } from '@kubernetes/client-node';
import { listenForward, type LocalForward, type PodTunnel } from '../discussion/forward';
import { TokenSource, type CallerSettings } from '../discussion/gateway';
import { checkName } from '../k8s/paths';
import { ConnectionError, KubeError, ResponseTooLargeError, type BinaryInit, type KubeTransport } from '../k8s/request';
import { plainServerText } from '../redact';
import { resolveReportTarget } from './operatorTarget';
import { parseExport, parseReport, type ParsedExport, type SelectionReport } from './ompi';

/** How long one request to the operator may wait, and the most a response may hold. */
export const MEMORY_REQUEST_MS = 30_000;
export const MEMORY_MAX_BYTES = 128 * 1024 * 1024;

/** The caller settings of a relay that mints no token: the kubeconfig's own is used. */
const NO_CALLER_SETTINGS: CallerSettings = { tokenServiceAccount: '', tokenAudiences: [] };

/** A refusal by the operator's report service, said in plain words, with its status kept. */
export class MemoryError extends KubeError {
  constructor(message: string, status?: number, detail?: string, readonly needsToken = false) {
    super(message, status, detail);
    this.name = 'MemoryError';
  }
}

/** What a message names. */
export interface MemoryContext {
  namespace: string;
  crew: string;
  context: string;
  sentToken: boolean;
  /** NAMESPACE/NAME of the ServiceAccount a token was minted for, when the settings ask for one. */
  serviceAccount?: string;
  /** The read went through the API server's aggregated report API, with the kubeconfig's own credentials. */
  viaApiServer?: boolean;
}

/** The server's words, one short line. */
function serverWords(body: string): string {
  return plainServerText(body.trim().replaceAll(/\s+/g, ' ').slice(0, 200));
}

function inParens(text: string): string {
  return text ? ` (${text})` : '';
}

function unauthorized(where: MemoryContext): string {
  if (where.viaApiServer) {
    return `The cluster did not accept your credentials for the Kubemoot report API (context ${where.context}). They may have expired; get a fresh kubeconfig.`;
  }
  if (where.serviceAccount) {
    return `The Kubemoot operator did not accept the token minted for service account ${where.serviceAccount}. The account needs get on the Crew ${where.crew} in ${where.namespace}.`;
  }
  if (where.sentToken) {
    return `The Kubemoot operator did not accept your Kubernetes token (context ${where.context}). It may have expired; get a fresh kubeconfig.`;
  }
  return `The Kubemoot operator needs a Kubernetes bearer token to read memory, and the kubeconfig for context ${where.context} has none (it signs in with a client certificate or a password). Choose a ServiceAccount you may create tokens for, or use a kubeconfig that signs in with a token.`;
}

function notFound(body: string, where: MemoryContext): string {
  // An operator without the endpoint answers the standard "404 page not found" of its router.
  if (/^404 page not found$/i.test(serverWords(body))) {
    return 'This Kubemoot operator is too old to export crew memory: it has no memory-export endpoint. Upgrade Kubemoot to a release that has it.';
  }
  return `The operator found no memory export for crew ${where.crew} in ${where.namespace}. Check the crew name and the Moot.`;
}

function unavailable(status: number, body: string): string {
  const words = serverWords(body);
  if (status === 502) return `The operator could not reach the crew memory store${inParens(words)}. Check that NATS is running, then refresh.`;
  return `The operator cannot serve the memory export right now (${status}${words ? ': ' : ''}${words}). Check that the Kubemoot operator is Ready, then refresh.`;
}

/**
 * Whether a refusal should offer to mint a ServiceAccount token: a 401 with no token sent.
 * A refusal by the API server is about the kubeconfig's own credentials, which a minted token would not change.
 */
function offersToken(status: number, where: MemoryContext): boolean {
  return status === 401 && !where.viaApiServer && !where.sentToken && !where.serviceAccount;
}

/** What a response with a failing status means, in plain words naming what is missing. */
export function explainStatus(status: number, body: string, where: MemoryContext): MemoryError {
  const detail = `GET memory-export returned ${status}: ${serverWords(body)}`;
  let message: string;
  switch (status) {
    case 401:
      message = unauthorized(where);
      break;
    case 403:
      message = where.viaApiServer
        ? `Reading the memory of crew ${where.crew} needs get on the Crew ${where.crew} (kubemoot.ai crews) in ${where.namespace}, and get on crews/memory-export in the ${REPORTS_GROUP} group, which the operator chart's reports-api ClusterRole grants. Your account lacks one of them.`
        : `Reading the memory of crew ${where.crew} needs get on the Crew ${where.crew} (kubemoot.ai crews) in ${where.namespace}. Your account does not have it.`;
      break;
    case 404:
      message = notFound(body, where);
      break;
    case 502:
    case 503:
      message = unavailable(status, body);
      break;
    default:
      message = `The operator refused the memory export (${status}${serverWords(body) ? ': ' : ''}${serverWords(body)}).`;
  }
  return new MemoryError(message, status, detail, offersToken(status, where));
}

/** The aggregated API the operator serves its reports under, reached through the API server. */
export const REPORTS_GROUP = 'reports.kubemoot.ai';
export const REPORTS_PATH = `/apis/${REPORTS_GROUP}/v1alpha1`;

/** Reads a path as bytes through the API server. */
type BinaryFetcher = NonNullable<KubeTransport['requestBinary']>;

/** What opens a tunnel; a test replaces it. */
export interface RelayParts {
  tunnel: (config: KubeConfig) => PodTunnel;
}

const realParts: RelayParts = { tunnel: (config) => new PortForward(config) };

interface Reply {
  status: number;
  body: Buffer;
}

/** A request to the report service over the forward: a GET unless the call says otherwise. */
interface Call {
  path: string;
  method?: string;
  body?: Buffer;
  contentType?: string;
}

function call(port: number, c: Call, authorization: string | undefined, timeoutMs: number, maxBytes: number): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = {
      ...(authorization ? { Authorization: authorization } : {}),
      ...(c.body ? { 'Content-Type': c.contentType ?? 'application/json', 'Content-Length': String(c.body.length) } : {}),
    };
    const req = http.request({ host: '127.0.0.1', port, path: c.path, method: c.method ?? 'GET', headers }, (res) => {
      const parts: Buffer[] = [];
      let size = 0;
      res.on('data', (b: Buffer) => {
        size += b.length;
        if (size <= maxBytes) parts.push(b);
      });
      res.on('end', () => (size > maxBytes ? reject(new Error('The memory export is too large.')) : resolve({ status: res.statusCode ?? 0, body: Buffer.concat(parts) })));
      res.on('error', reject);
    });
    req.setTimeout(timeoutMs, () => req.destroy(new Error(`no response in ${timeoutMs / 1000} s`)));
    req.on('error', reject);
    req.end(c.body);
  });
}

/** What a read of a crew's memory brings back. */
export interface MemoryRead {
  zip: Buffer;
  parsed: ParsedExport;
  /** The selection report; absent when the operator did not give one. */
  report?: SelectionReport;
}

/**
 * Reads a crew's memory export from the Kubemoot operator's report service over a
 * port-forward to its pod, with the caller's Kubernetes token, so RBAC decides who may read.
 * The forward lives for one read.
 */
export class MemoryRelay {
  constructor(
    private readonly api: KubeTransport,
    private readonly config: KubeConfig,
    private readonly operatorNamespace: string,
    private readonly parts: RelayParts = realParts,
    private readonly timeoutMs = MEMORY_REQUEST_MS,
    settings: CallerSettings = NO_CALLER_SETTINGS,
    private readonly maxBytes = MEMORY_MAX_BYTES,
  ) {
    this.tokens = new TokenSource(api, config, settings);
    // The memory service is not a Moot door: it only ever takes the caller's Kubernetes token.
    this.tokens.bind({ kind: 'kubernetes' });
    this.serviceAccount = settings.tokenServiceAccount.trim() || undefined;
  }

  private readonly tokens: TokenSource;
  private readonly serviceAccount?: string;

  /** The export as a zip and its selection report. */
  async read(namespace: string, crew: string, scope: MemoryScope = 'crew'): Promise<MemoryRead> {
    const ns = checkName('namespace', namespace);
    const name = checkName('crew', crew);
    const fetchBytes = await this.reportsFetcher(ns, name);
    if (fetchBytes) return this.readThroughApiServer(fetchBytes, ns, name, scope);
    this.refuseMintedTokenOverPlainHttp();
    const target = await resolveReportTarget(this.api, this.operatorNamespace).catch((err: unknown) => {
      throw explainForward(err, this.operatorNamespace);
    });
    const forward = await listenForward(this.parts.tunnel(this.config), this.operatorNamespace, target.pod, target.port);
    try {
      return await this.fetchBoth(forward, ns, name, scope);
    } finally {
      await forward.close();
    }
  }

  /**
   * The way to read through the API server's report API, or undefined when the port-forward
   * is the way: the transport reads no binary, or the API is absent (404) or not ready (503). The
   * ServiceAccount setting does not change this: the API server authenticates whatever the kubeconfig
   * holds, so the memory reads and changes work with the setting on or off.
   * Discovery is asked once, with no retry, so an unready API does not delay the fallback.
   * Any other refusal is thrown, so a fallback does not hide it.
   */
  private async reportsFetcher(namespace: string, crew: string): Promise<BinaryFetcher | undefined> {
    const fetchBytes = this.api.requestBinary?.bind(this.api);
    if (!fetchBytes) return undefined;
    const reply = await fetchBytes(REPORTS_PATH, this.maxBytes);
    if (reply.status === 404 || reply.status === 503) return undefined;
    if (reply.status < 200 || reply.status >= 300) throw explainStatus(reply.status, reply.body.toString('utf8'), this.apiServerContext(namespace, crew));
    try {
      const list = JSON.parse(reply.body.toString('utf8')) as { groupVersion?: string };
      return list.groupVersion === `${REPORTS_GROUP}/v1alpha1` ? fetchBytes : undefined;
    } catch {
      return undefined; // not the report API's discovery document
    }
  }

  /**
   * The port-forward to the operator pod is plain HTTP, so a minted ServiceAccount token never goes over it. With the
   * setting on and no reports API to go through, memory is refused in words, not sent unprotected.
   */
  private refuseMintedTokenOverPlainHttp(): void {
    if (this.serviceAccount) throw new MemoryError('Memory needs the Kubemoot reports API; it is not served on this cluster. With crewforge.tokenServiceAccount set, CrewForge will not send the minted token over the plain HTTP port-forward.');
  }

  private apiServerContext(namespace: string, crew: string): MemoryContext {
    return { namespace, crew, context: this.config.getCurrentContext(), sentToken: false, viaApiServer: true };
  }

  private async readThroughApiServer(fetchBytes: BinaryFetcher, namespace: string, crew: string, scope: MemoryScope): Promise<MemoryRead> {
    const base = `${REPORTS_PATH}/namespaces/${namespace}/crews/${encodeURIComponent(crew)}/memory-export`;
    const where = this.apiServerContext(namespace, crew);
    const zip = await this.fetchBinary(fetchBytes, withQuery(base, readQuery(scope)), where);
    const report = parseReport((await this.fetchBinary(fetchBytes, withQuery(base, readQuery(scope, true)), where)).toString('utf8')) ?? undefined;
    return { zip, parsed: parseExport(zip), report };
  }

  private async fetchBinary(fetchBytes: BinaryFetcher, path: string, where: MemoryContext, init?: BinaryInit, headers?: Record<string, string>, explain = explainStatus): Promise<Buffer> {
    const reply = await fetchBytes(path, this.maxBytes, { Accept: 'application/zip, application/json', ...headers }, init).catch((err: unknown) => {
      throw err instanceof ResponseTooLargeError ? new MemoryError('The memory export is too large.', undefined, err.message) : err;
    });
    if (reply.status >= 200 && reply.status < 300) return reply.body;
    throw explain(reply.status, reply.body.toString('utf8'), where);
  }

  private async fetchBoth(forward: LocalForward, namespace: string, crew: string, scope: MemoryScope): Promise<MemoryRead> {
    const base = `/memory-export/${namespace}/${encodeURIComponent(crew)}`;
    const zip = await this.fetch(forward, { path: withQuery(base, readQuery(scope)) }, namespace, crew);
    const report = parseReport((await this.fetch(forward, { path: withQuery(base, readQuery(scope, true)) }, namespace, crew)).toString('utf8')) ?? undefined;
    return { zip, parsed: parseExport(zip), report };
  }

  /**
   * Changes the memory of a crew, or of its Moot, as `kubectl kmoot memory add|edit|delete|clear|import` does: the same
   * report routes, with the caller's own credentials, so RBAC decides. Answers the operator's words (the import report).
   */
  async change(namespace: string, crew: string, scope: MemoryScope, change: MemoryChange): Promise<string> {
    const ns = checkName('namespace', namespace);
    const name = checkName('crew', crew);
    const fetchBytes = await this.reportsFetcher(ns, name);
    const route = changeRoute(change, scope);
    if (fetchBytes) {
      const where = this.apiServerContext(ns, name);
      const path = `${REPORTS_PATH}/namespaces/${ns}/crews/${encodeURIComponent(name)}/${route.api}`;
      const headers = route.body ? { 'Content-Type': route.contentType ?? 'application/json' } : undefined;
      const answer = await this.fetchBinary(fetchBytes, path, where, { method: route.method, body: route.body }, headers, explainChange(change, scope));
      return answer.toString('utf8');
    }
    this.refuseMintedTokenOverPlainHttp();
    const target = await resolveReportTarget(this.api, this.operatorNamespace).catch((err: unknown) => {
      throw explainForward(err, this.operatorNamespace);
    });
    const forward = await listenForward(this.parts.tunnel(this.config), this.operatorNamespace, target.pod, target.port);
    try {
      const path = `/${route.forward.replace('{ns}', ns).replace('{crew}', encodeURIComponent(name))}`;
      const answer = await this.fetch(forward, { path, method: route.method, body: route.body, contentType: route.contentType }, ns, name, explainChange(change, scope));
      return answer.toString('utf8');
    } finally {
      await forward.close();
    }
  }

  private async fetch(forward: LocalForward, c: Call, namespace: string, crew: string, explain = explainStatus): Promise<Buffer> {
    const authorization = await this.tokens.authorization();
    let reply: Reply;
    try {
      reply = await call(forward.port, c, authorization, this.timeoutMs, this.maxBytes);
    } catch (err) {
      throw new ConnectionError(`The connection to the Kubemoot operator (through a port-forward in context ${this.config.getCurrentContext()}) failed or was cut. ${(err as Error).message}`.trim(), (err as Error).message);
    }
    if (reply.status >= 200 && reply.status < 300) return reply.body;
    throw explain(reply.status, reply.body.toString('utf8'), { namespace, crew, context: this.config.getCurrentContext(), sentToken: authorization !== undefined, serviceAccount: this.serviceAccount });
  }
}

/** Whose memory: the crew's own, or the Moot's, which every crew of the namespace shares. */
export type MemoryScope = 'crew' | 'moot';

/** One change to memory. */
export type MemoryChange =
  | { kind: 'put'; mode: 'add' | 'edit'; topic: string; key: string; text: string }
  | { kind: 'delete'; topic: string; key: string }
  | { kind: 'clear' }
  | { kind: 'import'; zip: Buffer; dryRun: boolean };

/** The operator's count of what an import did (or, on a dry run, would do). */
export interface ImportCounts {
  accepted: number;
  merged: number;
  replaced: number;
  refused: number;
  tombstones: number;
  dryRun: boolean;
  /** Each refusal with the operator's reason, as the operator words it. */
  refusals: { identifier: string; reason: string }[];
}

/** A topic or a key the operator takes: 1 to 64 letters, digits, dots, hyphens or underscores, starting with a letter or digit. */
export const FACT_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

function withQuery(path: string, query: string): string {
  return query ? `${path}?${query}` : path;
}

function readQuery(scope: MemoryScope, report = false): string {
  return [report ? 'report=true' : '', scope === 'crew' ? '' : `scope=${scope}`].filter(Boolean).join('&');
}

interface Route {
  method: string;
  /** The path under the report API of the crew, with its query. */
  api: string;
  /** The path of the report service over a forward; {ns} and {crew} stand for the crew's. */
  forward: string;
  body?: Buffer;
  contentType?: string;
}

function changeRoute(change: MemoryChange, scope: MemoryScope): Route {
  const query = `scope=${scope}`;
  if (change.kind === 'clear') return { method: 'DELETE', api: `memory?${query}`, forward: `memory/{ns}/{crew}?${query}` };
  if (change.kind === 'import') {
    const q = `${query}&dryRun=${change.dryRun}`;
    return { method: 'POST', api: `memory-import?${q}`, forward: `memory-import/{ns}/{crew}?${q}`, body: change.zip, contentType: 'application/zip' };
  }
  const fact = `${encodeURIComponent(change.topic)}/${encodeURIComponent(change.key)}`;
  if (change.kind === 'delete') return { method: 'DELETE', api: `memory/${fact}?${query}`, forward: `memory/{ns}/{crew}/facts/${fact}?${query}` };
  const body = Buffer.from(JSON.stringify({ text: change.text, attributes: {} }));
  const q = `${query}&mode=${change.mode}`;
  return { method: 'PUT', api: `memory/${fact}?${q}`, forward: `memory/{ns}/{crew}/facts/${fact}?${q}`, body, contentType: 'application/json' };
}

/** What a change is called in a refusal, the report right it needs through the API server, and where that right is checked. */
const CHANGES: Record<MemoryChange['kind'], { words: string; verb: string; resource: string }> = {
  put: { words: 'save the fact', verb: 'update', resource: 'memory' },
  delete: { words: 'delete the fact', verb: 'delete', resource: 'memory' },
  clear: { words: 'clear the memory', verb: 'delete', resource: 'memory' },
  import: { words: 'import the memory', verb: 'create', resource: 'memory-import' },
};

/** The explanation of a failing status of a change: the right it needs, or the operator's own words. */
export function explainChange(change: MemoryChange, scope: MemoryScope): (status: number, body: string, where: MemoryContext) => MemoryError {
  const { words, verb, resource } = CHANGES[change.kind];
  return (status, body, where) => {
    const right = scope === 'moot' ? `update on the Moot in ${where.namespace}` : `update on the Crew ${where.crew} in ${where.namespace}`;
    if (status === 403) {
      const reports = where.viaApiServer ? ` and ${verb} on crews/${resource} in the ${REPORTS_GROUP} group, which the operator chart's reports-api ClusterRole grants` : '';
      return new MemoryError(`To ${words} you need ${right}${reports}. Your account lacks one of them.`, 403, `${change.kind} returned 403: ${serverWords(body)}`);
    }
    if ([400, 409, 413, 422].includes(status)) {
      return new MemoryError(`The operator would not ${words}${inParens(serverWords(body))}.`, status, `${change.kind} returned ${status}: ${serverWords(body)}`);
    }
    return explainStatus(status, body, where);
  };
}

/** The counts of the operator's answer to an import. */
export function parseImportReport(body: string): ImportCounts {
  let parsed: { dryRun?: boolean; counts?: Record<string, number>; results?: { identifier?: string; status?: string; reason?: string }[] };
  try {
    parsed = JSON.parse(body) as typeof parsed;
  } catch {
    throw new MemoryError("The operator's answer to the import is not readable. The memory may have been changed; read it again to see.");
  }
  const counts = parsed.counts ?? {};
  const refusals = (parsed.results ?? []).filter((r) => r.status === 'refused').map((r) => ({ identifier: r.identifier ?? '', reason: r.reason ?? '' }));
  return { accepted: counts.accepted ?? 0, merged: counts.merged ?? 0, replaced: counts.replaced ?? 0, refused: counts.refused ?? 0, tombstones: counts.tombstones ?? 0, dryRun: parsed.dryRun === true, refusals };
}

/** A refusal to read the Service or its pods, said as what the port-forward needs. */
function explainForward(err: unknown, namespace: string): unknown {
  if (err instanceof KubeError && err.status === 403) {
    return new KubeError(`Your account may not reach the Kubemoot operator's report service. The port-forward needs get on services, list on pods, and create on pods/portforward in ${namespace}.`, 403, err.detail);
  }
  return err;
}
