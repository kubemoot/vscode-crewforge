import { beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { KubeError, type KubeClient, type KubeTransport } from '../src/k8s/request';
import { chooseMoot, promptNewMoot, NEW_MOOT } from '../src/moot/choose';
import { createMoot, MootNamespaceMissingError, secureMoot } from '../src/moot/newMoot';
import { FakeCluster, obj } from './fakeCluster';
import { recorded, resetFake } from './vscodeFake';

type Call = { method: string; path: string; body?: unknown };

/** An API server that answers each request from a table and records every call. */
class Scripted implements KubeTransport {
  calls: Call[] = [];
  constructor(private readonly answers: Record<string, number | undefined> = {}) {}
  async request(method: string, p: string, body?: unknown): Promise<string> {
    this.calls.push({ method, path: p, body });
    const status = this.answers[`${method} ${p}`];
    if (status) throw new KubeError('refused', status);
    return '{}';
  }
  stream(): Promise<void> {
    return Promise.resolve();
  }
}

const MOOTS = '/apis/kubemoot.ai/v1alpha1/namespaces/team-a/moots';
const connection = (client: KubeTransport) => ({ source: '/k', context: 'lab', client: client as unknown as KubeClient });

beforeEach(resetFake);

describe('createMoot', () => {
  it('makes the Moot named moot in an existing namespace with the secure defaults, and touches nothing else', async () => {
    const api = new Scripted();
    expect(await createMoot(api, 'team-a')).toEqual({ mootCreated: true });
    expect(api.calls).toEqual([
      { method: 'GET', path: '/api/v1/namespaces/team-a' },
      { method: 'POST', path: MOOTS, body: secureMoot('team-a') },
    ]);
    expect(secureMoot('team-a')).toEqual({
      apiVersion: 'kubemoot.ai/v1alpha1',
      kind: 'Moot',
      metadata: { name: 'moot', namespace: 'team-a' },
      spec: { door: { access: { allowAnonymous: false } }, memory: { personScope: { enabled: false } } },
    });
  });

  it('says plainly that a namespace which does not exist is not there, and changes nothing', async () => {
    const api = new Scripted({ 'GET /api/v1/namespaces/team-a': 404 });
    await expect(createMoot(api, 'team-a')).rejects.toThrow(MootNamespaceMissingError);
    await expect(createMoot(api, 'team-a')).rejects.toThrow(/does not create namespaces.*Nothing was changed/);
    expect(api.calls.every((c) => c.method === 'GET')).toBe(true);
  });

  it('goes on when the account may not read namespaces, and leaves an existing Moot as it is', async () => {
    const hidden = new Scripted({ 'GET /api/v1/namespaces/team-a': 403 });
    expect(await createMoot(hidden, 'team-a')).toEqual({ mootCreated: true });
    const there = new Scripted({ [`POST ${MOOTS}`]: 409 });
    expect(await createMoot(there, 'team-a')).toEqual({ mootCreated: false });
    expect(there.calls.map((c) => c.method)).toEqual(['GET', 'POST']);
  });

  it('says plainly when the account may not create Moots, and changes nothing', async () => {
    const api = new Scripted({ [`POST ${MOOTS}`]: 403 });
    await expect(createMoot(api, 'team-a')).rejects.toThrow(/may not create a Moot named team-a.*changed nothing/);
    expect(api.calls.map((c) => `${c.method} ${c.path}`)).toEqual(['GET /api/v1/namespaces/team-a', `POST ${MOOTS}`]);
  });

  it('rethrows any other failure, and refuses a name that is not a Kubernetes name', async () => {
    await expect(createMoot(new Scripted({ 'GET /api/v1/namespaces/team-a': 500 }), 'team-a')).rejects.toThrow('refused');
    await expect(createMoot(new Scripted({ [`POST ${MOOTS}`]: 500 }), 'team-a')).rejects.toThrow('refused');
    await expect(createMoot(new Scripted(), 'Bad Name')).rejects.toThrow('not a valid Kubernetes name');
  });
});

describe('New Moot', () => {
  it('asks for a name, makes the Moot, and says so', async () => {
    const api = new Scripted();
    recorded.inputs.push(' team-a ');
    expect(await promptNewMoot(connection(api), 'crew-x')).toBe('team-a');
    expect(recorded.inputOffers).toEqual(['crew-x']);
    expect(recorded.info).toEqual(['Created the Moot team-a.']);
    expect(api.calls.at(-1)?.path).toBe(MOOTS);
  });

  it('says an existing Moot was left as it is', async () => {
    recorded.inputs.push('team-a');
    expect(await promptNewMoot(connection(new Scripted({ [`POST ${MOOTS}`]: 409 })))).toBe('team-a');
    expect(recorded.info).toEqual(['The Moot team-a already exists; CrewForge left it as it is.']);
  });

  it('stops on a cancelled or invalid name, sending nothing', async () => {
    const api = new Scripted();
    expect(await promptNewMoot(connection(api))).toBeUndefined();
    recorded.inputs.push('Bad Name');
    expect(await promptNewMoot(connection(api))).toBeUndefined();
    expect(api.calls).toEqual([]);
  });
});

describe("Deploy's Moot pick", () => {
  const cluster = () => new FakeCluster().add(obj('Moot', 'moot', 'team-b'), obj('Moot', 'moot', 'team-a'));
  let offered: { label: string; description: string }[];
  const pick = (label?: string) => (items: { label: string; description: string }[]) => {
    offered = items;
    return items.find((i) => i.label === label);
  };

  it("offers the cluster's Moots by name with their state, then New Moot...", async () => {
    recorded.quickPicks.push(pick('team-b'));
    expect(await chooseMoot(connection(cluster()), 'Deploy demo', undefined)).toBe('team-b');
    expect(offered.map((i) => i.label)).toEqual(['team-a', 'team-b', NEW_MOOT]);
    expect(offered[0].description).toMatch(/Starting|Ready|Not ready/);
  });

  it('offers the Moot Redeploy uses first', async () => {
    recorded.quickPicks.push(pick('team-a'));
    await chooseMoot(connection(cluster()), 'Deploy demo', 'team-b');
    expect(offered.map((i) => i.label)).toEqual(['team-b', 'team-a', NEW_MOOT]);
  });

  it('continues with New Moot..., which names and makes a Moot, and returns its name', async () => {
    const c = cluster();
    c.namespaces.add('team-c');
    recorded.quickPicks.push(pick(NEW_MOOT));
    recorded.inputs.push('team-c');
    expect(await chooseMoot(connection(c), 'Deploy demo', undefined)).toBe('team-c');
    expect(c.calls.find((x) => x.method === 'POST')?.path).toBe('/apis/kubemoot.ai/v1alpha1/namespaces/team-c/moots');
  });

  it('stops when the pick is cancelled, and offers only New Moot... when the Moots cannot be listed', async () => {
    recorded.quickPicks.push(undefined);
    expect(await chooseMoot(connection(cluster()), 'Deploy demo')).toBeUndefined();
    const refused = new FakeCluster();
    refused.failures.set('/apis/kubemoot.ai/v1alpha1/moots', new KubeError('forbidden', 403));
    recorded.quickPicks.push(pick(undefined));
    await chooseMoot(connection(refused), 'Deploy demo');
    expect(offered.map((i) => i.label)).toEqual([NEW_MOOT]);
  });
});

describe('CrewForge never writes a namespace', () => {
  /** What in a piece of code would create, label, update, replace or delete a namespace; the whole text is scanned, so a call split over lines is found. */
  function namespaceWrites(code: string): string[] {
    const text = code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    const found: string[] = [];
    for (const m of text.matchAll(/\/api\/v1\/namespaces(\/(\$\{[^}]+\}|[\w-]+))?['"`]/g)) {
      const before = text.slice(Math.max(0, m.index - 120), m.index);
      if (/['"`](POST|PUT|PATCH|DELETE)['"`]/.test(before)) found.push(m[0]);
    }
    const patterns = [
      /\[\s*['"](create|delete|patch|replace|label|annotate|edit|apply)['"]\s*,\s*['"](namespaces?|ns)['"]/g,
      /\b(kubectl|helm)\b[^\n'"`]*\b(create|delete|patch|replace|label|annotate)\s+(namespaces?|ns)\b/g,
      /--create-namespace/g,
      /kind:\s*['"]?Namespace\b/g,
    ];
    for (const pattern of patterns) for (const m of text.matchAll(pattern)) found.push(m[0]);
    return found;
  }

  function sources(dir: string): string[] {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? sources(path.join(dir, e.name)) : e.name.endsWith('.ts') ? [path.join(dir, e.name)] : []));
  }

  it('finds a namespace create, patch, replace or delete in code that has one', () => {
    expect(namespaceWrites("await api.request('DELETE', `/api/v1/namespaces/${ns}`);")).toHaveLength(1);
    expect(namespaceWrites("await api.request('POST', '/api/v1/namespaces', body);")).toHaveLength(1);
    expect(namespaceWrites("await api.request('PATCH', `/api/v1/namespaces/${ns}`, body);")).toHaveLength(1);
    expect(namespaceWrites("await api.request('PUT', `/api/v1/namespaces/${ns}`, body);")).toHaveLength(1);
    expect(namespaceWrites("kubectl(['delete', 'namespace', ns]);")).toHaveLength(1);
    expect(namespaceWrites("kubectl(['create', 'ns', ns]);")).toHaveLength(1);
    expect(namespaceWrites("kubectl(['replace', 'namespace', ns]);")).toHaveLength(1);
    expect(namespaceWrites("args.push('--create-namespace');")).toHaveLength(1);
    expect(namespaceWrites("{ kind: 'Namespace', metadata: {} }")).toHaveLength(1);
    expect(namespaceWrites("await api.request(\n  'POST',\n  '/api/v1/namespaces',\n  body);")).toHaveLength(1);
    expect(namespaceWrites('const yaml = `apiVersion: v1\\nkind: Namespace\\nmetadata: {}`;')).toHaveLength(1);
    expect(namespaceWrites("run('kubectl create namespace x');")).toHaveLength(1);
    expect(namespaceWrites("kubectl([\n 'label',\n 'namespace', ns]);")).toHaveLength(1);
    expect(namespaceWrites("// kubectl delete namespace x is never run\nawait api.request('GET', `/api/v1/namespaces/${ns}`);")).toHaveLength(0);
    expect(namespaceWrites("await api.request('GET', `/api/v1/namespaces/${ns}`);")).toHaveLength(0);
  });

  it('finds none in the extension', () => {
    const offenders = sources(path.join(__dirname, '..', 'src')).flatMap((file) => namespaceWrites(fs.readFileSync(file, 'utf8')).map((l) => `${path.relative(process.cwd(), file)}: ${l}`));
    expect(offenders).toEqual([]);
  });
});
