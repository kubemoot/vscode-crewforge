import { mootPath, MOOTS_CLUSTER_PATH, MOOTS_PATH } from './paths';
import { discoverKinds } from '../source/live';
import { KubeError, type KubeTransport } from './request';

/** The parts of a Moot CrewForge reads: where its door is, how it signs people in, and how it stands. */
export interface MootObject {
  metadata?: { name?: string; namespace?: string; creationTimestamp?: string; deletionTimestamp?: string; generation?: number; labels?: Record<string, string>; annotations?: Record<string, string>; managedFields?: { manager?: string }[] };
  spec?: { namespacePattern?: string; door?: { hashKeySecretRef?: { name?: string; key?: string }; access?: { oidc?: Record<string, unknown>; allowAnonymous?: boolean } } };
  status?: { namespace?: string; doorAddress?: string; observedGeneration?: number; conditions?: MootCondition[]; crews?: { name?: string; lifetime?: string }[] };
}

export interface MootCondition {
  type: string;
  status: string;
  reason?: string;
  message?: string;
}

/**
 * What a namespace's Moot is as far as CrewForge can tell: it has one, it is not there yet, or it cannot be told.
 * Every namespace with a crew has a Moot (the operator creates it when none is declared), so one that is not
 * there is on its way: CrewForge sends nothing to it and says so.
 */
export type MootState = { kind: 'moot'; moot: MootObject } | { kind: 'creating' } | { kind: 'unreadable' };

/** A Moot being deleted is not one to send to. */
function inUse(moot: MootObject): boolean {
  return !moot.metadata?.deletionTimestamp;
}

/**
 * The Moots the caller may view, as full Moots. The operator's reports API lists them as the caller (only the Moots whose
 * namespace the caller may view); a cluster that does not serve it (404) is asked for every Moot, which needs a cluster-wide grant, and one with no Moot kind has none.
 * A 403 is thrown, so the caller can say "cannot tell" rather than "none".
 */
export async function listMootObjects(api: KubeTransport): Promise<MootObject[]> {
  return (await listAllMootObjects(api)).filter(inUse);
}

/** Every Moot the caller may view, those being deleted too: the views show those as Deleting until the operator has finished. */
async function listAllMootObjects(api: KubeTransport): Promise<MootObject[]> {
  let body: string;
  try {
    body = await api.request('GET', MOOTS_PATH);
  } catch (error) {
    if (!(error instanceof KubeError && error.status === 404)) throw error;
    try {
      body = await api.request('GET', MOOTS_CLUSTER_PATH);
    } catch (error_) {
      if (error_ instanceof KubeError && error_.status === 404) return [];
      throw error_;
    }
  }
  return (JSON.parse(body) as { items?: MootObject[] }).items ?? [];
}

/**
 * The Moot of a namespace: the Moot whose status.namespace it is. No such Moot is "being created" (the operator makes a
 * namespace's Moot when a crew appears); a 403 is "cannot tell", which the caller says so rather than taking it for a Moot
 * that is not there. Any other failure is thrown, so a failed read never opens or closes a door.
 */
export async function readMoot(api: KubeTransport, namespace: string): Promise<MootState> {
  try {
    const moot = (await listMootObjects(api)).find((m) => m.status?.namespace === namespace);
    return moot ? { kind: 'moot', moot } : { kind: 'creating' };
  } catch (err) {
    if (err instanceof KubeError && err.status === 403) return { kind: 'unreadable' };
    throw err;
  }
}

/** One Moot by its name, or undefined when there is none. */
export async function readMootByName(api: KubeTransport, name: string): Promise<MootObject | undefined> {
  try {
    return JSON.parse(await api.request('GET', mootPath(name))) as MootObject;
  } catch (err) {
    if (err instanceof KubeError && err.status === 404) return undefined;
    throw err;
  }
}

/** The crews a Moot has: the most of what it reports and of what the Moots view lists for its namespace; the one count every check of "has crews" uses. */
export function crewCount(moot: MootObject, listed: (namespace: string) => number): number {
  const space = moot.status?.namespace;
  return Math.max(moot.status?.crews?.length ?? 0, space ? listed(space) : 0);
}

