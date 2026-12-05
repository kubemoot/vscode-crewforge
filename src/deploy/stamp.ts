import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import type { Manifest } from '../source/manifests';
import type { Exec } from '../source/render';

/** The version git holds in place of the real one; a build stamps it from the tags. */
export const PLACEHOLDER = '0.0.0';

/** An image reference whose tag is the placeholder: the name after a delimiter, `:0.0.0`, then a delimiter or the end of the line. */
const IMAGE_PLACEHOLDER = /(^|["' /])([a-z0-9][a-z0-9._-]*):0\.0\.0(?=["' ]|$)/gm;

/** Any reference at the placeholder, however its name is spelled: what must not be left once the stamp has run. */
const ANY_PLACEHOLDER = /([^\s"':]{1,200}):0\.0\.0(?=["' ]|$)/gm;

const FINAL_TAG = /^v(\d+)\.(\d+)\.(\d+)$/;

/** The newest final tag (vX.Y.Z, no suffix) of the git repository a source lives in, as X.Y.Z; undefined when it has none or is no repository. */
export async function newestFinalTag(exec: Exec, root: string): Promise<string | undefined> {
  const listed = await exec('git', ['tag', '--list', 'v*'], { cwd: root }).catch(() => undefined);
  if (!listed || listed.code !== 0) return undefined;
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

/** The version a source deploy stamps, as the release build would: the newest final tag of the source's repository. Refuses when there is none. */
export async function stampVersion(exec: Exec, root: string, label: string): Promise<string> {
  const version = await newestFinalTag(exec, root);
  if (version) return version;
  throw new Error(
    `${label} cannot be deployed from source: its git repository has no release tag (vX.Y.Z), so there is no version to stamp on its images, which git holds as ${PLACEHOLDER}. Tag a release in the repository (for example git tag v0.1.0) and deploy again.`,
  );
}

/** Text with every image tag of the placeholder replaced by the version. */
export function stampImageTags(text: string, version: string): string {
  return text.replaceAll(IMAGE_PLACEHOLDER, `$1$2:${version}`);
}

/** The images in a text that still carry the placeholder, by name. */
export function imagesLeft(text: string): string[] {
  return [...text.matchAll(ANY_PLACEHOLDER)].map((m) => `${m[1].split('/').pop()}:${PLACEHOLDER}`);
}

/** Chart.yaml with the top-level version and appVersion set to the version, adding appVersion after version when there is none. */
export function stampChartYaml(text: string, version: string): string {
  const withVersion = text.replace(/^version:.*$/m, `version: ${version}`);
  if (/^appVersion:/m.test(withVersion)) return withVersion.replace(/^appVersion:.*$/m, `appVersion: "${version}"`);
  return withVersion.replace(/^version:.*$/m, `version: ${version}\nappVersion: "${version}"`);
}

/** A rendered manifest with every image tag of the placeholder stamped; a bundle's images are stamped here, as a chart's are in its copy. */
export function stampManifests(manifests: Manifest[], version: string): Manifest[] {
  return manifests.map((m) => walk(m, (s) => stampImageTags(s, version)) as Manifest);
}

/** The images the manifests still carry at the placeholder; none once they are stamped. */
export function manifestImagesLeft(manifests: Manifest[]): string[] {
  const found: string[] = [];
  for (const m of manifests) walk(m, (s) => (found.push(...imagesLeft(s)), s));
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
  if (e.isDirectory()) return yamlFiles(path.join(dir, e.name));
  return /\.(ya?ml|tpl)$/.test(e.name) ? [path.join(dir, e.name)] : [];
}

async function yamlFiles(dir: string): Promise<string[]> {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  const nested = await Promise.all(entries.map((e) => yamlIn(dir, e)));
  return nested.flat();
}
