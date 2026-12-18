import * as fs from 'node:fs';
import * as path from 'node:path';
import type { Connection } from '../connection';
import { redact } from '../redact';
import type { Exec } from '../source/render';

export interface CreateCrewRequest {
  /** The technical name: a DNS label, the Kubernetes name of the crew's objects. */
  name: string;
  /** The name people read, any one line of text; kmoot stores it as the Crew's display-name annotation. */
  displayName: string;
  parent: string;
  members: number;
  /** The CrewArchetype the crew runs on, written as `Crew.spec.archetype`; kmoot's default (panel) when absent. */
  archetype?: string;
  /** The scaffold shape kmoot's `--template` picks; the Kubernetes-reading starter when absent. */
  template?: string;
}

/** The scaffold shape a new crew starts from: a coordinator and the members of the Kubernetes-reading starter. */
export const DEFAULT_TEMPLATE = 'kubernetes-reader';

/** The CrewArchetype a new crew runs on unless the person picks another: the one the operator installs. */
export const DEFAULT_CREW_ARCHETYPE = 'panel';

/**
 * The kmoot command that scaffolds a crew as a Helm chart. kmoot owns the crew
 * templates; CrewForge only asks for them. The crew ships no models and names no model
 * server: its scheduling policy states what it needs, and the scheduler matches that
 * against the cluster's model catalog.
 */
const takesMembers = (request: CreateCrewRequest, how: ScaffoldWay): boolean => !how.crewInit || (request.template ?? DEFAULT_TEMPLATE) === 'kubernetes-reader';

export function createArgs(request: CreateCrewRequest, context?: string, how: ScaffoldWay = {}): string[] {
  const head = how.crewInit ? ['crew', 'init'] : ['create'];
  // --members sizes the kubernetes-reader starter (kmoot refuses it with the coordinator template), and the older `create` takes it always.
  const size = takesMembers(request, how) ? ['--members', String(request.members)] : [];
  const folder = how.crewInit || how.dirFlag ? '--dir' : '-o';
  const args = [...head, request.name, '--display-name', request.displayName, '--chart', '--no-input', ...size, folder, request.parent];
  // `--template` is the scaffold shape and `--archetype` the CrewArchetype; a kmoot without `--template` is refused before it runs (kmootProblem).
  if (how.crewInit) args.push('--template', request.template ?? DEFAULT_TEMPLATE, '--archetype', request.archetype ?? DEFAULT_CREW_ARCHETYPE);
  if (context) args.push('--context', context);
  return args;
}

/** What this kmoot can do: scaffold with `crew init`, and name the target folder with `--dir` (the replacement of the deprecated `-o`). */
export interface ScaffoldWay {
  crewInit?: boolean;
  dirFlag?: boolean;
}

/** The ways of scaffolding the installed kmoot offers, found by asking its help. */
export async function scaffoldWay(exec: Exec): Promise<ScaffoldWay> {
  const init = await crewInitHelp(exec);
  if (init !== undefined) return { crewInit: true, dirFlag: true };
  const help = await exec('kubectl-kmoot', ['create', '--help']).catch(() => undefined);
  return { dirFlag: help?.code === 0 && help.stdout.includes('--dir') };
}

/** A failure of kmoot while scaffolding: a plain message to show, and kmoot's own words, redacted, for the output channel. */
export class ScaffoldError extends Error {
  constructor(
    message: string,
    readonly detail: string,
  ) {
    super(message);
    this.name = 'ScaffoldError';
  }
}

/** What kmoot's refusal means, in plain words. */
export function explainScaffoldFailure(stderr: string, request: CreateCrewRequest): string {
  if (/already exists/i.test(stderr)) return `A folder named ${request.name} already exists in ${request.parent}. Pick another name or another folder.`;
  if (/names a CrewArchetype|--archetype names the CrewArchetype/i.test(stderr)) return `kmoot did not accept the CrewArchetype ${request.archetype ?? DEFAULT_CREW_ARCHETYPE}. Choose one the cluster has (kubectl kmoot archetype list), or leave it as ${DEFAULT_CREW_ARCHETYPE}.`;
  if (/--members|archetype/i.test(stderr)) return 'This kmoot and CrewForge disagree about how many agents a new crew starts with. Install the current kmoot release and try again.';
  if (/unknown (flag|command)/i.test(stderr)) return 'This kmoot does not understand the way CrewForge asked it to create the crew. Install the current kmoot release and try again.';
  return `kmoot could not create the crew ${request.name}.`;
}

