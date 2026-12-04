import * as fs from 'node:fs';
import * as path from 'node:path';
import * as ts from 'typescript';
import { describe, expect, it } from 'vitest';

/**
 * The product says Moot, never namespace, in everything a person reads: labels, messages, tooltips, prompts, and
 * the package manifest. A namespace is how the operator makes a Moot; a person never needs the word.
 */
const ROOT = path.join(__dirname, '..');

/** Text that names a technical thing and so may keep the word: settings, the CRD field, kubectl and Helm syntax. */
const ALLOWED = [
  /crewforge\.\w*[Nn]amespaces?\b/g, // setting names
  /NAMESPACE\/NAME/g, // the format of a setting
  /namespacePattern/g, // the Moot CRD field
  /\bmetadata\.namespace\b/g, // a Kubernetes field
  /\.Release\.Namespace/g, // Helm template syntax
  /^Namespace pattern \(optional\)$/g, // the input that sets the namespacePattern field
  /^\s*namespace:\s*/gm, // a YAML key written into a template
];

/** A string that is one machine token (a path, a label key, a flag) is not text a person reads. */
const TOKEN = /^[\w./\-[\]'"@:${}*,()=<>|&?]+$/;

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
  const kept = ALLOWED.reduce((t, re) => t.replace(re, ''), text.trim());
  return /namespace/i.test(kept) && !TOKEN.test(kept.trim());
}

describe('Moot wording', () => {
  it('finds the word in what a person reads, and lets the technical names keep it', () => {
    expect(saysNamespace('Deploy to Namespace...')).toBe(true);
    expect(saysNamespace('The Moot in namespace team-a')).toBe(true);
    expect(saysNamespace('Namespace')).toBe(false);
    expect(saysNamespace('/api/v1/namespaces/x/pods')).toBe(false);
    expect(saysNamespace('Set crewforge.operatorNamespace if it is not here')).toBe(false);
    expect(saysNamespace('Names the Moot with spec.namespacePattern')).toBe(false);
    expect(saysNamespace('Namespace pattern (optional)')).toBe(false);
  });

  it('keeps "namespace" out of every user-facing string in the source', () => {
    const offenders = walk(path.join(ROOT, 'src'))
      .filter((f) => f.endsWith('.ts'))
      .flatMap((f) => literalsOf(f).filter((l) => saysNamespace(l.text)).map((l) => `${path.relative(ROOT, f)}:${l.line}: ${l.text.slice(0, 90)}`));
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
});
