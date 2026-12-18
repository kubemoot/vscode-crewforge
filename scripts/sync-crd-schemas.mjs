#!/usr/bin/env node
// Keeps CrewForge's pinned Kubemoot CRD schemas (test/fixtures/kubemoot-crd-schemas.json) equal to the CRDs of one
// kubemoot/kubemoot revision, so a CRD change is never copied by hand.
//
//   scripts/sync-crd-schemas.mjs --dir <crd directory> [--ref <label>]   write from a directory of CRD yaml files
//   scripts/sync-crd-schemas.mjs --git <ref> [--repo <path or url>]      write from operator/config/crd/bases at a git ref
//   scripts/sync-crd-schemas.mjs --check                                  exit 1 when the committed schemas differ from the pinned ref's
//
// The source is recorded in test/fixtures/kubemoot-crd-schemas.pin. --check reads the pinned git ref (from
// the pinned repo) and compares; a pin whose ref is a label, not a git ref, can only be checked with --dir.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { load } from 'js-yaml';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const CRD_PATH = 'operator/config/crd/bases';
const DEFAULT_REPO = 'https://github.com/kubemoot/kubemoot.git';
const SOURCE = 'kubemoot operator config/crd/bases, v1alpha1 openAPIV3Schema, descriptions left out';

const isPlain = (o) => o !== null && typeof o === 'object';
const strip = (o) => {
  if (Array.isArray(o)) return o.map(strip);
  if (!isPlain(o)) return o;
  return Object.fromEntries(Object.entries(o).filter(([k, v]) => !(k === 'description' && typeof v === 'string')).map(([k, v]) => [k, strip(v)]));
};
const sortKeys = (o) => {
  if (Array.isArray(o)) return o.map(sortKeys);
  if (!isPlain(o)) return o;
  return Object.fromEntries(Object.keys(o).sort().map((k) => [k, sortKeys(o[k])]));
};

/** The pinned file's text for the CRD yaml files of one directory. */
export function schemasOf(dir) {
  const kinds = {};
  for (const f of fs.readdirSync(dir).filter((n) => /^kubemoot\.ai_.*\.yaml$/.test(n)).sort()) {
    const crd = load(fs.readFileSync(path.join(dir, f), 'utf8'));
    const version = crd.spec.versions.find((v) => v.name === 'v1alpha1');
    if (version) kinds[crd.spec.names.kind] = strip(version.schema.openAPIV3Schema);
  }
  if (Object.keys(kinds).length === 0) throw new Error(`no kubemoot.ai_*.yaml CRD with a v1alpha1 version in ${dir}`);
  return JSON.stringify({ source: SOURCE, kinds: sortKeys(kinds) }, null, 1) + '\n';
}

/** The CRD directory of a git ref, checked out into a scratch directory. */
function dirOfGit(ref, repo, scratch) {
  const clone = path.join(scratch, 'kubemoot');
  execFileSync('git', ['clone', '--quiet', '--no-checkout', '--filter=blob:none', repo, clone], { stdio: 'inherit' });
  execFileSync('git', ['-C', clone, 'checkout', '--quiet', ref, '--', CRD_PATH], { stdio: 'inherit' });
  return path.join(clone, CRD_PATH);
}

const parse = (argv) => {
  const o = { check: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--check') o.check = true;
    else if (['--dir', '--git', '--repo', '--ref', '--out', '--pin'].includes(a)) o[a.slice(2)] = argv[++i];
    else throw new Error(`unknown argument ${a}`);
  }
  return o;
};

const readPin = (file) => Object.fromEntries(fs.readFileSync(file, 'utf8').split('\n').filter((l) => /^\w+: /.test(l)).map((l) => [l.slice(0, l.indexOf(':')), l.slice(l.indexOf(':') + 2).trim()]));

/** CI and a release build must not pass on a pin that names no git ref: that check would compare nothing. */
const strictBuild = (env) => Boolean(env.CI) || env.GITHUB_REF_TYPE === 'tag';

const paths = (o) => ({
  out: o.out ?? path.join(root, 'test/fixtures/kubemoot-crd-schemas.json'),
  pinFile: o.pin ?? path.join(root, 'test/fixtures/kubemoot-crd-schemas.pin'),
});

/** Where to read the CRDs from, and the pin it implies: a directory, a git ref, or (for --check) the pinned ref. */
function sourceOf(o, pinFile, scratch) {
  if (o.git) return { pin: { repo: o.repo ?? DEFAULT_REPO, ref: o.git }, dir: dirOfGit(o.git, o.repo ?? DEFAULT_REPO, scratch) };
  if (o.dir) return { pin: { repo: o.repo ?? DEFAULT_REPO, ref: `dir:${o.ref ?? path.basename(path.resolve(o.dir))}` }, dir: o.dir };
  if (!o.check) throw new Error('give --dir, --git or --check');
  const pin = fs.existsSync(pinFile) ? readPin(pinFile) : {};
  if (!pin.ref) throw new Error(`${pinFile} pins no ref: run scripts/sync-crd-schemas.mjs --git <ref>`);
  if (pin.ref.startsWith('dir:')) return { pin, dir: undefined };
  return { pin: { repo: pin.repo ?? DEFAULT_REPO, ref: pin.ref }, dir: dirOfGit(pin.ref, pin.repo ?? DEFAULT_REPO, scratch) };
}

/** --check against a pin that names a local directory: a warning on a developer machine, a failure in CI or on a release build. */
function checkUnpinned(pin) {
  const why = `the CRD schemas were written from a local directory (${pin.ref}), so --check compares nothing. Re-pin with --git <ref> after the Kubemoot release.`;
  if (strictBuild(process.env)) {
    console.error(`error: ${why}`);
    process.exitCode = 1;
  } else console.warn(`warning: ${why}`);
}

function compare(out, text, label) {
  if (fs.readFileSync(out, 'utf8') === text) return console.log(`CRD schemas match ${label}`);
  console.error(`${path.relative(root, out)} differs from the CRDs of ${label}: run scripts/sync-crd-schemas.mjs --git <ref>`);
  process.exitCode = 1;
  return undefined;
}

function write(out, pinFile, pin, text) {
  fs.writeFileSync(out, text);
  fs.writeFileSync(pinFile, `# The Kubemoot revision the pinned CRD schemas come from; written by scripts/sync-crd-schemas.mjs.\nrepo: ${pin.repo}\nref: ${pin.ref}\npath: ${CRD_PATH}\n`);
  console.log(`wrote ${path.relative(root, out)} from ${pin.ref}`);
}

function main() {
  const o = parse(process.argv.slice(2));
  const { out, pinFile } = paths(o);
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'crewforge-crd-'));
  try {
    const source = sourceOf(o, pinFile, scratch);
    if (!source.dir) return checkUnpinned(source.pin);
    const text = schemasOf(source.dir);
    return o.check ? compare(out, text, source.pin.ref.startsWith('dir:') ? source.dir : source.pin.ref) : write(out, pinFile, source.pin, text);
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (e) {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 2;
  }
}
