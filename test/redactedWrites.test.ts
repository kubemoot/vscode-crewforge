import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { ESLint } from 'eslint';
import { showErrorText, showWarningText, showError, useErrorOutput, writeLine, logOutput } from '../src/views/notify';
import { recorded, resetFake } from './vscodeFake';

const TOKEN = 'Bearer abc123def456ghi789';
const JWT = 'eyJhbGciOi.eyJzdWIiOiIx.c2lnbmF0dXJl';

describe('every error written passes through redaction', () => {
  let lines: string[];

  beforeEach(() => {
    resetFake();
    lines = [];
    useErrorOutput({ appendLine: (l) => void lines.push(l), show: () => undefined });
  });

  it('keeps a token out of an error notification and the output channel', async () => {
    await showError(new Error(`request failed: Authorization: ${TOKEN} ${JWT} https://u:pw@host/?token=s3cret`));
    const everything = [...recorded.errors, ...lines].join('\n');
    for (const secret of ['abc123def456ghi789', JWT, 'pw@', 's3cret']) expect(everything).not.toContain(secret);
  });

  it('keeps a token out of showErrorText and showWarningText', async () => {
    await showErrorText(`failed with ${TOKEN}`);
    await showWarningText(`warned with ${JWT}`);
    expect([...recorded.errors, ...recorded.warnings].join('\n')).not.toMatch(/abc123def456ghi789|eyJhbGciOi/);
  });

  it('keeps a token out of a channel written through writeLine and logOutput', () => {
    const channel: string[] = [];
    writeLine({ appendLine: (l) => void channel.push(l) }, `code_verifier=xyz ${TOKEN}`);
    logOutput(`token=${JWT}`);
    expect([...channel, ...lines].join('\n')).not.toMatch(/xyz|abc123def456ghi789|eyJhbGciOi/);
  });
});

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    return statSync(full).isDirectory() ? sourceFiles(full) : full.endsWith('.ts') ? [full] : [];
  });
}

describe('no source writes an error around redaction', () => {
  const root = path.resolve(__dirname, '..');

  it('has no direct showErrorMessage, showWarningMessage or appendLine call outside notify', () => {
    const direct = /\.(showErrorMessage|showWarningMessage|appendLine)\(/;
    const offenders = sourceFiles(path.join(root, 'src'))
      .filter((file) => !file.endsWith(path.join('views', 'notify.ts')))
      .filter((file) => direct.test(readFileSync(file, 'utf8')));
    expect(offenders).toEqual([]);
  });

  it('fires the lint rule on a direct call in src and not in notify', async () => {
    const eslint = new ESLint({ cwd: root });
    const code = "import * as vscode from 'vscode';\nexport function f(c: vscode.OutputChannel, e: Error) {\n  void vscode.window.showErrorMessage(e.message);\n  c.appendLine(e.message);\n  console.error(e);\n}\n";
    const [bad] = await eslint.lintText(code, { filePath: path.join(root, 'src', 'copyName.ts') });
    expect(bad.messages.filter((m) => m.ruleId === 'no-restricted-syntax')).toHaveLength(3);
    const [ok] = await eslint.lintText(code, { filePath: path.join(root, 'src', 'views', 'notify.ts') });
    expect(ok.messages.filter((m) => m.ruleId === 'no-restricted-syntax')).toHaveLength(0);
  }, 60000);
});
