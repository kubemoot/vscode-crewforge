import { beforeEach, describe, expect, it } from 'vitest';
import type { MootObject } from '../src/k8s/moot';
import { renameBlocked, renamedManifest, renameMoot, renameProblem, type MemoryCarry, type MootMemory, type RenameDeps } from '../src/moot/rename';
import { RenameMootPage } from '../src/moot/renamePage';
import { MootCommands, type MootCommandDeps } from '../src/moot/commands';
import { KubeError } from '../src/k8s/request';
import type { Connection } from '../src/connection';
import { mootObject as liveMoot, PathTransport } from './mootClient';
import { recorded, resetFake } from './vscodeFake';

const spec = { namespacePattern: 'moot-*', door: { hashKeySecretRef: { name: 'k', key: 'hash-key' }, access: { allowAnonymous: true, oidc: { issuerURL: 'https://idp.test', audience: 'door' } } } };
const READY = [{ type: 'Ready', status: 'True' }];
const empty = (name: string, over: Partial<MootObject> = {}): MootObject => ({ metadata: { name }, spec, status: { namespace: name, conditions: READY, crews: [] }, ...over });

/** A cluster of Moots that answers by state: a created Moot becomes Ready after `readyAfter` looks, a deleted one is gone after `goneAfter` looks. */
class Cluster {
  moots = new Map<string, MootObject>();
  log: string[] = [];
  looks = new Map<string, number>();
  readyAfter = 2;
  goneAfter = 2;
  failCreate?: Error;
  failDelete?: Error;
  neverReady = false;
  deleting = new Map<string, number>();

  /** One look at a Moot: a deleted one goes after `goneAfter` looks, a created one reads Ready after `readyAfter` looks. */
  private look(name: string): MootObject | undefined {
    const looked = (this.looks.get(name) ?? 0) + 1;
    this.looks.set(name, looked);
    const left = this.deleting.get(name);
    if (left !== undefined) {
      if (left <= 0) this.moots.delete(name);
      this.deleting.set(name, left - 1);
    }
    const m = this.moots.get(name);
    const settling = m !== undefined && m.status?.conditions === undefined;
    return settling && !this.neverReady && looked > this.readyAfter ? { ...m, status: { ...m.status, conditions: READY } } : m;
  }

  deps(extra: Partial<RenameDeps> = {}): RenameDeps {
    return {
      read: async (name) => this.look(name),
      create: async (moot) => {
        if (this.failCreate) throw this.failCreate;
        this.log.push(`create ${moot.metadata.name}`);
        this.moots.set(moot.metadata.name, { metadata: { name: moot.metadata.name }, spec: moot.spec as MootObject['spec'], status: { namespace: moot.metadata.name, crews: [] } });
      },
      remove: async (name) => {
        if (this.failDelete) throw this.failDelete;
        this.log.push(`delete ${name}`);
        this.deleting.set(name, this.goneAfter);
      },
      crewsOf: () => 0,
      progress: (m) => this.log.push(`say ${m}`),
      pause: async () => undefined,
      maxLooks: 6,
      ...extra,
    };
  }
}

