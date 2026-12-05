import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = path.join(__dirname, '..');

/** The names the one Add Crew... command replaced. "Create Crew Here..." is another command, in a Moot's menu. */
const STALE = /Add Existing Crew|Create Crew(?! Here)\b/;

const walk = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));

describe('the names of the commands that make a crew', () => {
  it('say Add Crew... in the source, the manifest and the README, never the two names it replaced', () => {
    const files = [...walk(path.join(ROOT, 'src')).filter((f) => f.endsWith('.ts')), path.join(ROOT, 'package.json'), path.join(ROOT, 'README.md')];
    const offenders = files.flatMap((f) => fs.readFileSync(f, 'utf8').split('\n').flatMap((line, i) => (STALE.test(line) ? [`${path.relative(ROOT, f)}:${i + 1}: ${line.trim().slice(0, 100)}`] : [])));
    expect(offenders).toEqual([]);
  });

  it('knows the old names when it sees them', () => {
    expect(STALE.test('Add Existing Crew...')).toBe(true);
    expect(STALE.test('use Create Crew to')).toBe(true);
    expect(STALE.test('Create Crew Here...')).toBe(false);
    expect(STALE.test('Add Crew...')).toBe(false);
  });
});
