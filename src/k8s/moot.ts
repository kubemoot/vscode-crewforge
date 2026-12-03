import { MOOT_NAME, mootPath, MOOTS_PATH, namespacedMootsPath } from './paths';
import { KubeError, type KubeTransport } from './request';

/** The parts of a Moot CrewForge reads: where its door is, how it signs people in, and how it stands. */
export interface MootObject {
  metadata?: { name?: string; namespace?: string; creationTimestamp?: string; deletionTimestamp?: string; generation?: number; labels?: Record<string, string> };
  spec?: { door?: { access?: { oidc?: Record<string, unknown> } } };
  status?: { doorAddress?: string; observedGeneration?: number; conditions?: MootCondition[]; crews?: { name?: string; lifetime?: string }[] };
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
 * The Moot of a namespace. A 404 is "being created" (the operator makes the namespace's Moot when a crew appears); a 403 is "cannot
 * tell", which the caller says so rather than taking it for a Moot that is not there. Any other failure is thrown, so
 * a failed read never opens or closes a door.
 */
export async function readMoot(api: KubeTransport, namespace: string): Promise<MootState> {
  try {
    const moot = JSON.parse(await api.request('GET', mootPath(namespace))) as MootObject;
    return inUse(moot) ? { kind: 'moot', moot } : { kind: 'creating' };
  } catch (err) {
    if (err instanceof KubeError && err.status === 404) return { kind: 'creating' };
    if (err instanceof KubeError && err.status === 403) return { kind: 'unreadable' };
    throw err;
  }
}


/** What a person is told when the namespace's Moot is not there yet: nothing was sent anywhere. */
export function mootBeingCreated(namespace: string): MootBeingCreatedError {
  return new MootBeingCreatedError(
    `The Moot of namespace ${namespace} is being created, so CrewForge sent nothing. The operator makes it when a crew appears; try again in a moment.`,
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
  name: string;
  namespace: string;
  ready: boolean;
  doorAddress?: string;
  created?: string;
  conditions: MootCondition[];
  crews: number;
  /** Where people sign in at the door, when the Moot says. */
  issuer?: string;
}

/** Turns a MootList body into summaries sorted by namespace; a Moot being deleted is left out. */
export function parseMootList(body: string): MootSummary[] {
  const parsed = JSON.parse(body) as { items?: MootObject[] };
  return (parsed.items ?? [])
    .filter((m) => m.metadata?.namespace && m.metadata.name === MOOT_NAME && inUse(m))
    .map(summaryOf)
    .sort((a, b) => a.namespace.localeCompare(b.namespace));
}

const isReady = (conditions: MootCondition[]): boolean => conditions.some((c) => c.type === 'Ready' && c.status === 'True');

/** The issuer people sign in at, when the Moot names one. */
function issuerOf(m: MootObject): string | undefined {
  const issuer = m.spec?.door?.access?.oidc?.issuerURL;
  return typeof issuer === 'string' && issuer ? issuer : undefined;
}

/** What a Moot says of itself: its name, namespace and when it was made. */
function identityOf(m: MootObject): Pick<MootSummary, 'name' | 'namespace' | 'created'> {
  return { name: m.metadata?.name ?? MOOT_NAME, namespace: m.metadata?.namespace ?? '', created: m.metadata?.creationTimestamp };
}

/** What the operator reports of a Moot: its door, how it stands and its crews. */
function statusOf(m: MootObject): Pick<MootSummary, 'ready' | 'doorAddress' | 'conditions' | 'crews'> {
  const conditions = m.status?.conditions ?? [];
  return { ready: isReady(conditions), doorAddress: m.status?.doorAddress || undefined, conditions, crews: m.status?.crews?.length ?? 0 };
}

function summaryOf(m: MootObject): MootSummary {
  const issuer = issuerOf(m);
  return { ...identityOf(m), ...statusOf(m), ...(issuer ? { issuer } : {}) };
}

/**
 * The Moots in the given namespaces, or in every namespace when none are given. A namespace that
 * cannot be read, or a cluster without the Moot kind, simply has none to show: the view's crews
 * are what matter, and they report their own failures.
 */
export async function listMoots(api: KubeTransport, namespaces: string[]): Promise<MootSummary[]> {
  const paths = namespaces.length === 0 ? [MOOTS_PATH] : namespaces.map(namespacedMootsPath);
  const lists = await Promise.all(paths.map((p) => api.request('GET', p).then(parseMootList, (): MootSummary[] => [])));
  return lists.flat();
}

/** How a Moot stands, in a word. */
export function mootState(moot: MootSummary): string {
  if (moot.ready) return 'Ready';
  return moot.doorAddress ? 'Not ready' : 'Starting';
}
