import { mootNameProblem } from '../k8s/paths';
import { mootState, originOf, type MootObject, type MootSummary } from '../k8s/moot';
import { KUBEMOOT_GROUP, type Manifest } from '../source/manifests';

/** Why Rename is not available for a Moot, or undefined when it is: Kubernetes cannot rename an object, so a Moot is copied, and a crew cannot move with it. */
export function renameBlocked(crews: number, deleting = false): string | undefined {
  if (deleting) return 'The operator is deleting this Moot.';
  return crews > 0 ? 'Move or delete its crews first' : undefined;
}

/** The steps Rename reports as it goes. */
export type RenameStep = 'check' | 'create' | 'ready' | 'delete' | 'gone' | 'done';

/** What Rename did: the new Moot's name, or what stopped it in plain words and whether the old Moot is still there. */
export type RenameResult = { ok: true; name: string } | { ok: false; problem: string; step: RenameStep; oldKept: boolean };

/** What Rename needs from the cluster; each is one request or one look, so the steps are driven by state. */
export interface RenameDeps {
  read: (name: string) => Promise<MootObject | undefined>;
  /** Applies a Moot manifest. */
  create: (moot: Manifest) => Promise<void>;
  remove: (name: string) => Promise<void>;
  /** The crews the Moots view lists for a Moot's space. */
  crewsOf: (namespace: string) => number;
  progress: (message: string) => void;
  /** Waits between two looks; a safety net, never the flow. */
  pause: () => Promise<void>;
  /** The most looks at one wait before it ends with "still waiting". */
  maxLooks?: number;
}

const LOOKS = 150;

/** The copy of a Moot under another name: the same spec, every setting, and nothing the cluster set. */
export function renamedManifest(old: MootObject, name: string): Manifest {
  return { apiVersion: `${KUBEMOOT_GROUP}/v1alpha1`, kind: 'Moot', metadata: { name }, spec: structuredClone(old.spec ?? {}) } as Manifest;
}

const fail = (problem: string, step: RenameStep, oldKept = true): RenameResult => ({ ok: false, problem, step, oldKept });

const isReady = (m: MootObject): boolean => m.status?.conditions?.some((c) => c.type === 'Ready' && c.status === 'True') ?? false;

/** The crews a Moot has: what it reports, and what the Moots view lists for its space. */
function crewsOf(moot: MootObject, deps: Pick<RenameDeps, 'crewsOf'>): number {
  const space = moot.status?.namespace;
  return Math.max(moot.status?.crews?.length ?? 0, space ? deps.crewsOf(space) : 0);
}

/** What stops the Moot being renamed whatever the new name is: it is gone, Flux owns it, or it has crews. */
function mootProblem(old: string, moot: MootObject | undefined, deps: Pick<RenameDeps, 'crewsOf'>): string | undefined {
  if (!moot) return `There is no Moot named ${old} on this cluster any more.`;
  if (originOf(moot) === 'git') return `Flux applies ${old} from git and would make it again. Rename the manifest in git instead.`;
  const blocked = renameBlocked(crewsOf(moot, deps));
  return blocked ? `${old} has crews. ${blocked}.` : undefined;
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

/** Looks until the state holds or the looks run out; returns the last Moot read, and whether it held. */
async function until(name: string, held: (m: MootObject | undefined) => boolean, deps: RenameDeps): Promise<{ held: boolean; moot?: MootObject }> {
  let moot: MootObject | undefined;
  for (let i = 0; i < (deps.maxLooks ?? LOOKS); i++) {
    moot = await deps.read(name);
    if (held(moot)) return { held: true, moot };
    await deps.pause();
  }
  return { held: false, moot };
}

const said = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/**
 * Renames a Moot by copying it: creates the new Moot with the same spec, waits until it is Ready, deletes the old one and waits
 * until it is gone. The old Moot is never deleted unless the new one is Ready. Each step is driven by what the cluster reports.
 */
export async function renameMoot(old: string, wanted: string, deps: RenameDeps): Promise<RenameResult> {
  const name = wanted.trim();
  const checked = await renameProblem(old, wanted, deps).catch((err: unknown) => ({ problem: `Could not check the names: ${said(err)}`, moot: undefined }));
  if (checked.problem || !checked.moot) return fail(checked.problem ?? 'The Moot could not be read.', 'check');
  deps.progress(`Creating the Moot ${name} with the settings of ${old}`);
  try {
    await deps.create(renamedManifest(checked.moot, name));
  } catch (err) {
    return fail(`Could not create ${name}: ${said(err)} ${old} was kept.`, 'create');
  }
  deps.progress(`Waiting until ${name} is Ready`);
  const ready = await until(name, (m) => m !== undefined && isReady(m), deps).catch((): { held: boolean; moot?: MootObject } => ({ held: false }));
  if (!ready.held) return fail(`${name} was created but is not Ready${stateOf(ready.moot)}. ${old} was kept. Look at ${name} and rename again, or delete ${name}.`, 'ready');
  return removeOld(old, name, deps);
}

/** The words that say how a Moot that is not Ready stands, or nothing when it could not be read. */
function stateOf(moot: MootObject | undefined): string {
  return moot ? ' (it is ' + mootState(summaryOf(moot)) + ')' : '';
}

/** The summary of a Moot read as an object. */
function summaryOf(m: MootObject): MootSummary {
  const ready = isReady(m);
  return { name: m.metadata?.name ?? '', namespace: m.status?.namespace ?? '', ready, doorAddress: m.status?.doorAddress, conditions: m.status?.conditions ?? [], crews: 0 };
}

/** The last two steps: the new Moot is Ready, so the old one is deleted and waited for. */
async function removeOld(old: string, name: string, deps: RenameDeps): Promise<RenameResult> {
  deps.progress(`Deleting the old Moot ${old}`);
  try {
    await deps.remove(old);
  } catch (err) {
    return fail(`${name} is Ready, but ${old} could not be deleted: ${said(err)} Both Moots exist now.`, 'delete');
  }
  const gone = await until(old, (m) => m === undefined, deps).catch(() => ({ held: false }));
  if (!gone.held) return fail(`${name} is Ready. ${old} is still being deleted: the operator is removing its data.`, 'gone', false);
  return { ok: true, name };
}
