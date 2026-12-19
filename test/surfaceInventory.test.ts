import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

const script = resolve(__dirname, '../scripts/surface-inventory.sh');
const committed = resolve(__dirname, '../scripts/surface-inventory.txt');
const scratch = mkdtempSync(join(tmpdir(), 'surface-'));

afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function run(manifest: object) {
  const file = join(scratch, 'package.json');
  writeFileSync(file, JSON.stringify(manifest));
  return spawnSync('bash', [script, file], { encoding: 'utf8' });
}

function inventoryOf(contributes: object): string[] {
  return run({ contributes }).stdout.split('\n').filter(Boolean);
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
      viewsWelcome: [{ view: 'x.view', contents: 'one' }, { view: 'x.view', contents: 'two' }],
      submenus: [{ id: 'x.sub' }],
      keybindings: [{ command: 'x.a', key: 'ctrl+k' }, { command: 'x.b', key: 'ctrl+j', when: 'editorFocus' }],
      icons: { 'x-icon': {} },
    });
    const welcome = lines.filter((line) => line.startsWith('views-welcome\t'));
    expect(welcome).toHaveLength(2);
    expect(new Set(welcome).size).toBe(2);
    expect(lines.filter((line) => !line.startsWith('views-welcome\t'))).toEqual([
      'auth-provider\tx-oidc',
      'command\tx.a',
      'command\tx.b',
      'contributes\ticons',
      'grammar\tinject.adl',
      'grammar\tsource.adl',
      'keybinding\tx.a\tctrl+k\t',
      'keybinding\tx.b\tctrl+j\teditorFocus',
      'language\tadl',
      'menu\tview/title\tx.a',
      'menu\tview/title\tx.sub',
      'setting\tx.other',
      'setting\tx.setting',
      'submenu\tx.sub',
      'view\tbox\tx.view',
      'views-container\tactivitybar\tbox',
    ]);
  });

  it('reads a configuration written as a list of sections', () => {
    expect(inventoryOf({ configuration: [{ properties: { 'x.one': {} } }, { properties: { 'x.two': {} } }] })).toEqual(['setting\tx.one', 'setting\tx.two']);
  });

  it('shows the removal of one of several welcome entries of a view', () => {
    const both = inventoryOf({ viewsWelcome: [{ view: 'x.view', contents: 'one' }, { view: 'x.view', contents: 'two' }] });
    const one = inventoryOf({ viewsWelcome: [{ view: 'x.view', contents: 'one' }] });
    expect(one).toHaveLength(1);
    expect(both).toContain(one[0]);
    expect(both).toHaveLength(2);
  });

  it('fails clearly on a menu entry with neither command nor submenu', () => {
    const result = run({ contributes: { menus: { 'view/title': [{ when: 'x' }] } } });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('names neither a command nor a submenu');
    expect(result.stdout).not.toContain('null');
  });

  it('fails clearly on a missing package.json', () => {
    const result = spawnSync('bash', [script, join(scratch, 'absent.json')], { encoding: 'utf8' });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('does not exist');
  });

  it('fails clearly on an invalid package.json', () => {
    const file = join(scratch, 'broken.json');
    writeFileSync(file, '{ not json');
    const result = spawnSync('bash', [script, file], { encoding: 'utf8' });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('not a JSON object');
  });

  it('is empty for a manifest that contributes nothing', () => {
    expect(inventoryOf({})).toEqual([]);
  });

  it('matches the committed inventory of the real manifest', () => {
    const now = execFileSync('bash', [script], { encoding: 'utf8' });
    expect(now).toBe(readFileSync(committed, 'utf8'));
  });
});
