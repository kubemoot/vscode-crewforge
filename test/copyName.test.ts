import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { COPY_NAMES, copyNameId, nameOf, OBJECT_KINDS } from '../src/copyName';

const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8')) as {
  contributes: { commands: { command: string; title: string }[]; menus: { 'view/item/context': { command: string; when: string; group?: string }[]; commandPalette: { command: string; when: string }[] } };
};

/** The Copy Name commands whose menu entry matches a row of a view with this context value. */
function offered(view: 'crews' | 'sources', contextValue: string): string[] {
  return manifest.contributes.menus['view/item/context']
    .filter((m) => m.command.startsWith('crewforge.copyName.') && m.when.startsWith(`view == crewforge.${view} && viewItem =~ /`))
    .filter((m) => new RegExp(m.when.slice(m.when.indexOf('/') + 1, m.when.lastIndexOf('/'))).test(contextValue))
    .map((m) => manifest.contributes.commands.find((c) => c.command === m.command)?.title ?? m.command);
}

describe('Copy Name', () => {
  it('has one command per entry of the table in the manifest, titled for what it copies, and hidden from the palette', () => {
    for (const c of COPY_NAMES) {
      expect(manifest.contributes.commands.find((x) => x.command === copyNameId(c))?.title, c.key).toBe(c.title);
      expect(manifest.contributes.menus.commandPalette.find((x) => x.command === copyNameId(c))?.when, c.key).toBe('false');
    }
    expect(manifest.contributes.commands.filter((c) => c.command.startsWith('crewforge.copyName.'))).toHaveLength(COPY_NAMES.length);
    for (const c of COPY_NAMES) expect(c.title).toMatch(/^Copy .+ Name$/);
  });

  it('has menu entries that are exactly the ones its table asks for, none more and none fewer', () => {
    const menus = manifest.contributes.menus['view/item/context'].filter((m) => m.command.startsWith('crewforge.copyName.'));
    const expected = COPY_NAMES.flatMap((c) => [
      ...(c.crews ? [{ command: copyNameId(c), when: `view == crewforge.crews && viewItem =~ /${c.crews}/` }] : []),
      ...(c.sources ? [{ command: copyNameId(c), when: `view == crewforge.sources && viewItem =~ /${c.sources}/` }] : []),
    ]);
    expect(menus.map((m) => ({ command: m.command, when: m.when }))).toEqual(expected);
  });

  it('offers exactly one, kind-specific, on each row of the Moots view', () => {
    expect(offered('crews', 'moot')).toEqual(['Copy Moot Name']);
    expect(offered('crews', 'moot-none-empty')).toEqual(['Copy Moot Name']);
    expect(offered('crews', 'crew-flux-running')).toEqual(['Copy Crew Name']);
    expect(offered('crews', 'tool')).toEqual(['Copy Tool Name']);
    expect(offered('crews', 'liveScenario')).toEqual(['Copy Scenario Name']);
    expect(offered('crews', 'liveObject-run-pause-stop')).toEqual(['Copy Run Name']);
    for (const [kind, words] of Object.entries(OBJECT_KINDS)) {
      expect(offered('crews', `liveObject:${kind}`)).toEqual([`Copy ${words} Name`]);
      expect(offered('crews', `liveObject-shared:${kind}`)).toEqual([`Copy ${words} Name`]);
      expect(offered('crews', `liveObject-missing:${kind}`)).toEqual([`Copy ${words} Name`]);
    }
    expect(offered('crews', 'liveObject:HelmRelease')).toEqual(['Copy Object Name']);
    expect(offered('crews', 'liveObject-missing:Widget')).toEqual(['Copy Object Name']);
  });

  it('offers Open, with Copy Name, on a missing object as on a live one', () => {
    const open = manifest.contributes.menus['view/item/context'].filter((m) => m.command === 'crewforge.openObjectPage' && m.when.startsWith('view == crewforge.crews'));
    const matches = (value: string) => open.some((m) => new RegExp(m.when.slice(m.when.indexOf('/') + 1, m.when.lastIndexOf('/'))).test(value));
    for (const value of ['liveObject:Agent', 'liveObject-shared:Model', 'liveObject-missing:MCPServer', 'liveObject-missing:PromptModule']) expect(matches(value), value).toBe(true);
  });

  it('offers exactly one on each row of Crew Sources', () => {
    expect(offered('sources', 'source-helm-deployed')).toEqual(['Copy Crew Source Name']);
    expect(offered('sources', 'declared-object:Agent')).toEqual(['Copy Agent Name']);
    expect(offered('sources', 'declared-object:Widget')).toEqual(['Copy Object Name']);
    expect(offered('sources', 'resource-changed')).toEqual(['Copy Object Name']);
    expect(offered('sources', 'declared-scenario')).toEqual(['Copy Scenario Name']);
    expect(offered('sources', 'run')).toEqual(['Copy Run Name']);
    expect(offered('sources', 'deployment-helm')).toEqual([]);
  });

  it('names the row by what it shows', () => {
    expect(nameOf({ kind: 'member', view: { label: 'a' } } as never)).toBe('a');
    expect(nameOf({ kind: 'declared', item: { label: 'x', object: { kind: 'Agent', name: 'agent-x' } } } as never)).toBe('agent-x');
    expect(nameOf({ kind: 'declared', item: { label: 'plain' } } as never)).toBe('plain');
    expect(nameOf({ kind: 'resource', drift: { name: 'r' } } as never)).toBe('r');
    expect(nameOf({ kind: 'run', run: { name: 'run-1' } } as never)).toBe('run-1');
    expect(nameOf({ kind: 'crew', crew: { name: 'lab-ops' } } as never)).toBe('lab-ops');
    expect(nameOf({ kind: 'namespace', group: { namespace: 'team-a', moot: { name: 'pilot' } } } as never)).toBe('pilot');
    expect(nameOf({ kind: 'namespace', group: { namespace: 'team-a' } } as never)).toBe('team-a');
    expect(nameOf({ kind: 'source', entry: { crewName: 'demo', source: { label: 'f' } } } as never)).toBe('demo');
    expect(nameOf({ kind: 'source', entry: { source: { label: 'f' } } } as never)).toBe('f');
    expect(nameOf({ kind: 'message' } as never)).toBeUndefined();
    expect(nameOf(undefined)).toBeUndefined();
  });
});

describe('Copy Name of an object under a crew', () => {
  it('copies the Kubernetes name, not the short name the row shows', () => {
    const member = { kind: 'member', crew: {}, view: { label: 'coordinator', ref: { kind: 'Agent', name: 'hello-coordinator', namespace: 'n' } } } as never;
    expect(nameOf(member)).toBe('hello-coordinator');
    const missing = { kind: 'member', crew: {}, view: { label: 'gone', missing: { kind: 'Agent', name: 'hello-gone', namespace: 'n' } } } as never;
    expect(nameOf(missing)).toBe('hello-gone');
    expect(nameOf({ kind: 'member', crew: {}, view: { label: 'plain' } } as never)).toBe('plain');
  });
});
