import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import type { Manifest } from '../source/manifests';
import type { Exec } from '../source/render';

/** The version git holds in place of the real one; a build stamps it from the tags. */
export const PLACEHOLDER = '0.0.0';

const BEFORE = '(^|["\' /])';
const AFTER = '(?=["\' ]|$)';
const TAGGED = String.raw`:0\.0\.0`;

/** An image reference whose tag is the placeholder: the name after a delimiter, `:0.0.0`, then a delimiter or the end of the line. */
const IMAGE_PLACEHOLDER = new RegExp(`${BEFORE}([a-z0-9][a-z0-9._-]*)${TAGGED}${AFTER}`, 'gm');

/** Any reference at the placeholder, however its name is spelled (the same delimiters, a wider name): what must not be left once the stamp has run. */
const ANY_PLACEHOLDER = new RegExp(String.raw`${BEFORE}([^\s"':]{1,200})${TAGGED}${AFTER}`, 'gm');

const FINAL_TAG = /^v(\d+)\.(\d+)\.(\d+)$/;

/** Whether a git toplevel is an umbrella that gathers other repositories as submodules, whose tags say nothing of a crew inside it. */
async function isUmbrella(toplevel: string): Promise<boolean> {
  return fs.access(path.join(toplevel, '.gitmodules')).then(
    () => true,
    () => false,
  );
}

/**
 * The newest final tag (vX.Y.Z, no suffix) reachable from `rev` (HEAD when not given) in the git repository a source lives in, as X.Y.Z;
 * undefined when it has none, is no repository, or lives inside an umbrella repository (its toplevel gathers submodules), since
 * those tags belong to the umbrella and not to the crew. A crew in a subfolder of its own repository, such as crews/<crew>, takes that repository's tags.
 */
export async function newestFinalTag(exec: Exec, root: string, rev = 'HEAD'): Promise<string | undefined> {
  const top = await exec('git', ['rev-parse', '--show-toplevel'], { cwd: root }).catch(() => undefined);
  const toplevel = top?.code === 0 ? top.stdout.trim() : '';
  if (!toplevel || (path.resolve(toplevel) !== path.resolve(root) && (await isUmbrella(toplevel)))) return undefined;
  const listed = await exec('git', ['tag', '--merged', rev, '--list', 'v*'], { cwd: root }).catch(() => undefined);
  if (listed?.code !== 0) return undefined;
  const versions = listed.stdout
    .split('\n')
    .map((t) => FINAL_TAG.exec(t.trim()))
    .filter((m): m is RegExpExecArray => m !== null)
    .map((m) => m.slice(1).map(Number));
  if (versions.length === 0) return undefined;
  const newest = versions.reduce((a, b) => (compare(a, b) >= 0 ? a : b), versions[0]);
  return newest.join('.');
}

function compare(a: number[], b: number[]): number {
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}

/** What a deploy says, once, when a chart holds the placeholder and its repository has no release tag to stamp it with. */
export const NO_TAG_NOTE = "no release tag found, deployed the chart's own version";

/** The version a source deploy stamps, as the release build would: the newest final tag of the source's repository; undefined when there is none. */
export async function stampVersion(exec: Exec, root: string, rev?: string): Promise<string | undefined> {
  return newestFinalTag(exec, root, rev);
}

/** Whether a chart folder holds the placeholder anywhere a stamp would change: an image tag, or Chart.yaml's version or appVersion. */
export async function holdsPlaceholder(root: string): Promise<boolean> {
  for (const file of await yamlFiles(root)) {
    const text = await fs.readFile(file, 'utf8');
    if (imagesLeft(text).length > 0) return true;
    if (path.basename(file) === 'Chart.yaml' && path.dirname(file) === root && stampChartYaml(text, '1.0.0') !== text) return true;
  }
  return false;
}

/** Text with every image tag of the placeholder replaced by the version. */
export function stampImageTags(text: string, version: string): string {
  return text.replaceAll(IMAGE_PLACEHOLDER, `$1$2:${version}`);
}