/** What a person is told when the namespace's Moot is not there yet: nothing was sent anywhere. */
export function mootBeingCreated(namespace: string): MootBeingCreatedError {
  return new MootBeingCreatedError(
    `The Moot ${namespace} is being created, so CrewForge sent nothing. The operator makes it when a crew appears; try again in a moment.`,
  );
}

/** The Moot of a namespace is not there yet. Not a refusal and not a failure to read: a state to wait out. */
export class MootBeingCreatedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MootBeingCreatedError';
  }
}

/** How long a read Moot is kept before it is read again, so a changed door or sign-in is noticed. */
export const MOOT_TTL_MS = 30_000;

/**
 * Each namespace's Moot, read once for a while. A Moot that was read is not forgotten because a
 * later read fails or is refused (403): only a 404 says it is gone, and any other failure with
 * nothing read before is thrown. Only a Moot is kept across a failure, never "creating" or "cannot
 * tell", so a Moot that appeared meanwhile is never missed on the strength of an old answer. A Moot that
 * is not there yet is not kept at all.
 */
export class MootDirectory {
  private readonly cache = new Map<string, { at: number; state: MootState }>();
  private readonly reading = new Map<string, Promise<MootState>>();

  constructor(
    private readonly api: KubeTransport,
    private readonly now: () => number = Date.now,
  ) {}

  state(namespace: string): Promise<MootState> {
    const hit = this.cache.get(namespace);
    if (hit && this.now() - hit.at < MOOT_TTL_MS) return Promise.resolve(hit.state);
    const pending = this.reading.get(namespace) ?? this.read(namespace, hit?.state);
    this.reading.set(namespace, pending);
    return pending;
  }

  private async read(namespace: string, last: MootState | undefined): Promise<MootState> {
    try {
      const read = await readMoot(this.api, namespace);
      const state = read.kind === 'unreadable' && last?.kind === 'moot' ? last : read;
      // A Moot that is not there yet is never kept: it is on its way, and a caller that asks again must see it the moment it exists.
      if (state.kind === 'creating') this.cache.delete(namespace);
      else this.cache.set(namespace, { at: this.now(), state });
      return state;
    } catch (err) {
      if (last?.kind === 'moot') return last;
      throw err;
    } finally {
      this.reading.delete(namespace);
    }
  }
}

/** What the Moots view shows for one Moot. */
export interface MootSummary {
  /** The Moot's own name: the project's. */
  name: string;
  /** The namespace the Moot owns (status.namespace); empty until the operator has made it. */
  namespace: string;
  ready: boolean;
  doorAddress?: string;
  created?: string;
  /** The Moot has a deletion timestamp: the operator is removing it, its crews and its data. */
  deleting?: boolean;
  conditions: MootCondition[];
  crews: number;
  /** Where people sign in at the door, when the Moot says. */
  issuer?: string;
}

/** Turns a MootList body into summaries sorted by name; a Moot being deleted is kept (it reads Deleting), and one the operator has not given a namespace yet is kept with an empty namespace (it is Starting). */
export function parseMootList(body: string): MootSummary[] {
  return summariesOf((JSON.parse(body) as { items?: MootObject[] }).items ?? []);
}

/** The summaries of Moots read as objects, sorted by name; a Moot being deleted is kept and marked. */
function summariesOf(items: MootObject[]): MootSummary[] {
  return items
    .filter((m) => m.metadata?.name)
    .map(summaryOf)
    .sort((a, b) => a.name.localeCompare(b.name));
}

export const isReady = (conditions: MootCondition[]): boolean => conditions.some((c) => c.type === 'Ready' && c.status === 'True');

/** The issuer people sign in at, when the Moot names one. */
function issuerOf(m: MootObject): string | undefined {
  const issuer = m.spec?.door?.access?.oidc?.issuerURL;
  return typeof issuer === 'string' && issuer ? issuer : undefined;
}