describe('Rename Moot', () => {
  let c: Cluster;
  beforeEach(() => {
    c = new Cluster();
    c.moots.set('old', empty('old'));
  });

  it('copies the Moot with the same spec, waits until the new one is Ready, deletes the old one, and waits until it is gone', async () => {
    const result = await renameMoot('old', ' fresh ', c.deps());
    expect(result).toEqual({ ok: true, name: 'fresh' });
    expect(c.log.filter((l) => !l.startsWith('say'))).toEqual(['create fresh', 'delete old']);
    expect(c.moots.has('old')).toBe(false);
    expect(c.moots.get('fresh')?.spec).toEqual(spec);
    expect(c.log.filter((l) => l.startsWith('say')).length).toBeGreaterThanOrEqual(3);
    // The wait is driven by what the cluster reports: the new Moot was read until it said Ready.
    expect(c.looks.get('fresh')).toBeGreaterThan(c.readyAfter);
  });

  it('never deletes the old Moot until the new one is Ready', async () => {
    c.neverReady = true;
    const result = await renameMoot('old', 'fresh', c.deps());
    expect(result).toMatchObject({ ok: false, step: 'ready', oldKept: true });
    expect(c.log).not.toContain('delete old');
    expect((result as { problem: string }).problem).toContain('old was kept');
  });

  it('stops when creating the new Moot fails, keeps the old one, and says so', async () => {
    c.failCreate = new Error('admission webhook denied the request');
    const result = await renameMoot('old', 'fresh', c.deps());
    expect(result).toMatchObject({ ok: false, step: 'create', oldKept: true });
    expect((result as { problem: string }).problem).toBe('Could not create fresh: admission webhook denied the request old was kept.');
    expect(c.moots.has('old')).toBe(true);
    expect(c.log.some((l) => l.startsWith('delete'))).toBe(false);
  });

  it('says both exist when the old Moot cannot be deleted after the new one is Ready', async () => {
    c.failDelete = new Error('forbidden');
    const result = await renameMoot('old', 'fresh', c.deps());
    expect(result).toMatchObject({ ok: false, step: 'delete', oldKept: true });
    expect((result as { problem: string }).problem).toContain('Both Moots exist now');
  });

  it('says the old Moot is still being deleted when it is not gone after the wait, and that the new one is Ready', async () => {
    c.goneAfter = 100;
    const result = await renameMoot('old', 'fresh', c.deps());
    expect(result).toMatchObject({ ok: false, step: 'gone', oldKept: false });
    expect((result as { problem: string }).problem).toContain('fresh is Ready');
  });

  it('refuses a name that is taken, before anything is sent', async () => {
    c.moots.set('taken', empty('taken'));
    const result = await renameMoot('old', 'taken', c.deps());
    expect(result).toMatchObject({ ok: false, step: 'check' });
    expect((result as { problem: string }).problem).toBe('taken already exists on this cluster. Nothing was changed.');
    expect(c.log).toEqual([]);
  });

  it.each([['Upper'], ['-lead'], ['has space'], ['a'.repeat(64)], ['']])('refuses the invalid name %j before anything is sent', async (name) => {
    const result = await renameMoot('old', name, c.deps());
    expect(result).toMatchObject({ ok: false, step: 'check', oldKept: true });
    expect(c.log).toEqual([]);
  });

  it('refuses the name it already has, a Moot with crews, a Moot that is gone, and one Flux applies from git', async () => {
    expect((await renameProblem('old', 'old', c.deps())).problem).toBe('The name is already old.');
    c.moots.set('busy', { ...empty('busy'), status: { namespace: 'busy', crews: [{ name: 'lab' }] } });
    expect((await renameProblem('busy', 'other', c.deps())).problem).toBe('busy cannot be renamed: Move or delete its crews first.');
    expect((await renameProblem('missing', 'other', c.deps())).problem).toContain('no Moot named missing');
    c.moots.set('flux', { ...empty('flux'), metadata: { name: 'flux', managedFields: [{ manager: 'kustomize-controller' }] } });
    expect((await renameProblem('flux', 'other', c.deps())).problem).toContain('Rename the manifest in git');
    c.moots.set('listed', empty('listed'));
    expect((await renameProblem('listed', 'other', c.deps({ crewsOf: () => 2 }))).problem).toContain('Move or delete its crews');
  });

  it('reads a failed check as a problem, not an exception', async () => {
    const result = await renameMoot('old', 'fresh', c.deps({ read: async () => { throw new Error('boom'); } }));
    expect(result).toMatchObject({ ok: false, step: 'check' });
    expect((result as { problem: string }).problem).toContain('boom');
  });

  it("copies the user's labels and annotations, and drops what the cluster, kubectl, Flux and Helm set", () => {
    const old = { metadata: { name: 'old', labels: { team: 'a', 'kustomize.toolkit.fluxcd.io/name': 'x', 'app.kubernetes.io/managed-by': 'Helm' }, annotations: { note: 'n', 'kubectl.kubernetes.io/last-applied-configuration': '{}', 'meta.helm.sh/release-name': 'r' } }, spec };
    expect(renamedManifest(old, 'fresh').metadata).toEqual({ name: 'fresh', labels: { team: 'a' }, annotations: { note: 'n' } });
  });

  it('aborts before deleting when the old Moot gained crews, or came under Flux, while the new one was made', async () => {
    const deps = c.deps();
    const grown = await renameMoot('old', 'fresh', { ...deps, create: async (m) => { await deps.create(m); c.moots.set('old', { ...empty('old'), status: { namespace: 'old', crews: [{ name: 'lab' }] } }); } });
    expect(grown).toMatchObject({ ok: false, step: 'recheck', oldKept: true, newLeft: true });
    expect((grown as { problem: string }).problem).toContain('Nothing was deleted; both Moots exist');
    expect(c.log).not.toContain('delete old');
  });

  it('says when the old Moot cannot be read for the last check', async () => {
    const deps = c.deps();
    let reads = 0;
    const result = await renameMoot('old', 'fresh', { ...deps, read: async (n) => { if (n === 'old' && ++reads > 1) throw new Error('api down'); return deps.read(n); } });
    expect(result).toMatchObject({ ok: false, step: 'recheck' });
    expect(c.log).not.toContain('delete old');
  });

  it('says plainly that nothing was lost when a read fails while waiting for the old Moot to go', async () => {
    const deps = c.deps();
    let deleted = false;
    const result = await renameMoot('old', 'fresh', { ...deps, remove: async (n) => { deleted = true; await deps.remove(n); }, read: async (n) => { if (deleted && n === 'old') throw new Error('api down'); return deps.read(n); } });
    expect((result as { problem: string }).problem).toContain('Nothing was lost');
    expect(result).toMatchObject({ step: 'gone' });
  });

  it('copies only the spec: no status, no namespace, no cluster-set fields', () => {
    const copy = renamedManifest({ metadata: { name: 'old', creationTimestamp: 'x', deletionTimestamp: undefined }, spec, status: { namespace: 'old' } }, 'fresh');
    expect(copy).toEqual({ apiVersion: 'kubemoot.ai/v1alpha1', kind: 'Moot', metadata: { name: 'fresh' }, spec });
    expect(copy.spec).not.toBe(spec);
  });

  it('reads an error that is not an Error, a failed wait, and a Moot that is stuck, as words', async () => {
    c.failCreate = 'plain text' as never;
    expect(((await renameMoot('old', 'fresh', c.deps())) as { problem: string }).problem).toContain('plain text');
    c.failCreate = undefined;
    let looks = 0;
    const flaky = c.deps({ read: async (n) => { looks++; if (looks > 3 && n === 'fresh') throw new Error('api down'); return c.moots.get(n); } });
    const waiting = await renameMoot('old', 'fresh', flaky);
    expect(waiting).toMatchObject({ ok: false, step: 'ready', oldKept: true });
    c.moots.delete('fresh');
    c.neverReady = true;
    c.moots.set('stuck', empty('stuck'));
    const stuck = c.deps();
    const result = await renameMoot('stuck', 'again', stuck);
    expect((result as { problem: string }).problem).toMatch(/again was created but is not Ready \(it is Starting\)/);
  });

  it('keeps going to the end when the old Moot cannot be read while it is deleted', async () => {
    const reads = c.deps();
    let deleted = false;
    const result = await renameMoot('old', 'fresh', { ...reads, remove: async (n) => { deleted = true; await reads.remove(n); }, read: async (n) => { if (deleted && n === 'old') throw new Error('api down'); return reads.read(n); } });
    expect(result).toMatchObject({ ok: false, step: 'gone', oldKept: false });
  });

  it('copies a Moot that has no spec as an empty spec', () => {
    expect(renamedManifest({ metadata: { name: 'old' } }, 'fresh').spec).toEqual({});
  });

  it('explains why Rename is greyed', () => {
    expect(renameBlocked(1)).toBe('Move or delete its crews first');
    expect(renameBlocked(0)).toBeUndefined();
    expect(renameBlocked(0, true)).toContain('deleting');
  });
});

