import * as fs from 'node:fs';
import * as path from 'node:path';
import * as ts from 'typescript';
import { beforeAll, describe, expect, it } from 'vitest';

/**
 * The product says Moot, never namespace, in everything a person reads: labels, messages, tooltips, prompts, and
 * the package manifest. A namespace is how the operator makes a Moot; a person never needs the word.
 */
const ROOT = path.join(__dirname, '..');

/** Files whose literal names the Kubernetes kind Namespace, which the source of a bundle may hold and CrewForge renames. */
const KIND_NAMED = new Set(['src/source/render.ts']);

/** Names that keep the word: settings, the CRD field, Kubernetes fields, paths and Helm syntax. Each is a key or a path, never a label. */
const ALLOWED = [
  /crewforge\.\w*[Nn]amespaces?\b/g, // setting names
  /NAMESPACE\/NAME/g, // the format of a setting
  /namespacePattern/g, // the Moot CRD field
  /\bmetadata\.namespace\b/g, // a Kubernetes field
  /\bstatus\.namespace\b/g, // a Moot status field
  /kubernetes\.io\/metadata\.name/g,
  /\.Release\.Namespace/g, // Helm template syntax
  /\/namespaces\//g, // an API path
  /^\s*namespace:\s*/gm, // a YAML key written into a template
  /\bNamespaceAvailable\b/g, // a Moot condition type
];

/** A lowercase machine token (an identifier or a path), not text a person reads: no spaces, starts lowercase. */
const KEY_LIKE = /^-{0,2}[a-z][\w./\-[\]'"@:${}*,()=<>|&?]*$/;

function walk(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
}

/** The text of every string and template in a source file, a template with each ${} as X, and its line. */
function literalsOf(file: string): { line: number; text: string }[] {
  const source = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
  const found: { line: number; text: string }[] = [];
  const add = (node: ts.Node, text: string): void => {
    found.push({ line: source.getLineAndCharacterOfPosition(node.getStart()).line + 1, text });
  };
  const visit = (node: ts.Node): void => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) add(node, node.text);
    if (ts.isTemplateExpression(node)) add(node, node.head.text + node.templateSpans.map((span) => 'X' + span.literal.text).join(''));
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

/** Whether a text uses the word in a way a person would read. */
export function saysNamespace(text: string): boolean {
  const trimmed = text.trim();
  if (KEY_LIKE.test(trimmed)) return false;
  const kept = ALLOWED.reduce((t, re) => t.replace(re, ''), trimmed);
  return /namespace/i.test(kept);
}

describe('Moot wording', () => {
  it('finds the word in what a person reads, and lets the technical names keep it', () => {
    expect(saysNamespace('Deploy to Namespace...')).toBe(true);
    expect(saysNamespace('The Moot in namespace team-a')).toBe(true);
    expect(saysNamespace('Namespace')).toBe(true);
    expect(saysNamespace('namespace')).toBe(false);
    expect(saysNamespace('Namespaces')).toBe(true);
    expect(saysNamespace('/api/v1/namespaces/x/pods')).toBe(false);
    expect(saysNamespace('kubernetes.io/metadata.name')).toBe(false);
    expect(saysNamespace('Set crewforge.operatorNamespace if it is not here')).toBe(false);
    expect(saysNamespace('Names the Moot with spec.namespacePattern')).toBe(false);
    expect(saysNamespace('Namespace pattern (optional)')).toBe(true);
  });

  // The sources are parsed once, before the tests, so no test pays for it inside its own time limit.
  let literals: { file: string; line: number; text: string }[] = [];
  beforeAll(() => {
    literals = walk(path.join(ROOT, 'src'))
      .filter((f) => f.endsWith('.ts'))
      .flatMap((f) => literalsOf(f).map((l) => ({ file: path.relative(ROOT, f), ...l })));
  }, 60_000);

  it('keeps "namespace" out of every user-facing string in the source', () => {
    const offenders = literals
      .filter((l) => saysNamespace(l.text) && !(KIND_NAMED.has(l.file) && l.text === 'Namespace') && !(l.file === 'src/dashboard/runtime.ts' && l.text === 'NAMESPACE'))
      .map((l) => `${l.file}:${l.line}: ${l.text.slice(0, 90)}`);
    expect(offenders).toEqual([]);
  });

  it('keeps it out of the manifest: command titles, view names, the welcome text, and the descriptions of every setting but the namespace settings', () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')) as {
      contributes: {
        commands: { title: string }[];
        views: Record<string, { name: string }[]>;
        viewsWelcome: { contents: string }[];
        configuration: { properties: Record<string, { description?: string; markdownDescription?: string }> };
      };
    };
    const own = new Set(['crewforge.namespaces', 'crewforge.operatorNamespace', 'crewforge.tokenServiceAccount']);
    const texts = [
      ...manifest.contributes.commands.map((c) => c.title),
      ...Object.values(manifest.contributes.views).flatMap((v) => v.map((x) => x.name)),
      ...manifest.contributes.viewsWelcome.map((w) => w.contents),
      ...Object.entries(manifest.contributes.configuration.properties).filter(([key]) => !own.has(key)).flatMap(([, p]) => [p.description ?? '', p.markdownDescription ?? '']),
    ];
    expect(texts.filter(saysNamespace)).toEqual([]);
  });

  it('keeps it out of the page script and styles', () => {
    for (const file of walk(path.join(ROOT, 'media')).filter((f) => /\.(js|css|html)$/.test(f))) {
      const text = fs.readFileSync(file, 'utf8').replaceAll(/\/\/.*$/gm, '');
      expect(/namespace/i.test(text), file).toBe(false);
    }
  });

  it('keeps it out of the README and docs prose: code spans, fenced blocks and paths excepted', () => {
    // CONTRIBUTING.md is left out: its namespace is the Open VSX publisher namespace, which has nothing to do with Moots.
    const files = ['README.md', ...walk(path.join(ROOT, 'docs')).filter((f) => f.endsWith('.md')).map((f) => path.relative(ROOT, f))];
    const offenders = files.flatMap((file) => {
      const prose = fs.readFileSync(path.join(ROOT, file), 'utf8').replaceAll(/```[\s\S]*?```/g, '').replaceAll(/`[^`\n]*`/g, '');
      return prose.split('\n').map((line, i) => ({ line, at: i + 1 })).filter(({ line }) => saysNamespace(line)).map(({ line, at }) => `${file}:${at}: ${line.trim().slice(0, 80)}`);
    });
    expect(offenders).toEqual([]);
  });
});
