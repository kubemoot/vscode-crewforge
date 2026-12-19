import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

const script = resolve(__dirname, '../scripts/surface-inventory.sh');
const committed = resolve(__dirname, '../scripts/surface-inventory.txt');
const scratch = mkdtempSync(join(tmpdir(), 'surface-'));

afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function inventoryOf(contributes: object): string[] {
  const file = join(scratch, 'package.json');
  writeFileSync(file, JSON.stringify({ contributes }));
  return execFileSync('bash', [script, file], { encoding: 'utf8' }).split('\n').filter(Boolean);
}

describe('the surface inventory of package.json', () => {
  it('lists every kind of contribution, tab separated and sorted', () => {
    const lines = inventoryOf({
      commands: [{ command: 'x.b' }, { command: 'x.a' }],
      views: { box: [{ id: 'x.view' }] },
      viewsContainers: { activitybar: [{ id: 'box' }] },
      configuration: { properties: { 'x.setting': {}, 'x.other': {} } },
      menus: { 'view/title': [{ command: 'x.a' }, { submenu: 'x.sub' }] },
      authentication: [{ id: 'x-oidc' }],
      languages: [{ id: 'adl' }],
      grammars: [{ scopeName: 'source.adl' }, { scopeName: 'inject.adl' }],
      viewsWelcome: [{ view: 'x.view' }, { view: 'x.view' }],
    });
    expect(lines).toEqual([
      'auth-provider\tx-oidc',
      'command\tx.a',
      'command\tx.b',
      'grammar\tinject.adl',
      'grammar\tsource.adl',
      'language\tadl',
      'menu\tview/title\tx.a',
      'menu\tview/title\tx.sub',
      'setting\tx.other',
      'setting\tx.setting',
      'view\tbox\tx.view',
      'views-container\tactivitybar\tbox',
      'views-welcome\tx.view',
    ]);
  });

  it('reads a configuration written as a list of sections', () => {
    expect(inventoryOf({ configuration: [{ properties: { 'x.one': {} } }, { properties: { 'x.two': {} } }] })).toEqual(['setting\tx.one', 'setting\tx.two']);
  });

  it('is empty for a manifest that contributes nothing', () => {
    expect(inventoryOf({})).toEqual([]);
  });

  it('matches the committed inventory of the real manifest', () => {
    const now = execFileSync('bash', [script], { encoding: 'utf8' });
    expect(now).toBe(readFileSync(committed, 'utf8'));
  });
});
