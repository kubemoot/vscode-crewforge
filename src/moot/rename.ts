import { mootNameProblem } from '../k8s/paths';
import { crewCount, isReady, mootState, originOf, summaryOf, type MootObject } from '../k8s/moot';
import { KUBEMOOT_GROUP, type Manifest } from '../source/manifests';

/** Why Rename is not available for a Moot, or undefined when it is: Kubernetes cannot rename an object, so a Moot is copied, and a crew cannot move with it. */
export function renameBlocked(crews: number, deleting = false): string | undefined {
  if (deleting) return 'The operator is deleting this Moot.';
  return crews > 0 ? 'Move or delete its crews first' : undefined;
}

/** The steps Rename reports as it goes. */
export type RenameStep = 'check' | 'create' | 'ready' | 'memory' | 'recheck' | 'delete' | 'gone' | 'done';

/**
 * What Rename did: the new Moot's name, or what stopped it in plain words, whether the old Moot is still there, and whether
 * the copy (the new Moot) was left behind, so the caller can offer to delete it.
 */
export type RenameResult = { ok: true; name: string } | { ok: false; problem: string; step: RenameStep; oldKept: boolean; newLeft?: boolean };

/** The memory of a Moot as it was read for carrying over: the export and how many facts it holds. */
export interface MootMemory {
  zip: Buffer;
  facts: number;
}

/** Carries the Moot memory over, through the same export and import the memory page uses. */
export interface MemoryCarry {
  /** Reads the old Moot's memory; undefined when it cannot be read (the memory is read through a crew of the Moot, and a Moot with no crew has none). */
  read: (old: MootObject) => Promise<MootMemory | undefined>;
  /** Imports the export into the new Moot. */
  import: (moot: MootObject, memory: MootMemory) => Promise<void>;
  /** How many facts the new Moot's memory holds now. */
  count: (moot: MootObject) => Promise<number>;
  /** Asks whether to go on when the memory cannot be read, so cannot be carried over. */
  acceptUnreadable: (old: string) => Promise<boolean>;
}

/** What Rename needs from the cluster; each is one request or one look, so the steps are driven by state. */
export interface RenameDeps {
  read: (name: string) => Promise<MootObject | undefined>;
  /** Creates a Moot manifest and nothing else: a name that exists is refused, never merged into; a cancel or a failure throws. */
  create: (moot: Manifest) => Promise<void>;
  remove: (name: string) => Promise<void>;
  /** The crews the Moots view lists for a Moot's space. */
  crewsOf: (namespace: string) => number;
  progress: (message: string) => void;
  /** Waits between two looks. */
  pause: () => Promise<void>;
  memory?: MemoryCarry;
  /** The most looks at one wait before it ends with "still waiting". */
  maxLooks?: number;
}

/** A safety net, not flow control: each wait ends when the cluster reports the state, and only this many looks end a wait that never does. */
export const MAX_LOOKS = 150;
/** A safety net: the pause between two looks at the cluster, 2 s by default; the waits are driven by what each look reads. */
export const LOOK_PAUSE_MS = 2000;

/** Labels and annotations the cluster, kubectl, Flux or Helm set, which a copy must not carry. */
const NOT_COPIED = (key: string): boolean => key.includes('fluxcd.io') || key.includes('meta.helm.sh') || key.startsWith('kubectl.kubernetes.io/') || key.startsWith('kubernetes.io/') || key === 'app.kubernetes.io/managed-by';

/** The user's own entries of a labels or annotations map. */
function userEntries(map: Record<string, string> | undefined): Record<string, string> | undefined {
  const kept = Object.entries(map ?? {}).filter(([key]) => !NOT_COPIED(key));
  return kept.length ? Object.fromEntries(kept) : undefined;
}

/** The copy of a Moot under another name: the same spec and the user's own labels and annotations, and nothing the cluster or Flux set. */
export function renamedManifest(old: MootObject, name: string): Manifest {
  const labels = userEntries(old.metadata?.labels);
  const annotations = userEntries(old.metadata?.annotations);
  const metadata = { name, ...(labels ? { labels } : {}), ...(annotations ? { annotations } : {}) };
  return { apiVersion: `${KUBEMOOT_GROUP}/v1alpha1`, kind: 'Moot', metadata, spec: structuredClone(old.spec ?? {}) } as Manifest;
}

const fail = (problem: string, step: RenameStep, more: { oldKept?: boolean; newLeft?: boolean } = {}): RenameResult => ({ ok: false, problem, step, oldKept: more.oldKept ?? true, ...(more.newLeft ? { newLeft: true } : {}) });

const said = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** What stops the Moot being renamed whatever the new name is: it is gone, it is being deleted, Flux owns it, or it has crews. */
function mootProblem(old: string, moot: MootObject | undefined, deps: Pick<RenameDeps, 'crewsOf'>): string | undefined {
  if (!moot) return `There is no Moot named ${old} on this cluster any more.`;
  if (originOf(moot) === 'git') return `Flux applies ${old} from git and would make it again. Rename the manifest in git instead.`;
  const blocked = renameBlocked(crewCount(moot, deps.crewsOf), moot.metadata?.deletionTimestamp !== undefined);
  return blocked ? `${old} cannot be renamed: ${blocked}.` : undefined;
}

/** What stops a rename before anything changes: the name, a Moot that is not there, one Flux owns, crews, or a name that is taken. */
export async function renameProblem(old: string, wanted: string, deps: Pick<RenameDeps, 'read' | 'crewsOf'>): Promise<{ problem?: string; moot?: MootObject }> {
  const bad = mootNameProblem(wanted) ?? (wanted.trim() === old ? `The name is already ${old}.` : undefined);
  if (bad) return { problem: bad };
  const moot = await deps.read(old);
  const stopped = mootProblem(old, moot, deps);
  if (stopped) return { problem: stopped };
  if (await deps.read(wanted.trim())) return { problem: `${wanted.trim()} already exists on this cluster. Nothing was changed.` };
  return { moot };
}