describe('Rename Moot carries the Moot memory over', () => {
  const memory: MootMemory = { zip: Buffer.from('zip'), facts: 3 };
  let c: Cluster;
  let imported: string[];
  const carry = (over: Partial<MemoryCarry> = {}): MemoryCarry => ({ read: async () => memory, import: async (m) => void imported.push(m.metadata?.name ?? ''), count: async () => 3, acceptUnreadable: async () => true, ...over });
  beforeEach(() => {
    c = new Cluster();
    c.moots.set('old', empty('old'));
    imported = [];
  });

  it('exports from the old Moot, imports into the new one once it is Ready, checks the count, then deletes the old one', async () => {
    expect(await renameMoot('old', 'fresh', c.deps({ memory: carry() }))).toEqual({ ok: true, name: 'fresh' });
    expect(imported).toEqual(['fresh']);
    expect(c.log.filter((l) => /^(create|delete)/.test(l))).toEqual(['create fresh', 'delete old']);
  });

  it('keeps the old Moot and says so when the fact count does not match', async () => {
    const result = await renameMoot('old', 'fresh', c.deps({ memory: carry({ count: async () => 2 }) }));
    expect(result).toMatchObject({ ok: false, step: 'memory', oldKept: true, newLeft: true });
    expect((result as { problem: string }).problem).toContain('has 3 facts and fresh holds 2');
    expect(c.log).not.toContain('delete old');
  });

  it('keeps the old Moot when the import fails', async () => {
    const result = await renameMoot('old', 'fresh', c.deps({ memory: carry({ import: async () => { throw new Error('refused'); } }) }));
    expect(result).toMatchObject({ ok: false, step: 'memory', oldKept: true });
    expect((result as { problem: string }).problem).toContain('Could not carry the memory of old over to fresh: refused');
    expect(c.log).not.toContain('delete old');
  });

  it('changes nothing when the export fails', async () => {
    const result = await renameMoot('old', 'fresh', c.deps({ memory: carry({ read: async () => { throw new Error('no access'); } }) }));
    expect(result).toMatchObject({ ok: false, step: 'check' });
    expect(c.log).toEqual([]);
  });

  it('asks before renaming a Moot whose memory cannot be read, and changes nothing when the answer is no', async () => {
    const no = await renameMoot('old', 'fresh', c.deps({ memory: carry({ read: async () => undefined, acceptUnreadable: async () => false }) }));
    expect(no).toMatchObject({ ok: false, step: 'check' });
    expect(c.log).toEqual([]);
    const yes = await renameMoot('old', 'fresh', c.deps({ memory: carry({ read: async () => undefined }) }));
    expect(yes).toEqual({ ok: true, name: 'fresh' });
    expect(imported).toEqual([]);
  });

  it('imports nothing when the memory holds no facts', async () => {
    expect(await renameMoot('old', 'fresh', c.deps({ memory: carry({ read: async () => ({ zip: Buffer.alloc(0), facts: 0 }) }) }))).toMatchObject({ ok: true });
    expect(imported).toEqual([]);
  });
});