/** What a Moot says of itself: its name, the namespace it owns and when it was made. */
function identityOf(m: MootObject): Pick<MootSummary, 'name' | 'namespace' | 'created'> {
  return { name: m.metadata?.name ?? '', namespace: m.status?.namespace ?? '', created: m.metadata?.creationTimestamp };
}

/** What the operator reports of a Moot: its door, how it stands and its crews. */
export function statusOf(m: MootObject): Pick<MootSummary, 'ready' | 'doorAddress' | 'conditions' | 'crews'> {
  const conditions = m.status?.conditions ?? [];
  return { ready: isReady(conditions), doorAddress: m.status?.doorAddress || undefined, conditions, crews: m.status?.crews?.length ?? 0 };
}

export function summaryOf(m: MootObject): MootSummary {
  const issuer = issuerOf(m);
  return { ...identityOf(m), ...statusOf(m), ...(issuer ? { issuer } : {}), ...(inUse(m) ? {} : { deleting: true }) };
}

/**
 * The Moots the caller may view, through the reports API; only those whose namespace is in the given namespaces when any are
 * given. A cluster without the Moot kind, or an account that may not list, simply has none to show: the view's crews are what
 * matter, and they report their own failures.
 */
export async function listMoots(api: KubeTransport, namespaces: string[]): Promise<MootSummary[]> {
  const all = summariesOf(await listAllMootObjects(api).catch((): MootObject[] => []));
  return namespaces.length === 0 ? all : all.filter((m) => namespaces.includes(m.namespace));
}

/** How a Moot stands, in a word. */
export function mootState(moot: MootSummary): string {
  if (moot.deleting) return 'Deleting';
  if (moot.ready) return 'Ready';
  return moot.doorAddress ? 'Not ready' : 'Starting';
}

/** What to say when the cluster's Kubemoot has no Moot resource type. */
export const NO_MOOTS = "This cluster's Kubemoot has no Moots; Moots need Kubemoot 0.98 or later.";

/** Whether the cluster's Kubemoot serves the Moot resource type, by API discovery; true when discovery cannot say. */
export async function mootsServed(api: KubeTransport): Promise<boolean> {
  try {
    return (await discoverKinds(api)).has('Moot');
  } catch {
    return true;
  }
}

/** Where a Moot came from, by the field manager that applied it: Flux's controllers (git), CrewForge's `kubectl apply --field-manager=crewforge`, kmoot's apply (field manager `kubectl kmoot`); else unknown. */
export function originOf(moot: Pick<MootObject, 'metadata'>): 'git' | 'crewforge' | 'kmoot' | undefined {
  const managers = (moot.metadata?.managedFields ?? []).map((m) => m.manager ?? '');
  if (managers.some((m) => m === 'kustomize-controller' || m === 'helm-controller')) return 'git';
  if (managers.includes('crewforge')) return 'crewforge';
  return managers.includes('kmoot') ? 'kmoot' : undefined;
}

/** The key a hash key Secret holds when the Moot names none (the CRD's default). */
export const HASH_KEY = 'hash-key';

/**
 * The names of the Secrets that can be the Moot's hash key: Opaque Secrets in the Moot's own space (the CRD reads the
 * Secret from the namespace the Moot owns) that hold the key. Only the names are kept; no other namespace is read.
 * None when the Moot has no space yet or the account may not list its Secrets.
 */
export async function hashKeySecrets(client: KubeTransport, space: string | undefined, key = HASH_KEY): Promise<string[]> {
  if (!space) return [];
  try {
    const body = JSON.parse(await client.request('GET', `/api/v1/namespaces/${encodeURIComponent(space)}/secrets?fieldSelector=type%3DOpaque&limit=500`)) as { items?: { metadata?: { name?: string }; data?: Record<string, unknown> }[] };
    const names = (body.items ?? []).filter((i) => i.data !== undefined && key in i.data).map((i) => i.metadata?.name);
    return [...new Set(names.filter((n): n is string => !!n))].sort((a, b) => a.localeCompare(b));
  } catch {
    return [];
  }
}