/** The kmoot release whose `create` takes `--display-name` and scaffolds crews that select models from the cluster's catalog, as named to the user. */
export const KMOOT_MIN_VERSION = '0.19.0';

/**
 * The first kmoot build of that release: candidate 0.19.0-rc.1. By semver precedence
 * 0.19.0-rc.0 < 0.19.0-rc.1 < 0.19.0, so 0.18.x and earlier are refused, while the
 * candidates of 0.19.0 from rc.1 on, and every later release, pass.
 */
export const KMOOT_MIN_BUILD = '0.19.0-rc.1';

export const KMOOT_RELEASES = 'https://github.com/kubemoot/kmoot/releases';

/** One dot-separated prerelease identifier: numeric ones compare as numbers. */
type Identifier = number | string;

/** A semantic version: major, minor, and patch, and its prerelease identifiers (none for a release). */
export interface Version {
  release: [number, number, number];
  prerelease: Identifier[];
}

/** A prerelease identifier per semver: a number without leading zeros, or text with a letter or hyphen. */
const IDENTIFIER = String.raw`(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)`;
const SEMVER = new RegExp(String.raw`^v?(\d+)\.(\d+)\.(\d+)(?:-(${IDENTIFIER}(?:\.${IDENTIFIER})*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$`);

/** Parses "0.14.0", "v0.14.0", or "0.15.0-rc.1" (build metadata after "+" is ignored); undefined for anything else, such as "dev". */
export function parseVersion(text: string): Version | undefined {
  const m = SEMVER.exec(text.trim());
  if (!m) return undefined;
  const prerelease = m[4] ? m[4].split('.').map((id): Identifier => (/^\d+$/.test(id) ? Number(id) : id)) : [];
  return { release: [Number(m[1]), Number(m[2]), Number(m[3])], prerelease };
}

/** Semver precedence of two identifiers: numbers by value, below any text; text by ASCII order. */
function compareIdentifiers(a: Identifier, b: Identifier): number {
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  if (typeof a === 'number') return -1;
  if (typeof b === 'number') return 1;
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

/** Semver precedence of two prereleases: a release (none) is above any prerelease of it. */
function comparePrereleases(a: Identifier[], b: Identifier[]): number {
  if (a.length === 0 || b.length === 0) return b.length - a.length;
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const order = compareIdentifiers(a[i], b[i]);
    if (order !== 0) return order;
  }
  return a.length - b.length;
}

/** Semver precedence: negative when a is older than b, zero when equal, positive when newer. */
export function compareVersions(a: Version, b: Version): number {
  for (let i = 0; i < 3; i++) {
    if (a.release[i] !== b.release[i]) return a.release[i] - b.release[i];
  }
  return comparePrereleases(a.prerelease, b.prerelease);
}

/** True when version is at least minimum by semver precedence, so 0.14.0-rc.1 is below 0.14.0. */
export function atLeast(version: Version, minimum: Version): boolean {
  return compareVersions(version, minimum) >= 0;
}

const MINIMUM = parseVersion(KMOOT_MIN_BUILD) as Version;

function missingKmoot(): string {
  return `Creating a crew needs kmoot ${KMOOT_MIN_VERSION} or later on your PATH, and none was found. Install it from the kmoot releases page.`;
}

/** The flag of `kubectl kmoot create` that stores the crew's display name. */
export const DISPLAY_NAME_FLAG = '--display-name';

/**
 * Why kmoot cannot scaffold a chart here, or undefined when it can: missing from the
 * PATH, older than the release with the starter crew, or without display names. A
 * development build ("dev") cannot be compared by version; its help says what it can do.
 */
export async function kmootProblem(exec: Exec, where: Where = whereOnPath): Promise<string | undefined> {
  const result = await exec('kubectl-kmoot', ['version', '--short']);
  if (result.code === 127) return missingKmoot();
  const found = result.stdout.trim();
  const at = await where('kubectl-kmoot');
  const place = at ? ` at ${at}` : '';
  if (result.code !== 0) return `Creating a crew needs kmoot ${KMOOT_MIN_VERSION} or later; \`kubectl kmoot version\` failed${place}: ${result.stderr.trim() || found}. Install a current release from the kmoot releases page.`;
  const version = parseVersion(found);
  if (version && !atLeast(version, MINIMUM)) return `Creating a crew needs kmoot ${KMOOT_MIN_VERSION} or later (for the starter crew); found kmoot ${found}${place}. Install a current release from the kmoot releases page.`;
  return (await lacksDisplayNames(exec, found, place)) ?? (await lacksTemplate(exec, found, place));
}

