import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { KubeTransport } from '../src/k8s/request';
import { chartFiles, isReadable, MAX_FILE_BYTES, readBase, readCluster, readLocal } from '../src/prompts/read';

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crewforge-prompts-'));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const write = (rel: string, text: string): void => {
  fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  fs.writeFileSync(path.join(dir, rel), text);
};

describe('reading a chart', () => {
  it('reads the prompts and .kubemoot folders with their paths inside the chart', async () => {
    write('prompts/crew/CREW.md', 'crew');
    write('prompts/agents/dev/AGENT.md', 'dev');
    write('.kubemoot/ratify.md', 'base');
    write('templates/x.yaml', 'not a prompt');
    const files = (await chartFiles(dir)).files;
    expect(files.map((f) => f.rel).sort()).toEqual(['.kubemoot/ratify.md', 'prompts/agents/dev/AGENT.md', 'prompts/crew/CREW.md']);
    const local = await readLocal(dir, ['dev']);
    expect(local.files.map((f) => `${f.layer}:${f.file}`).sort()).toEqual(['agent:AGENT.md', 'base:ratify.md', 'crew:CREW.md']);
    expect(local.agents).toEqual(['dev']);
  });

  it('has nothing for a chart without prompts, or too deep a tree', async () => {
    expect(await chartFiles(dir)).toEqual({ files: [], skipped: [] });
    write('prompts/a/b/c/d/e/deep.md', 'x');
    expect((await chartFiles(dir)).files).toEqual([]);
  });
});

const KINDS = JSON.stringify({ resources: [{ name: 'promptmodules', kind: 'PromptModule', namespaced: true }, { name: 'agents', kind: 'Agent', namespaced: true }] });
const mod = (name: string, namespace: string, labels: Record<string, string>, spec: object = {}) => ({ metadata: { name, namespace, labels }, spec });

function transport(routes: Record<string, string | Error>, calls: string[] = []): KubeTransport {
  return {
    request: async (method: string, p: string) => {
      calls.push(`${method} ${p}`);
      const hit = Object.entries(routes).find(([k]) => p.endsWith(k));
      if (!hit) throw new Error(`no route ${p}`);
      if (hit[1] instanceof Error) throw hit[1];
      return hit[1];
    },
  } as KubeTransport;
}

describe('which files are read', () => {
  it('reads only paths a layer or a skill uses', () => {
    for (const rel of ['prompts/crew/CREW.md', 'prompts/MOOT.md', '.kubemoot/a.schema.json', 'prompts/skills/review/SKILL.md']) expect(isReadable(rel), rel).toBe(true);
    for (const rel of ['prompts/crew/notes.txt', 'prompts/skills/review/other.md', 'prompts/skills/SKILL.md', 'prompts/crew/big.bin']) expect(isReadable(rel), rel).toBe(false);
  });

  it('skips a file over the size limit and a binary file, and says so, without reading others wrongly', async () => {
    write('prompts/crew/CREW.md', 'ok');
    write('prompts/crew/huge.md', 'x'.repeat(MAX_FILE_BYTES + 1));
    fs.writeFileSync(path.join(dir, 'prompts/crew/binary.md'), Buffer.from([0x50, 0x00, 0x51]));
    write('prompts/crew/ignored.txt', 'never read');
    const read = await readLocal(dir, []);
    expect(read.files.map((f) => f.file)).toEqual(['CREW.md']);
    expect(read.problem).toMatch(/huge\.md is larger than 1 MB/);
    expect(read.problem).toMatch(/binary\.md is a binary file/);
  });

  it('reads a symlink-free folder with an unreadable entry without failing', async () => {
    fs.mkdirSync(path.join(dir, 'prompts/crew/dir.md'), { recursive: true });
    expect((await readLocal(dir, [])).files).toEqual([]);
  });
});

