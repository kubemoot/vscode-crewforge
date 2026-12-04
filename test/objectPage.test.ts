import { describe, expect, it } from 'vitest';
import { objectButtons, objectTabs, renderObjectDiff, renderObjectLive, renderObjectOverview, renderObjectPage, renderObjectRuntime, renderObjectSource, runtimeTarget, type ObjectTarget, type ObjectView } from '../src/dashboard/objectPage';
import { readObject, type ObjectReads } from '../src/dashboard/objectRead';
import { KubeError } from '../src/k8s/request';
import type { SourceEntry } from '../src/source/service';
import { FakeCluster, obj } from './fakeCluster';

const target: ObjectTarget = { kind: 'Agent', name: 'k8s', namespace: 'team-a', status: 'Ready', description: 'tooler · tool-calling', detail: 'Agent k8s\nRole: tooler' };
const entry = { source: { kind: 'helm', root: '/w/demo', label: 'demo' }, identity: { id: 'local:demo' }, crewName: 'demo' } as SourceEntry;
const declared = obj('Agent', 'k8s', 'default', { discussRole: 'tooler' });
const live = obj('Agent', 'k8s', 'team-a', { discussRole: 'tooler' });
const view = (over: Partial<ObjectView> = {}): ObjectView => ({ target, located: [{ manifest: declared, file: '/w/demo/templates/agents.yaml', line: 3 }], live, ...over });

describe('the page of a leaf object', () => {
  it('has a Runtime tab only for an Agent', () => {
    expect(objectTabs('Agent')).toEqual(['overview', 'source', 'live', 'runtime', 'diff']);
    expect(objectTabs('Model')).toEqual(['overview', 'source', 'live', 'diff']);
    expect(runtimeTarget(target)).toEqual({ kind: 'Agent', name: 'k8s', namespace: 'team-a' });
    expect(runtimeTarget({ ...target, kind: 'Model' })).toBeUndefined();
    expect(runtimeTarget({ ...target, namespace: undefined })).toBeUndefined();
  });

  it('moves the facts the row dropped to the Overview, escaped', () => {
    const html = renderObjectOverview(view({ target: { ...target, detail: 'Role: <b>x</b>' } }));
    expect(html).toContain('tooler · tool-calling');
    expect(html).toContain('team-a');
    expect(html).toContain('Role: &lt;b&gt;x&lt;/b&gt;');
    expect(renderObjectPage(view())).toContain('Ready');
  });

  it('enables the file actions only when a source file declares the object, and says why otherwise', () => {
    expect(objectButtons(view()).filter((b) => b.disabled)).toEqual([]);
    const none = objectButtons(view({ located: [], noSource: 'No source.' }));
    expect(none.find((b) => b.action === 'editSource')?.disabled).toBe('No source.');
    expect(none.find((b) => b.action === 'removeFromSource')?.disabled).toBe('No source.');
    expect(objectButtons(view({ located: [] })).find((b) => b.action === 'editSource')?.disabled).toBe('No source file declares this object.');
  });

  it('renders the Source, Live and Diff tabs, and a reason where one cannot be shown', () => {
    expect(renderObjectSource(view())).toContain('k8s');
    expect(renderObjectSource(view({ noSource: 'No local source' }))).toContain('No local source');
    expect(renderObjectSource(view({ located: [] }))).toContain('renders no Agent named k8s');
    expect(renderObjectLive(view(), false, 'yaml')).toContain('discussRole');
    expect(renderObjectLive(view({ live: undefined, noLive: 'not on the cluster' }), false, 'yaml')).toContain('not on the cluster');
    expect(renderObjectDiff(view())).toContain('The deployment matches its source.');
    expect(renderObjectDiff(view({ live: obj('Agent', 'k8s', 'team-a', { discussRole: 'other' }) }))).toContain('spec.discussRole');
    expect(renderObjectDiff(view({ noSource: 'No local source' }))).toContain('No local source');
    expect(renderObjectDiff(view({ live: undefined, noLive: 'not on the cluster' }))).toContain('not on the cluster');
  });

  it('renders a page with no status, no summary, no detail and no Moot', () => {
    const bare = view({ target: { kind: 'Model', name: 'm', detail: '' }, located: undefined, live: undefined });
    const html = renderObjectPage(bare);
    expect(html).not.toContain('class="badge');
    expect(renderObjectOverview(bare)).toContain('Nothing more is known');
    expect(renderObjectPage(view({ target: { ...target, status: 'Missing' } }))).toContain('badge plain');
    expect(renderObjectDiff(bare)).toBeDefined();
    expect(renderObjectSource(bare)).toContain('renders no Model named m');
    expect(renderObjectLive(bare, true, 'json')).toContain('not live');
  });

  it('explains a Runtime tab that has nothing to read', async () => {
    const client = new FakeCluster();
    expect(await renderObjectRuntime(view({ target: { ...target, kind: 'Model' } }), client)).toContain('Only an Agent');
    expect(await renderObjectRuntime(view({ target: { ...target, namespace: undefined } }), client)).toContain('not deployed');
  });
});

describe('reading a leaf object', () => {
  const reads = (request: (method: string, path: string) => Promise<string>, extra: Partial<ObjectReads> = {}): ObjectReads => ({
    client: { request } as never,
    kinds: async () => new Map([['Agent', { kind: 'Agent', plural: 'agents', namespaced: true }]]),
    located: async () => [{ manifest: declared, file: '/w/demo/a.yaml', line: 1 }, { manifest: obj('Model', 'm', 'default', {}), file: '/w/demo/m.yaml', line: 1 }],
    deployedIn: async () => 'team-a',
    ...extra,
  });
  const ok = async () => JSON.stringify(live);

  it('reads the live object and the source objects of the same kind and name', async () => {
    const v = await readObject(reads(ok), { ...target, namespace: undefined }, entry);
    expect(v.target.namespace).toBe('team-a');
    expect(v.live?.metadata.name).toBe('k8s');
    expect(v.located).toHaveLength(1);
  });

  it('says why a part is missing and never throws', async () => {
    const status = (n: number) => async () => Promise.reject(new KubeError('x', n));
    expect((await readObject(reads(status(404)), target)).noLive).toContain('not on the cluster');
    expect((await readObject(reads(status(403)), target)).noLive).toContain('No permission');
    expect((await readObject(reads(async () => Promise.reject(new Error('down'))), target)).noLive).toContain('down');
    expect((await readObject(reads(ok, { kinds: async () => new Map() }), target)).noLive).toContain('does not serve');
    expect((await readObject(reads(ok), { ...target, namespace: undefined })).noLive).toContain('not deployed');
    expect((await readObject(reads(ok, { deployedIn: async () => Promise.reject(new Error('x')) }), { ...target, namespace: undefined }, entry)).noLive).toContain('not deployed');
    expect((await readObject(reads(ok), target)).noSource).toContain('No local source');
    const broken = await readObject(reads(ok, { located: async () => Promise.reject(new Error('render failed')) }), target, entry);
    expect(broken.noSource).toContain('render failed');
  });
});
