import { beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { KubeError, type KubeClient, type KubeTransport } from '../src/k8s/request';
import { chooseMoot, promptNewMoot, NEW_MOOT } from '../src/moot/choose';
import { createMoot, deleteMoot, patternProblem, secureMoot, waitForNamespace } from '../src/moot/newMoot';
import { FakeCluster, mootFor } from './fakeCluster';
import { recorded, resetFake } from './vscodeFake';

type Call = { method: string; path: string; body?: unknown };

/** An API server that answers each request from a table (a status to refuse with, or a body for a GET) and records every call. */
class Scripted implements KubeTransport {
  calls: Call[] = [];
  bodies: Record<string, string[]> = {};
  constructor(private readonly answers: Record<string, number | undefined> = {}) {}
  async request(method: string, p: string, body?: unknown): Promise<string> {
    this.calls.push({ method, path: p, body });
    const status = this.answers[`${method} ${p}`];
    if (status) throw new KubeError('refused', status);
    const queued = this.bodies[`${method} ${p}`];
    if (queued?.length) return queued.length > 1 ? (queued.shift() as string) : queued[0];
    return '{}';
  }
  stream(): Promise<void> {
    return Promise.resolve();
  }
}

const MOOTS = '/apis/kubemoot.ai/v1alpha1/moots';
const ONE = `${MOOTS}/team-a`;
const connection = (client: KubeTransport) => ({ source: '/k', context: 'lab', client: client as unknown as KubeClient });
const made = (namespace?: string, conditions: unknown[] = []) => JSON.stringify({ metadata: { name: 'team-a' }, status: { ...(namespace ? { namespace } : {}), conditions } });
const noPause = { pause: () => Promise.resolve() };

beforeEach(resetFake);

describe('createMoot', () => {
  it('makes the cluster-scoped Moot with the secure defaults, and touches no namespace', async () => {
    const api = new Scripted();
    expect(await createMoot(api, 'team-a')).toEqual({ mootCreated: true });
    expect(api.calls).toEqual([{ method: 'POST', path: MOOTS, body: secureMoot('team-a') }]);
    expect(secureMoot('team-a')).toEqual({
      apiVersion: 'kubemoot.ai/v1alpha1',
      kind: 'Moot',
      metadata: { name: 'team-a' },
      spec: { door: { access: { allowAnonymous: false } }, memory: { personScope: { enabled: false } } },
    });
  });

  it('carries the namespace pattern when one is given, and none when it is empty', async () => {
    const api = new Scripted();
    await createMoot(api, 'pilot', ' moot-* ');
    expect((api.calls[0].body as { spec: unknown }).spec).toMatchObject({ namespacePattern: 'moot-*' });
    await createMoot(api, 'pilot', '  ');
    expect((api.calls[1].body as { spec: Record<string, unknown> }).spec).not.toHaveProperty('namespacePattern');
  });

  it('leaves an existing Moot as it is', async () => {
    const there = new Scripted({ [`POST ${MOOTS}`]: 409 });
    expect(await createMoot(there, 'team-a')).toEqual({ mootCreated: false });
  });

  it('says plainly when the account may not create Moots, and changes nothing', async () => {
    const api = new Scripted({ [`POST ${MOOTS}`]: 403 });
    await expect(createMoot(api, 'team-a')).rejects.toThrow(/may not create a Moot named team-a.*changed nothing/);
    expect(api.calls.map((c) => `${c.method} ${c.path}`)).toEqual([`POST ${MOOTS}`]);
  });

  it('rethrows any other failure, and refuses a name that is not a Kubernetes name before any request', async () => {
    await expect(createMoot(new Scripted({ [`POST ${MOOTS}`]: 500 }), 'team-a')).rejects.toThrow('refused');
    const api = new Scripted();
    await expect(createMoot(api, 'Bad Name')).rejects.toThrow('not a valid Kubernetes name');
    await expect(createMoot(api, 'a'.repeat(64))).rejects.toThrow('not a valid Kubernetes name');
    expect(api.calls).toEqual([]);
  });
});

describe('patternProblem', () => {
  it.each([
    ['', undefined],
    ['*', undefined],
    ['moot-*', undefined],
    ['jon-*-moot', undefined],
  ])('takes %j', (value, problem) => {
    expect(patternProblem(value, 'pilot')).toBe(problem);
  });

  it.each([
    ['no star', 'moot'],
    ['two stars', '*-*'],
    ['an uppercase letter', 'Moot-*'],
    ['a space', 'a *'],
  ])('refuses %s', (_why, value) => {
    expect(patternProblem(value, 'pilot')).toMatch(/exactly one \*/);
  });

  it('counts the stars before it substitutes: zero, one and two', () => {
    expect(patternProblem('moot', 'pilot')).toMatch(/exactly one \*/);
    expect(patternProblem('moot-*', 'pilot')).toBeUndefined();
    expect(patternProblem('*-*', 'pilot')).toMatch(/exactly one \*/);
    expect(patternProblem('*-*-*')).toMatch(/exactly one \*/);
  });

  it('refuses a pattern whose result is not a namespace name', () => {
    expect(patternProblem('-*', 'pilot')).toMatch(/not a valid namespace name/);
    expect(patternProblem('*', 'a'.repeat(63))).toBeUndefined();
    expect(patternProblem('x*', 'a'.repeat(63))).toMatch(/not a valid namespace name/);
  });
});

describe('waitForNamespace', () => {
  it('returns the namespace the operator made, reading again until it appears (a state, not a clock)', async () => {
    const api = new Scripted();
    api.bodies[`GET ${ONE}`] = [made(), made(), made('pilot')];
    expect(await waitForNamespace(api, 'team-a', noPause)).toBe('pilot');
    expect(api.calls).toHaveLength(3);
  });

  it('says what the operator refused, at once, with the reason', async () => {
    const api = new Scripted();
    api.bodies[`GET ${ONE}`] = [made(undefined, [{ type: 'NamespaceAvailable', status: 'False', reason: 'AlreadyExists', message: 'namespace x exists' }])];
    await expect(waitForNamespace(api, 'team-a', noPause)).rejects.toThrow(/AlreadyExists: namespace x exists. Nothing was deployed/);
    expect(api.calls).toHaveLength(1);
  });

  it('gives up after its reads as a safety net, saying the operator has not made the namespace', async () => {
    const api = new Scripted({ [`GET ${ONE}`]: 404 });
    await expect(waitForNamespace(api, 'team-a', { ...noPause, reads: 3 })).rejects.toThrow(/no namespace yet.*nothing was deployed/);
    expect(api.calls).toHaveLength(3);
  });

  it('names a refusal that carries no reason, and waits on the clock by default', async () => {
    const refused = new Scripted();
    refused.bodies[`GET ${ONE}`] = [made(undefined, [{ type: 'NamespaceAvailable', status: 'False' }])];
    await expect(waitForNamespace(refused, 'team-a', noPause)).rejects.toThrow('cannot have its namespace: refused. Nothing');
    const slow = new Scripted();
    slow.bodies[`GET ${ONE}`] = [made(), made('pilot')];
    expect(await waitForNamespace(slow, 'team-a', { intervalMs: 1 })).toBe('pilot');
  });

  it('pauses between reads for the interval it is given', async () => {
    const pauses: number[] = [];
    const api = new Scripted();
    api.bodies[`GET ${ONE}`] = [made(), made('pilot')];
    await waitForNamespace(api, 'team-a', { pause: (ms) => {
        pauses.push(ms);
        return Promise.resolve();
      },
      intervalMs: 250 });
    expect(pauses).toEqual([250]);
  });
});

describe('deleteMoot', () => {
  it('deletes only the Moot resource', async () => {
    const api = new Scripted();
    await deleteMoot(api, 'team-a');
    expect(api.calls).toEqual([{ method: 'DELETE', path: ONE }]);
  });

  it('treats a Moot that is already gone as deleted, says plainly when the account may not delete, and rethrows the rest', async () => {
    await expect(deleteMoot(new Scripted({ [`DELETE ${ONE}`]: 404 }), 'team-a')).resolves.toBeUndefined();
    await expect(deleteMoot(new Scripted({ [`DELETE ${ONE}`]: 403 }), 'team-a')).rejects.toThrow(/may not delete the Moot team-a.*changed nothing/);
    await expect(deleteMoot(new Scripted({ [`DELETE ${ONE}`]: 500 }), 'team-a')).rejects.toThrow('refused');
    await expect(deleteMoot(new Scripted(), 'Bad Name')).rejects.toThrow('not a valid Kubernetes name');
  });
});

describe('New Moot', () => {
  it('asks for a name and a pattern, makes the Moot, waits for its namespace, and returns it', async () => {
    const api = new Scripted();
    api.bodies[`GET ${ONE}`] = [made('moot-team-a')];
    recorded.inputs.push(' team-a ', 'moot-*');
    expect(await promptNewMoot(connection(api), 'crew-x')).toBe('moot-team-a');
    expect(recorded.inputOffers[0]).toBe('crew-x');
    expect(recorded.info).toEqual(['Created the Moot team-a.']);
    expect(api.calls.find((c) => c.method === 'POST')).toMatchObject({ path: MOOTS, body: { spec: { namespacePattern: 'moot-*' } } });
  });

  it('says an existing Moot was left as it is, and uses its namespace', async () => {
    const api = new Scripted({ [`POST ${MOOTS}`]: 409 });
    api.bodies[`GET ${ONE}`] = [made('team-a')];
    recorded.inputs.push('team-a', '');
    expect(await promptNewMoot(connection(api))).toBe('team-a');
    expect(recorded.info).toEqual(['The Moot team-a already exists; CrewForge left it as it is.']);
  });

  it('stops on a cancelled name or pattern, or an invalid name, sending nothing', async () => {
    const api = new Scripted();
    expect(await promptNewMoot(connection(api))).toBeUndefined();
    recorded.inputs.push('Bad Name');
    expect(await promptNewMoot(connection(api))).toBeUndefined();
    recorded.inputs.push('team-a', undefined);
    expect(await promptNewMoot(connection(api))).toBeUndefined();
    expect(api.calls).toEqual([]);
  });
});

describe("Deploy's Moot pick", () => {
  const cluster = () => new FakeCluster().add(mootFor('team-b'), mootFor('pilot', 'moot-pilot'));
  let offered: { label: string; description: string }[];
  const pick = (label?: string) => (items: { label: string; description: string }[]) => {
    offered = items;
    return items.find((i) => i.label === label);
  };

  it("offers the Moots by their own names with their state, then New Moot..., and returns the Moot's namespace", async () => {
    recorded.quickPicks.push(pick('pilot'));
    expect(await chooseMoot(connection(cluster()), 'Deploy demo', undefined)).toBe('moot-pilot');
    expect(offered.map((i) => i.label)).toEqual(['pilot', 'team-b', NEW_MOOT]);
    expect(offered[0].description).toMatch(/^(Starting|Ready|Not ready) · moot-pilot$/);
    expect(offered[1].description).toMatch(/^(Starting|Ready|Not ready)$/);
  });

  it('offers the Moot Redeploy uses first, named by its name or its namespace', async () => {
    recorded.quickPicks.push(pick('team-b'));
    await chooseMoot(connection(cluster()), 'Deploy demo', 'team-b');
    expect(offered.map((i) => i.label)).toEqual(['team-b', 'pilot', NEW_MOOT]);
    recorded.quickPicks.push(pick('team-b'));
    await chooseMoot(connection(cluster()), 'Deploy demo', 'moot-pilot');
    expect(offered.map((i) => i.label)).toEqual(['pilot', 'team-b', NEW_MOOT]);
  });

  it('continues with New Moot..., which names and makes a Moot, waits for its namespace and returns it', async () => {
    const c = cluster();
    c.bodies.set('/apis/kubemoot.ai/v1alpha1/moots/team-c', JSON.stringify({ metadata: { name: 'team-c' }, status: { namespace: 'team-c' } }));
    recorded.quickPicks.push(pick(NEW_MOOT));
    recorded.inputs.push('team-c', '');
    expect(await chooseMoot(connection(c), 'Deploy demo', undefined)).toBe('team-c');
    expect(c.calls.find((x) => x.method === 'POST')?.path).toBe('/apis/kubemoot.ai/v1alpha1/moots');
  });

  it('stops when the pick is cancelled, and offers only New Moot... when the Moots cannot be listed', async () => {
    recorded.quickPicks.push(undefined);
    expect(await chooseMoot(connection(cluster()), 'Deploy demo')).toBeUndefined();
    const refused = new FakeCluster();
    refused.failures.set('/apis/reports.kubemoot.ai/v1alpha1/moots', new KubeError('forbidden', 403));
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