describe('the Rename Moot form', () => {
  const make = (run: ConstructorParameters<typeof RenameMootPage>[3] = async (name) => ({ ok: true, name }), known: string[] = ['old', 'taken']) => {
    resetFake();
    const state = { closed: 0, done: [] as string[] };
    const page = new RenameMootPage('old', 'lab', () => known, run, async () => void state.closed++, (n) => state.done.push(n));
    const type = (value: string) => page.field(JSON.stringify({ field: 'name', value }));
    return { page, state, type };
  };

  it('opens with the current name prefilled and selected, the rules link, and Rename off until the name changes', async () => {
    const { page } = make();
    const html = await page.render();
    expect(page.title()).toBe('Rename old');
    expect(html).toContain('value="old"');
    expect(html).toContain('data-autofocus data-select');
    expect(html).toContain('RFC 1123');
    expect(html).toContain('>Kubernetes naming rules</button>');
    expect(html).toMatch(/data-action="make"[^>]*disabled/);
    expect(html).toContain('Type a new name.');
  });

  it('validates as the person types and says a taken name is taken', async () => {
    const { page, type } = make();
    type('Bad Name');
    expect(await page.render()).toContain('role="alert"');
    expect(page.blocked).toBe('Fix the name above.');
    type('taken');
    expect(page.problem).toBe('taken already exists on lab.');
    type('fresh');
    expect(page.problem).toBeUndefined();
    expect(page.blocked).toBeUndefined();
  });

  it('runs the rename, shows its steps, closes, and tells the caller the new name', async () => {
    const { page, state, type } = make(async (name, progress) => (progress('Creating'), progress('Waiting'), { ok: true, name }));
    type('fresh');
    await page.actions.make();
    expect(page.steps).toEqual(['Creating', 'Waiting']);
    expect(await page.render()).toContain('<li>Creating</li><li>Waiting</li>');
    expect(state.done).toEqual(['fresh']);
    expect(state.closed).toBe(1);
  });

  it('keeps the form open with the problem in words when the rename stops, and reads while it runs', async () => {
    const { page, state, type } = make(async () => ({ ok: false, problem: 'Could not create fresh: no. old was kept.', step: 'create', oldKept: true }));
    type('fresh');
    expect(page.refreshMs()).toBeUndefined();
    await page.actions.make();
    expect(page.error).toBe('Could not create fresh: no. old was kept.');
    expect(await page.render()).toContain('old was kept');
    expect(state.closed).toBe(0);
    expect(state.done).toEqual([]);
  });

  it('ignores typing while it runs, and a field it does not have, and closes on Cancel', async () => {
    const { page, state, type } = make();
    await page.actions.field('not json');
    page.field(JSON.stringify({ field: 'other', value: 'x' }));
    expect(page.name).toBe('old');
    page.busy = true;
    type('fresh');
    expect(page.name).toBe('old');
    page.busy = false;
    expect(page.refreshMs()).toBeUndefined();
    page.busy = true;
    expect(page.refreshMs()).toBe(500);
    page.busy = false;
    await page.actions.cancel();
    expect(state.closed).toBe(1);
    await page.actions.learnNames();
    expect(recorded.opened.at(-1)).toContain('kubernetes.io');
    type('   ');
    expect(page.blocked).toBe('Enter a name.');
  });

  it('turns an exception into a message and does not start twice', async () => {
    let started = 0;
    const { page, type } = make(async () => {
      started++;
      throw new Error('network down');
    });
    type('fresh');
    await Promise.all([page.actions.make(), page.actions.make()]);
    expect(started).toBe(1);
    expect(page.error).toBe('network down');
    expect(page.busy).toBe(false);
  });
});

