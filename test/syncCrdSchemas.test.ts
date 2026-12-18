import { execFileSync, spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const script = path.resolve(__dirname, '../scripts/sync-crd-schemas.mjs');
const crds = path.resolve(__dirname, 'fixtures/crd-sync');
const WIDGETS = 'kubemoot.ai_widgets.yaml';
let work: string;
const run = (...args: string[]) => runIn({ CI: '', GITHUB_REF_TYPE: '' }, ...args);
const runIn = (env: Record<string, string>, ...args: string[]) => spawnSync('node', [script, '--out', path.join(work, 'schemas.json'), '--pin', path.join(work, 'schemas.pin'), ...args], { encoding: 'utf8', env: { ...process.env, ...env } });

beforeEach(() => {
  work = fs.mkdtempSync(path.join(os.tmpdir(), 'crewforge-sync-'));
});
afterEach(() => fs.rmSync(work, { recursive: true, force: true }));

describe('scripts/sync-crd-schemas.mjs', () => {
  it('writes the schemas without descriptions, keys sorted, and records the source in the pin file', () => {
    expect(run('--dir', crds, '--ref', 'fixture').status).toBe(0);
    const text = fs.readFileSync(path.join(work, 'schemas.json'), 'utf8');
    const written = JSON.parse(text) as { kinds: Record<string, unknown> };
    expect(written.kinds).toEqual({ Widget: { type: 'object', properties: { spec: { type: 'object', properties: { crewRef: { type: 'object' }, size: { type: 'integer' } } } } } });
    expect(text.endsWith('}\n')).toBe(true);
    expect(text).not.toContain('dropped');
    expect(fs.readFileSync(path.join(work, 'schemas.pin'), 'utf8')).toContain('ref: dir:fixture');
  });

  it('passes --check against the directory it was written from, and fails when a field changed', () => {
    run('--dir', crds, '--ref', 'fixture');
    expect(run('--check', '--dir', crds).status).toBe(0);
    const changed = path.join(work, 'changed');
    fs.mkdirSync(changed);
    fs.writeFileSync(path.join(changed, WIDGETS), fs.readFileSync(path.join(crds, WIDGETS), 'utf8').replace('crewRef', 'agentRef'));
    const result = run('--check', '--dir', changed);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('differs from the CRDs of');
  });

  it('reads a git ref of a repository, and --check follows the pinned ref', () => {
    const repo = path.join(work, 'repo');
    fs.mkdirSync(path.join(repo, 'operator/config/crd/bases'), { recursive: true });
    fs.copyFileSync(path.join(crds, WIDGETS), path.join(repo, 'operator/config/crd/bases', WIDGETS));
    const git = (...a: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8' });
    git('init', '-q', '-b', 'main');
    git('add', '.');
    git('commit', '-q', '-m', 'crds');
    git('tag', 'v1');
    expect(run('--git', 'v1', '--repo', repo).status).toBe(0);
    expect(fs.readFileSync(path.join(work, 'schemas.pin'), 'utf8')).toContain('ref: v1');
    expect(run('--check').status).toBe(0);
    fs.appendFileSync(path.join(work, 'schemas.json'), ' ');
    expect(run('--check').status).toBe(1);
  });

  it('says what is wrong: no source given, an unknown argument, a directory without CRDs, a pin without a ref', () => {
    expect(run().stderr).toContain('give --dir, --git or --check');
    expect(run('--nope').stderr).toContain('unknown argument --nope');
    expect(run('--dir', work).stderr).toContain('no kubemoot.ai_*.yaml CRD');
    expect(run('--check').stderr).toContain('pins no ref');
    fs.writeFileSync(path.join(work, 'schemas.pin'), 'repo: x\nref: dir:local\n');
    const local = run('--check');
    expect(local.status).toBe(0);
    expect(local.stderr).toContain('warning:');
    expect(local.stderr).toContain('compares nothing');
  });

  it('fails --check on a pin that names a local directory when CI is set or a tag is built, and says why', () => {
    fs.writeFileSync(path.join(work, 'schemas.pin'), 'repo: x\nref: dir:local\n');
    for (const env of [{ CI: 'true', GITHUB_REF_TYPE: '' }, { CI: '', GITHUB_REF_TYPE: 'tag' }]) {
      const result = runIn(env, '--check');
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('error:');
      expect(result.stderr).toContain('Re-pin with --git <ref>');
    }
  });
});
