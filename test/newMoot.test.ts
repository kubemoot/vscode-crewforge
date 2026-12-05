import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { KubeError, type KubeClient, type KubeTransport } from '../src/k8s/request';
import { askMootName, chooseMoot, NEW_MOOT } from '../src/moot/choose';
import { deleteMoot, patternProblem } from '../src/moot/newMoot';
import { FakeCluster, mootFor, seedCrew } from './fakeCluster';
import { recorded, resetFake, window } from './vscodeFake';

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

beforeEach(resetFake);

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
    expect(patternProblem('-*', 'pilot')).toMatch(/not a valid name for a Moot/);
    expect(patternProblem('*', 'a'.repeat(63))).toBeUndefined();
    expect(patternProblem('x*', 'a'.repeat(63))).toMatch(/not a valid name for a Moot/);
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

  it.each([undefined, 'somewhere', 'moot-zed'])('returns exactly the space of the entry picked, at every position, with the remembered Moot %j', async (current) => {
    // Names, spaces and the order by name all differ, and one space has crews and no Moot object.
    const mixed = () => seedCrew(new FakeCluster().add(mootFor('zed', 'moot-zed'), mootFor('alpha', 'moot-alpha'), mootFor('mid')));
    const expected: Record<string, string> = { alpha: 'moot-alpha', mid: 'mid', 'team-a': 'team-a', zed: 'moot-zed' };
    recorded.quickPicks.push(pick(undefined));
    await chooseMoot(connection(mixed()), 'Deploy demo', current);
    const labels = offered.map((i) => i.label).filter((l) => l !== NEW_MOOT);
    expect([...labels].sort()).toEqual(['alpha', 'mid', 'team-a', 'zed']);
    for (const [index, label] of labels.entries()) {
      recorded.quickPicks.push((items: { label: string }[]) => items[index]);
      expect(await chooseMoot(connection(mixed()), 'Deploy demo', current), `position ${index} (${label})`).toBe(expected[label]);
    }
  });

  it('offers the Moot Redeploy uses first, named by its name or its namespace', async () => {
    recorded.quickPicks.push(pick('team-b'));
    await chooseMoot(connection(cluster()), 'Deploy demo', 'team-b');
    expect(offered.map((i) => i.label)).toEqual(['team-b', 'pilot', NEW_MOOT]);
    recorded.quickPicks.push(pick('team-b'));
    await chooseMoot(connection(cluster()), 'Deploy demo', 'moot-pilot');
    expect(offered.map((i) => i.label)).toEqual(['pilot', 'team-b', NEW_MOOT]);
  });

  it('also offers a space that holds crews and has no Moot object yet, as the Moots view lists it', async () => {
    recorded.quickPicks.push(pick('team-a'));
    expect(await chooseMoot(connection(seedCrew(new FakeCluster())), 'Deploy demo')).toBe('team-a');
    expect(offered.map((i) => i.label)).toEqual(['team-a', NEW_MOOT]);
    expect(offered[0].description).toBe('no Moot made yet');
  });

  it('asks for a name without calling nothing typed an error, and refuses a name that cannot be one as it is typed', async () => {
    const validate = vi.spyOn(window, 'showInputBox').mockImplementation(((o: { validateInput?: (v: string) => unknown }) => {
      checked = ['', '  ', 'Bad Name', 'good'].map((v) => o.validateInput?.(v));
      return Promise.resolve('  good ');
    }) as never);
    let checked: unknown[] = [];
    expect(await askMootName()).toBe('good');
    expect(checked[0]).toBeUndefined();
    expect(checked[1]).toBeUndefined();
    expect(String(checked[2])).toMatch(/not a valid Kubernetes name: use lowercase letters, digits and hyphens/);
    expect(checked[3]).toBeUndefined();
    validate.mockRestore();
  });

  it('leaves New Moot out, and says why in the pick, when the cluster has no Moot resource', async () => {
    const c = cluster();
    c.noMoots = true;
    recorded.quickPicks.push(pick());
    await chooseMoot(connection(c as never), 'Deploy demo');
    expect(offered.map((i) => i.label)).not.toContain(NEW_MOOT);
    expect(recorded.quickPickPlaceholders.at(-1)).toBe("This cluster's Kubemoot has no Moots; Moots need Kubemoot 0.98 or later.");
  });

  it('continues with New Moot... by running the one New Moot flow, and asks to deploy again', async () => {
    recorded.quickPicks.push(pick(NEW_MOOT));
    expect(await chooseMoot(connection(cluster()), 'Deploy demo', undefined)).toBeUndefined();
    expect(recorded.executed.map((e) => e.id)).toEqual(['crewforge.newMoot']);
    expect(recorded.said.at(-1)).toBe('Deploy again once the new Moot is Ready.');
  });

  it('offers only New Moot... when neither the Moots nor the crews can be read at all', async () => {
    const broken = { request: () => Promise.reject(new Error('down')), stream: () => Promise.resolve() } as unknown as KubeTransport;
    recorded.quickPicks.push(pick(undefined));
    await chooseMoot(connection(broken), 'Deploy demo');
    expect(offered.map((i) => i.label)).toEqual([NEW_MOOT]);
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