/** Why this kmoot cannot scaffold with a CrewArchetype, or undefined when its `crew init` takes `--template`, which frees `--archetype` to name it. */
async function lacksTemplate(exec: Exec, found: string, place: string): Promise<string | undefined> {
  if ((await crewInitHelp(exec))?.includes('--template')) return undefined;
  return `Creating a crew needs a kmoot whose crew init takes --template, so --archetype can name the crew's CrewArchetype; found kmoot ${found}${place}. Update kmoot: kubectl krew upgrade kmoot.`;
}

/** Whether this kmoot scaffolds with `kubectl kmoot crew init` (0.23 or later), which it reports by answering that command's help; older ones have only `kubectl kmoot create`. */
export async function supportsCrewInit(exec: Exec): Promise<boolean> {
  return (await crewInitHelp(exec)) !== undefined;
}

/** The help of `kubectl kmoot crew init`; undefined when this kmoot has no such command. */
async function crewInitHelp(exec: Exec): Promise<string | undefined> {
  const help = await exec('kubectl-kmoot', ['crew', 'init', '--help']).catch(() => undefined);
  return help?.code === 0 && help.stdout.includes('init') ? help.stdout : undefined;
}

/** Where a program is found, as a path; undefined when it is not on the search path. */
export type Where = (program: string) => Promise<string | undefined>;

/** The first file named `program` in a PATH-style list of folders, as the shell would find it; undefined when there is none. */
export function findOnPath(program: string, pathList: string | undefined, isFile: (file: string) => boolean, separator: string = path.delimiter): string | undefined {
  for (const dir of (pathList ?? '').split(separator)) {
    if (dir && isFile(path.join(dir, program))) return path.join(dir, program);
  }
  return undefined;
}

const isExecutableFile = (file: string): boolean => {
  try {
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
};

/** Where kmoot (or another program) is on this machine's PATH. */
const whereOnPath: Where = (program) => Promise.resolve(findOnPath(program, process.env.PATH, isExecutableFile));

/**
 * Why kmoot cannot store a display name, or undefined when it can. Its help is asked, not
 * its version, so the check holds whichever release first carries the flag.
 */
async function lacksDisplayNames(exec: Exec, found: string, place = ''): Promise<string | undefined> {
  const help = await exec('kubectl-kmoot', (await supportsCrewInit(exec)) ? ['crew', 'init', '--help'] : ['create', '--help']);
  if (help.code === 0 && help.stdout.includes(DISPLAY_NAME_FLAG)) return undefined;
  return `Creating a crew needs a kmoot whose create command takes ${DISPLAY_NAME_FLAG}, which stores the name people read; found kmoot ${found}${place}. Install a current release from the kmoot releases page.`;
}

/** Runs kmoot to scaffold the crew; returns the new chart's folder and kmoot's warnings (for the output channel, never a notification). */
export async function scaffoldCrew(exec: Exec, request: CreateCrewRequest, connection?: Pick<Connection, 'source' | 'context'>): Promise<{ root: string; warnings: string }> {
  const env = connection ? { KUBECONFIG: connection.source } : undefined;
  const stray = path.join(request.parent, `${request.name}-moot.yaml`);
  const hadStray = fs.existsSync(stray);
  const result = await exec('kubectl-kmoot', createArgs(request, connection?.context, await scaffoldWay(exec)), { env, cwd: request.parent });
  if (result.code === 127) throw new Error(missingKmoot());
  if (result.code !== 0) {
    const said = result.stderr.trim() || result.stdout.trim();
    throw new ScaffoldError(explainScaffoldFailure(said, request), redact(said));
  }
  const root = path.join(request.parent, request.name);
  keepWithCrew(stray, hadStray, root);
  return { root, warnings: redact(result.stderr.trim()) };
}

/**
 * A Moot manifest kmoot left beside the new crew (in the workspace folder the crew was made in) was not asked for there:
 * it moves into the crew's own folder, so Delete Files removes it with the crew and the workspace root stays as it was.
 * A file that was there before the scaffold is the person's and stays.
 */
export function keepWithCrew(stray: string, hadStray: boolean, root: string): void {
  if (hadStray || !fs.existsSync(stray) || !fs.existsSync(root)) return;
  fs.renameSync(stray, path.join(root, path.basename(stray)));
}