/** What a wait found: whether the state held, the last Moot read, and the error when a read failed (a failed read is not "not yet": the wait says so). */
interface Waited {
  held: boolean;
  moot?: MootObject;
  error?: string;
}

/** Looks until the state holds, a read fails, or the looks run out. */
async function until(name: string, held: (m: MootObject | undefined) => boolean, deps: RenameDeps): Promise<Waited> {
  let moot: MootObject | undefined;
  for (let i = 0; i < (deps.maxLooks ?? MAX_LOOKS); i++) {
    try {
      moot = await deps.read(name);
    } catch (err) {
      return { held: false, moot, error: said(err) };
    }
    if (held(moot)) return { held: true, moot };
    await deps.pause();
  }
  return { held: false, moot };
}

/** The words that say how a Moot that is not Ready stands, or nothing when it could not be read. */
function stateOf(moot: MootObject | undefined): string {
  return moot ? ' (it is ' + mootState(summaryOf(moot)) + ')' : '';
}

const readyNow = (m: MootObject | undefined): boolean => m !== undefined && isReady(m.status?.conditions ?? []);

/** Reads the old Moot's memory before anything is created; a read that fails stops the rename, and one that cannot be made asks first. */
async function memoryOf(old: MootObject, name: string, deps: RenameDeps): Promise<{ memory?: MootMemory; stop?: RenameResult }> {
  if (!deps.memory) return {};
  let memory: MootMemory | undefined;
  try {
    memory = await deps.memory.read(old);
  } catch (err) {
    return { stop: fail(`Could not read the memory of ${name}, so it cannot be carried over: ${said(err)} Nothing was changed.`, 'check') };
  }
  if (memory || (await deps.memory.acceptUnreadable(name))) return { memory };
  return { stop: fail(`${name} was not renamed: its memory cannot be read to carry it over. Nothing was changed.`, 'check') };
}

/** Carries the memory into the new Moot and checks the fact count matches before anything is deleted. */
async function carryMemory(old: string, fresh: MootObject, memory: MootMemory | undefined, deps: RenameDeps): Promise<RenameResult | undefined> {
  if (!memory || !deps.memory || memory.facts === 0) return undefined;
  const name = fresh.metadata?.name ?? '';
  deps.progress(`Carrying the memory of ${old} over to ${name}`);
  try {
    await deps.memory.import(fresh, memory);
    const now = await deps.memory.count(fresh);
    if (now === memory.facts) return undefined;
    return fail(`The memory of ${old} has ${memory.facts} facts and ${name} holds ${now} after the import. ${old} was kept.`, 'memory', { newLeft: true });
  } catch (err) {
    return fail(`Could not carry the memory of ${old} over to ${name}: ${said(err)} ${old} was kept.`, 'memory', { newLeft: true });
  }
}

/**
 * Renames a Moot by copying it: creates the new Moot with the same spec, waits until it is Ready, carries its memory over and
 * checks the count, re-checks the old Moot, deletes it and waits until it is gone. The old Moot is never deleted unless the new
 * one is Ready and holds its memory. Each step is driven by what the cluster reports.
 */
export async function renameMoot(old: string, wanted: string, deps: RenameDeps): Promise<RenameResult> {
  const name = wanted.trim();
  const checked = await renameProblem(old, wanted, deps).catch((err: unknown) => ({ problem: `Could not check the names: ${said(err)}`, moot: undefined }));
  if (checked.problem || !checked.moot) return fail(checked.problem ?? 'The Moot could not be read.', 'check');
  const carried = await memoryOf(checked.moot, old, deps);
  if (carried.stop) return carried.stop;
  deps.progress(`Creating the Moot ${name} with the settings of ${old}`);
  try {
    await deps.create(renamedManifest(checked.moot, name));
  } catch (err) {
    return fail(`Could not create ${name}: ${said(err)} ${old} was kept.`, 'create');
  }
  deps.progress(`Waiting until ${name} is Ready`);
  const ready = await until(name, readyNow, deps);
  if (!ready.held) {
    const why = ready.error ? ` (it could not be read: ${ready.error})` : stateOf(ready.moot);
    return fail(`${name} was created but is not Ready${why}. ${old} was kept.`, 'ready', { newLeft: true });
  }
  const stopped = await carryMemory(old, ready.moot as MootObject, carried.memory, deps);
  return stopped ?? removeOld(old, name, deps);
}

/** The last steps: the old Moot is read and checked again, deleted, and waited for. */
async function removeOld(old: string, name: string, deps: RenameDeps): Promise<RenameResult> {
  deps.progress(`Checking ${old} once more`);
  const again = await deps.read(old).then((m) => mootProblem(old, m, deps), (err: unknown) => `Could not read ${old} to check it: ${said(err)}`);
  if (again) return fail(`${old} changed while ${name} was made: ${again} Nothing was deleted; both Moots exist.`, 'recheck', { newLeft: true });
  deps.progress(`Deleting the old Moot ${old}`);
  try {
    await deps.remove(old);
  } catch (err) {
    return fail(`${name} is Ready, but ${old} could not be deleted: ${said(err)} Both Moots exist now.`, 'delete');
  }
  const gone = await until(old, (m) => m === undefined, deps);
  if (gone.held) return { ok: true, name };
  const why = gone.error ? `Could not read ${old} to see whether it is gone (${gone.error}). Nothing was lost: ${name} is Ready with the same settings.` : `${name} is Ready. ${old} is still being deleted: the operator is removing its data.`;
  return fail(why, 'gone', { oldKept: false });
}