describe('reading the cluster', () => {
  const sys = JSON.stringify({ items: [mod('b', 'kubemoot', { 'kubemoot.ai/layer': 'base' }, { file: 'ratify.md' })] });
  const team = JSON.stringify({ items: [mod('c', 'team', { 'kubemoot.ai/crew': 'c' }), mod('o', 'other', { 'kubemoot.ai/crew': 'c' })] });
  const all = sys;
  const lists = { '/namespaces/team/promptmodules': team, '/namespaces/kubemoot/promptmodules': sys };
  const agents = JSON.stringify({ items: [{ metadata: { name: 'dev', namespace: 'team', labels: { 'kubemoot.ai/crew': 'c' } }, spec: { promptRefs: ['c'] } }, { metadata: { name: 'not-mine', namespace: 'team', labels: { 'kubemoot.ai/crew': 'z' } } }] });

  it("reads PromptModules, Agents and each agent's policy ConfigMap, and never a Secret", async () => {
    const calls: string[] = [];
    const out = await readCluster(transport({ '/v1alpha1': KINDS, ...lists, '/agents': agents }, calls), { name: 'c', namespace: 'team' });
    expect(out.agents).toEqual(['dev']);
    expect(out.files.map((f) => f.file).sort()).toEqual(['legacy/c.md', 'ratify.md']);
    expect(out.problem).toBeUndefined();
    expect(calls.every((c) => c.startsWith('GET ') && /promptmodules|agents|v1alpha1$|configmaps\/dev-policy$/.test(c))).toBe(true);
    expect(calls.join()).not.toMatch(/secret/i);
  });

  it('takes no order from a layers.json that is not an object', async () => {
    for (const text of ['null', '[]', '"x"', '7']) {
      const policy = JSON.stringify({ data: { 'layers.json': text, 'system.txt': 's' } });
      const out = await readCluster(transport({ '/v1alpha1': KINDS, ...lists, '/agents': agents, '/configmaps/dev-policy': policy }), { name: 'c', namespace: 'team' });
      expect(out.orders, text).toEqual({ dev: { positions: {}, system: 's' } });
    }
  });

  it('reads the order the operator recorded for an agent, and none for an agent whose ConfigMap cannot be read', async () => {
    const policy = JSON.stringify({ data: { 'layers.json': JSON.stringify({ 'ratify.md': { layer: 'base', module: 'm', position: 2 }, 'a.md': { layer: 'agent', module: 'n', position: 1 }, 'b.md': { layer: 'agent', module: 'n' }, 'c.md': { layer: 'agent', module: 'n', position: 0 }, 'd.md': null }), 'system.txt': 'A\n\nB' } });
    const out = await readCluster(transport({ '/v1alpha1': KINDS, ...lists, '/agents': agents, '/configmaps/dev-policy': policy }), { name: 'c', namespace: 'team' });
    expect(out.orders).toEqual({ dev: { positions: { 'ratify.md': 2, 'a.md': 1 }, system: 'A\n\nB' } });
    const none = await readCluster(transport({ '/v1alpha1': KINDS, ...lists, '/agents': agents, '/configmaps/dev-policy': new Error('forbidden') }), { name: 'c', namespace: 'team' });
    expect(none.orders).toEqual({});
    const broken = await readCluster(transport({ '/v1alpha1': KINDS, ...lists, '/agents': agents, '/configmaps/dev-policy': JSON.stringify({ data: { 'layers.json': 'not json' } }) }), { name: 'c', namespace: 'team' });
    expect(broken.orders).toEqual({ dev: { positions: {}, system: undefined } });
  });

  it('says so when the operator namespace cannot be read, and still reads the crew namespace', async () => {
    const routes = { '/v1alpha1': KINDS, '/namespaces/team/promptmodules': team, '/namespaces/kubemoot/promptmodules': new Error('forbidden'), '/agents': agents };
    const out = await readCluster(transport(routes), { name: 'c', namespace: 'team' });
    expect(out.problem).toMatch(/base layer could not be read from kubemoot/);
    expect(out.files.map((f) => f.file)).toEqual(['legacy/c.md']);
  });

  it('reads the base layer from the operator namespace the setting names', async () => {
    const custom = JSON.stringify({ items: [mod('b', 'ops', { 'kubemoot.ai/layer': 'base' }, { file: 'ratify.md' })] });
    const routes = { '/v1alpha1': KINDS, '/namespaces/team/promptmodules': team, '/namespaces/ops/promptmodules': custom, '/agents': agents };
    const out = await readCluster(transport(routes), { name: 'c', namespace: 'team' }, 'ops');
    expect(out.files.map((f) => f.file).sort()).toEqual(['legacy/c.md', 'ratify.md']);
    expect((await readBase(transport(routes), 'ops')).map((f) => f.file)).toEqual(['ratify.md']);
    expect(await readBase(transport({ '/v1alpha1': KINDS, '/namespaces/kubemoot/promptmodules': '{}' }))).toEqual([]);
  });

  it('reads a crew in the operator namespace with one list', async () => {
    const calls: string[] = [];
    await readCluster(transport({ '/v1alpha1': KINDS, '/namespaces/kubemoot/promptmodules': sys, '/agents': agents }, calls), { name: 'c', namespace: 'kubemoot' });
    expect(calls.filter((c) => c.endsWith('/promptmodules'))).toHaveLength(1);
  });

  it('says when the cluster does not serve the kinds', async () => {
    const none = await readCluster(transport({ '/v1alpha1': JSON.stringify({ resources: [] }) }), { name: 'c', namespace: 'team' });
    expect(none).toMatchObject({ files: [], agents: [], problem: expect.stringContaining('PromptModule') });
    const noAgents = await readCluster(transport({ '/v1alpha1': JSON.stringify({ resources: [{ name: 'promptmodules', kind: 'PromptModule', namespaced: true }] }) }), { name: 'c', namespace: 'team' });
    expect(noAgents.problem).toMatch(/Agent/);
  });

  it('reads only base-layer modules for a local crew, and nothing when the kind is not served', async () => {
    const base = await readBase(transport({ '/v1alpha1': KINDS, '/namespaces/kubemoot/promptmodules': all }));
    expect(base.map((f) => f.file)).toEqual(['ratify.md']);
    expect(await readBase(transport({ '/v1alpha1': JSON.stringify({ resources: [] }) }))).toEqual([]);
    expect(await readBase(transport({ '/v1alpha1': KINDS, '/namespaces/kubemoot/promptmodules': '{}' }))).toEqual([]);
  });

  it('copes with a list that has no items', async () => {
    const out = await readCluster(transport({ '/v1alpha1': KINDS, '/promptmodules': '{}', '/agents': '{}' }), { name: 'c', namespace: 'team' });
    expect(out).toMatchObject({ files: [], agents: [] });
  });
});