describe('MootCommands.rename', () => {
  let api: PathTransport;
  let opened: { old: string; context: string; run: (n: string, p: (m: string) => void) => Promise<unknown>; done: (n: string) => void }[];
  let commands: MootCommands;
  let deps: MootCommandDeps;
  const ONE = '/apis/kubemoot.ai/v1alpha1/moots/team-a';

  beforeEach(() => {
    resetFake();
    api = new PathTransport();
    opened = [];
    const connection = { source: '/k', context: 'lab', client: api, namespace: 'team-a' } as unknown as Connection;
    deps = {
      connection: () => connection,
      exec: async () => ({ code: 0, stdout: '', stderr: '' }),
      yamlFormat: () => 'yaml',
      refresh: () => undefined,
      pollMs: 0,
      openRename: (old, context, run, done) => void opened.push({ old, context, run, done }),
    };
    commands = new MootCommands(deps);
  });

  const withoutCrews = () => JSON.stringify({ ...liveMoot('http://d'), status: { namespace: 'team-a', conditions: READY, crews: [] } });

  it('opens the form for a Moot with no crews', async () => {
    api.answers[ONE] = withoutCrews();
    expect(await commands.rename({ kind: 'moot', moot: { name: 'team-a' } })).toBe(true);
    expect(opened.map((o) => [o.old, o.context])).toEqual([['team-a', 'lab']]);
  });

  it('opens nothing for a Moot with crews, and says why', async () => {
    api.answers[ONE] = JSON.stringify(liveMoot('http://d'));
    expect(await commands.rename({ kind: 'moot', moot: { name: 'team-a' } })).toBe(false);
    expect(opened).toEqual([]);
    expect(recorded.info.at(-1)).toBe('team-a cannot be renamed: Move or delete its crews first.');
  });

  it('opens nothing for a Moot the operator is deleting', async () => {
    api.answers[ONE] = JSON.stringify({ ...JSON.parse(withoutCrews()), metadata: { name: 'team-a', deletionTimestamp: 'now' } });
    expect(await commands.rename({ kind: 'moot', moot: { name: 'team-a' } })).toBe(false);
    expect(recorded.info.at(-1)).toContain('deleting');
  });

  it('tells the caller the new name once the rename is done', async () => {
    api.answers[ONE] = withoutCrews();
    const selected: string[] = [];
    commands = new MootCommands({ ...deps, select: (n) => void selected.push(n) });
    commands = new MootCommands({ ...deps, select: (n) => void selected.push(n), openRename: (old, context, run, done) => void opened.push({ old, context, run, done }) });
    await commands.rename({ kind: 'moot', moot: { name: 'team-a' } });
    opened[0].done('fresh');
    expect(selected).toEqual(['fresh']);
  });

  it('opens nothing for a Moot that is not on the cluster', async () => {
    expect(await commands.rename({ kind: 'moot', moot: { name: 'team-a' } })).toBe(false);
    expect(recorded.info.at(-1)).toContain('There is no Moot named team-a');
  });

  it('runs the whole rename through kubectl apply and the delete of the Moot resource only', async () => {
    api.answers[ONE] = withoutCrews();
    const applied: string[] = [];
    const argsSeen: string[][] = [];
    commands = new MootCommands({
      ...deps,
      exec: async (_c, a, o) => {
        argsSeen.push(a);
        applied.push(o?.input ?? '');
        api.answers['/apis/kubemoot.ai/v1alpha1/moots/fresh'] = JSON.stringify({ ...liveMoot('http://d'), metadata: { name: 'fresh' }, status: { namespace: 'fresh', conditions: READY, crews: [] } });
        return { code: 0, stdout: '', stderr: '' };
      },
      openRename: (old, context, run, done) => void opened.push({ old, context, run, done }),
    });
    await commands.rename({ kind: 'moot', moot: { name: 'team-a' } });
    const steps: string[] = [];
    const result = await opened[0].run('fresh', (m) => steps.push(m));
    expect(result).toEqual({ ok: true, name: 'fresh' });
    expect(applied[0]).toContain('name: fresh');
    expect(argsSeen[0].slice(2)).toEqual(['create', '--field-manager=crewforge', '-f', '-']);
    expect(api.calls.filter((c) => c.startsWith('DELETE'))).toEqual([`DELETE ${ONE}`]);
    expect(steps.length).toBeGreaterThanOrEqual(3);
  });

  it('waits for the new Moot to report Ready, looking again until it does', async () => {
    api.answers[ONE] = withoutCrews();
    const FRESH = '/apis/kubemoot.ai/v1alpha1/moots/fresh';
    const fresh = (ready: boolean) => JSON.stringify({ metadata: { name: 'fresh' }, spec: {}, status: { namespace: 'fresh', crews: [], conditions: ready ? READY : [] } });
    let looks = 0;
    const read = api.request.bind(api);
    api.request = async (method: string, path: string) => {
      if (method === 'GET' && path === FRESH && api.answers[FRESH] !== undefined) api.answers[FRESH] = fresh(++looks >= 3);
      return read(method, path);
    };
    commands = new MootCommands({ ...deps, pollMs: 1, exec: async () => ((api.answers[FRESH] = fresh(false)), { code: 0, stdout: '', stderr: '' }), openRename: (old, context, run, done) => void opened.push({ old, context, run, done }) });
    await commands.rename({ kind: 'moot', moot: { name: 'team-a' } });
    expect(await opened[0].run('fresh', () => undefined)).toEqual({ ok: true, name: 'fresh' });
    expect(looks).toBeGreaterThanOrEqual(3);
  });

  it('keeps the old Moot when kubectl cannot create the new one', async () => {
    api.answers[ONE] = withoutCrews();
    commands = new MootCommands({ ...deps, exec: async () => ({ code: 1, stdout: '', stderr: 'denied' }), openRename: (old, context, run, done) => void opened.push({ old, context, run, done }) });
    await commands.rename({ kind: 'moot', moot: { name: 'team-a' } });
    const result = (await opened[0].run('fresh', () => undefined)) as { ok: boolean; oldKept: boolean; problem: string };
    expect(result.ok).toBe(false);
    expect(result.oldKept).toBe(true);
    expect(result.problem).toContain('denied');
    expect(api.calls.some((c) => c.startsWith('DELETE'))).toBe(false);
  });

  it('asks before renaming a Moot whose memory it cannot read because the Moot has no crew', async () => {
    api.answers[ONE] = withoutCrews();
    const relay = { read: async () => { throw new Error('not reached'); } };
    commands = new MootCommands({ ...deps, memoryRelay: () => relay as never, openRename: (old, context, run, done) => void opened.push({ old, context, run, done }) });
    await commands.rename({ kind: 'moot', moot: { name: 'team-a' } });
    await opened.at(-1)!.run('fresh', () => undefined);
    expect(recorded.warnings.some((w) => w.includes('Rename team-a without carrying its memory over?'))).toBe(true);
    expect(recorded.warningDetails.some((d) => d.includes('has none'))).toBe(true);
    expect(api.calls.some((c) => c.startsWith('DELETE'))).toBe(false);
  });

  it('reads, imports and counts the Moot memory through a crew of the Moot, with the Moot scope', async () => {
    const calls: string[] = [];
    const relay = { read: async (ns: string, crew: string, scope: string) => (calls.push(`read ${ns}/${crew} ${scope}`), { zip: Buffer.from('z'), parsed: { facts: [{}, {}] } }), change: async (ns: string, crew: string, scope: string, change: { kind: string; dryRun: boolean }) => (calls.push(`${change.kind} ${ns}/${crew} ${scope} dryRun=${change.dryRun}`), '') };
    const lab = { name: 'lab', namespace: 'team-a', ready: true, phase: 'Ready' };
    const carrying = new MootCommands({ ...deps, memoryRelay: () => relay as never, crewsIn: () => [lab] });
    const carry = carrying['memoryCarry']() as MemoryCarry;
    const old = { status: { namespace: 'team-a' } };
    const memory = await carry.read(old);
    expect(memory?.facts).toBe(2);
    await carry.import(old, memory as MootMemory);
    expect(await carry.count(old)).toBe(2);
    expect(calls).toEqual(['read team-a/lab moot', 'import team-a/lab moot dryRun=false', 'read team-a/lab moot']);
    const none = new MootCommands({ ...deps, memoryRelay: () => relay as never })['memoryCarry']() as MemoryCarry;
    expect(await none.read(old)).toBeUndefined();
    await expect(none.import(old, memory as MootMemory)).rejects.toThrow('no crew');
    expect(new MootCommands(deps)['memoryCarry']()).toBeUndefined();
  });

  it('offers to delete the copy that was left behind when it does not become Ready, and deletes it when asked', async () => {
    api.answers[ONE] = withoutCrews();
    const FRESH = '/apis/kubemoot.ai/v1alpha1/moots/fresh';
    commands = new MootCommands({ ...deps, pollMs: 0, exec: async () => ((api.answers[FRESH] = JSON.stringify({ metadata: { name: 'fresh' }, status: { namespace: 'fresh', conditions: [] } })), { code: 0, stdout: '', stderr: '' }), openRename: (old, context, run, done) => void opened.push({ old, context, run, done }) });
    await commands.rename({ kind: 'moot', moot: { name: 'team-a' } });
    recorded.warningAnswers.push('Delete fresh');
    const result = (await opened[0].run('fresh', () => undefined)) as { problem: string; step: string };
    expect(result.step).toBe('ready');
    expect(result.problem).toContain('The copy fresh was deleted.');
    expect(api.calls).toContain(`DELETE ${FRESH}`);
    expect(api.calls).not.toContain(`DELETE ${ONE}`);
  });

  it('leaves the copy when the offer is declined', async () => {
    api.answers[ONE] = withoutCrews();
    const FRESH = '/apis/kubemoot.ai/v1alpha1/moots/fresh';
    commands = new MootCommands({ ...deps, pollMs: 0, exec: async () => ((api.answers[FRESH] = JSON.stringify({ metadata: { name: 'fresh' }, status: { namespace: 'fresh', conditions: [] } })), { code: 0, stdout: '', stderr: '' }), openRename: (old, context, run, done) => void opened.push({ old, context, run, done }) });
    await commands.rename({ kind: 'moot', moot: { name: 'team-a' } });
    const result = (await opened[0].run('fresh', () => undefined)) as { problem: string };
    expect(result.problem).not.toContain('was deleted');
    expect(api.calls.some((c) => c.startsWith('DELETE'))).toBe(false);
  });

  it('refuses a refused read in plain words', async () => {
    api.answers[ONE] = new KubeError('forbidden', 403);
    await expect(commands.rename({ kind: 'moot', moot: { name: 'team-a' } })).rejects.toThrow('may not read the Moot team-a');
  });
});

describe('MootCommands.rename without a Moot picked', () => {
  it('asks which Moot, and does nothing when none is picked', async () => {
    resetFake();
    const api = new PathTransport({ '/apis/reports.kubemoot.ai/v1alpha1/moots': JSON.stringify({ items: [] }) });
    const connection = { source: '/k', context: 'lab', client: api, namespace: 'team-a' } as unknown as Connection;
    const commands = new MootCommands({ connection: () => connection, exec: async () => ({ code: 0, stdout: '', stderr: '' }), yamlFormat: () => 'yaml', refresh: () => undefined });
    expect(await commands.rename()).toBe(false);
    expect(recorded.info.at(-1)).toBe('No Moots found that you may view on this cluster.');
  });
});