/** The images in a text that still carry the placeholder, by name. */
export function imagesLeft(text: string): string[] {
  return [...text.matchAll(ANY_PLACEHOLDER)].map((m) => `${m[2].split('/').pop()}:${PLACEHOLDER}`);
}

const PLACEHOLDER_VALUE = /^["']?0\.0\.0["']?\s*$/;

/** Chart.yaml with the top-level version and appVersion set to the version, only where git holds the placeholder; a real version is left alone. */
export function stampChartYaml(text: string, version: string): string {
  const lines = text.split('\n');
  const at = (key: string) => lines.findIndex((l) => l.startsWith(`${key}:`));
  const holds = (i: number) => i >= 0 && PLACEHOLDER_VALUE.test(lines[i].slice(lines[i].indexOf(':') + 1).trim());
  const v = at('version');
  const a = at('appVersion');
  const addApp = holds(v) && a < 0;
  if (holds(v)) lines[v] = `version: ${version}`;
  if (holds(a)) lines[a] = `appVersion: "${version}"`;
  if (addApp) lines.splice(v + 1, 0, `appVersion: "${version}"`);
  return lines.join('\n');
}

/** A rendered manifest with every image tag of the placeholder stamped; a bundle's images are stamped here, as a chart's are in its copy. */
export function stampManifests(manifests: Manifest[], version: string): Manifest[] {
  return manifests.map((m) => walk(m, (s) => stampImageTags(s, version)) as Manifest);
}

/** The images the manifests still carry at the placeholder; none once they are stamped. */
export function manifestImagesLeft(manifests: Manifest[]): string[] {
  const found: string[] = [];
  for (const m of manifests) {
    walk(m, (s) => {
      found.push(...imagesLeft(s));
      return s;
    });
  }
  return found;
}

function walk(value: unknown, change: (s: string) => string): unknown {
  if (typeof value === 'string') return change(value);
  if (Array.isArray(value)) return value.map((v) => walk(v, change));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, walk(v, change)]));
  return value;
}

/** What a refused stamp says: a placeholder left anywhere means an image that would not be found. */
export function leftError(label: string, left: string[]): Error {
  return new Error(`${label} still has ${[...new Set(left)].join(', ')} after stamping, so an image would not be found. Give each image a tag the build stamps (NAME:${PLACEHOLDER}).`);
}

const SKIPPED = new Set(['.git', 'node_modules', 'charts']);

/**
 * A copy of a chart folder with the version stamped, for `helm upgrade --install`: Chart.yaml's version and appVersion and
 * every image tag of the placeholder in its YAML. The source itself is never changed. The caller removes the returned folder's parent.
 */
export async function stampedChartCopy(root: string, version: string, label: string, base: string = os.tmpdir()): Promise<string> {
  const parent = await fs.mkdtemp(path.join(base, 'crewforge-stamp-'));
  const copy = path.join(parent, path.basename(root));
  try {
    await fs.cp(root, copy, { recursive: true, filter: (src) => !SKIPPED.has(path.basename(src)) || src === root });
    const left: string[] = [];
    for (const file of await yamlFiles(copy)) {
      const text = await fs.readFile(file, 'utf8');
      const stamped = path.basename(file) === 'Chart.yaml' && path.dirname(file) === copy ? stampChartYaml(stampImageTags(text, version), version) : stampImageTags(text, version);
      left.push(...imagesLeft(stamped));
      if (stamped !== text) await fs.writeFile(file, stamped);
    }
    if (left.length > 0) throw leftError(label, left);
    return copy;
  } catch (err) {
    await fs.rm(parent, { recursive: true, force: true });
    throw err;
  }
}

async function yamlIn(dir: string, e: { name: string; isDirectory(): boolean }): Promise<string[]> {
  if (e.isDirectory()) return SKIPPED.has(e.name) ? [] : yamlFiles(path.join(dir, e.name));
  return /\.(ya?ml|tpl)$/.test(e.name) ? [path.join(dir, e.name)] : [];
}

async function yamlFiles(dir: string): Promise<string[]> {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  const nested = await Promise.all(entries.map((e) => yamlIn(dir, e)));
  return nested.flat();
}
