import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = path.join(__dirname, '..', 'src');
const walk = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : e.name.endsWith('.ts') ? [path.join(dir, e.name)] : []));

/**
 * Lines of source that hold a URL and are not a user-facing string: a comment, a constant that is opened through a
 * titled link, a schema or an address the extension talks to. Anything else with "http" is a string a person may read.
 */
const ALLOWED: { file: string; line: RegExp }[] = [
  { file: 'k8s/paths.ts', line: /NAMES_URL = / },
  { file: 'lint/lint.ts', line: /HELM_INSTALL = / },
  { file: 'views/errorReport.ts', line: /ISSUE_URL = / },
  { file: 'identity/docs.ts', line: /IDENTITY_DOCS = / },
  { file: 'create/scaffold.ts', line: /KMOOT_RELEASES = / },
  { file: 'schema/kubemootSchema.ts', line: /json-schema\.org/ },
  { file: 'identity/loopback.ts', line: /127\.0\.0\.1|LOOPBACK_HOST/ },
  { file: 'discussion/gateway.ts', line: /127\.0\.0\.1/ },
  { file: 'moot/manifest.ts', line: /issuerURL: https:\/\/idp\.example\.org/ },
  { file: 'source/defineKinds.ts', line: /protocol === 'http:'/ },
  { file: 'moot/manifest.ts', line: /protocol !== 'https:'/ },
];

const isComment = (line: string): boolean => /^\s*(\/\/|\*|\/\*)/.test(line);

describe('no raw URL in anything a person reads', () => {
  it('has no http address in a prompt, placeholder, message, tooltip or page text: links are titled and open the browser', () => {
    const offenders = walk(SRC).flatMap((file) => {
      const rel = path.relative(SRC, file).replaceAll('\\', '/');
      return fs
        .readFileSync(file, 'utf8')
        .split('\n')
        .flatMap((line, i) => {
          if (!/https?:\/\//.test(line) || isComment(line)) return [];
          if (ALLOWED.some((a) => a.file === rel && a.line.test(line))) return [];
          return [`${rel}:${i + 1}: ${line.trim().slice(0, 110)}`];
        });
    });
    expect(offenders).toEqual([]);
  });

  it('keeps no "Press Enter" hint in any string', () => {
    const offenders = walk(SRC).flatMap((file) => fs.readFileSync(file, 'utf8').split('\n').flatMap((line, i) => (/press ['"]?enter['"]? to/i.test(line) ? [`${path.relative(SRC, file)}:${i + 1}`] : [])));
    expect(offenders).toEqual([]);
  });
});
