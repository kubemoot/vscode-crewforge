import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { KubeTransport } from '../src/k8s/request';
import { chartFiles, readBase, readCluster, readLocal } from '../src/prompts/read';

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
    const files = await chartFiles(dir);
    expect(files.map((f) => f.rel).sort()).toEqual(['.kubemoot/ratify.md', 'prompts/agents/dev/AGENT.md', 'prompts/crew/CREW.md']);
    const local = await readLocal(dir, ['dev']);
    expect(local.files.map((f) => `${f.layer}:${f.file}`).sort()).toEqual(['agent:AGENT.md', 'base:ratify.md', 'crew:CREW.md']);
    expect(local.agents).toEqual(['dev']);
  });

  it('has nothing for a chart without prompts, or too deep a tree', async () => {
    expect(await chartFiles(dir)).toEqual([]);
    write('prompts/a/b/c/d/e/deep.md', 'x');
    expect(await chartFiles(dir)).toEqual([]);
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

describe('reading the cluster', () => {
  const all = JSON.stringify({ items: [mod('b', 'sys', { 'kubemoot.ai/layer': 'base' }, { file: 'ratify.md' }), mod('c', 'team', { 'kubemoot.ai/crew': 'c' }), mod('o', 'other', { 'kubemoot.ai/crew': 'c' })] });
  const agents = JSON.stringify({ items: [{ metadata: { name: 'dev', namespace: 'team', labels: { 'kubemoot.ai/crew': 'c' } }, spec: {} }, { metadata: { name: 'not-mine', namespace: 'team', labels: { 'kubemoot.ai/crew': 'z' } } }] });

  it('reads PromptModules and Agents only, and never a ConfigMap or a Secret', async () => {
    const calls: string[] = [];
    const out = await readCluster(transport({ '/v1alpha1': KINDS, '/promptmodules': all, '/agents': agents }, calls), { name: 'c', namespace: 'team' });
    expect(out.agents).toEqual(['dev']);
    expect(out.files.map((f) => f.file).sort()).toEqual(['c.md', 'ratify.md']);
    expect(out.problem).toBeUndefined();
    expect(calls.every((c) => c.startsWith('GET ') && /promptmodules|agents|v1alpha1$/.test(c))).toBe(true);
    expect(calls.join()).not.toMatch(/configmap|secret/i);
  });

  it('falls back to the namespace when the account cannot list across the cluster, and says so', async () => {
    const namespaced = transport({ '/v1alpha1': KINDS, '/namespaces/team/promptmodules': all, '/promptmodules': new Error('forbidden'), '/agents': agents });
    const out = await readCluster(namespaced, { name: 'c', namespace: 'team' });
    expect(out.problem).toMatch(/base layer could not be read/);
    expect(out.files.length).toBeGreaterThan(0);
  });

  it('says when the cluster does not serve the kinds', async () => {
    const none = await readCluster(transport({ '/v1alpha1': JSON.stringify({ resources: [] }) }), { name: 'c', namespace: 'team' });
    expect(none).toMatchObject({ files: [], agents: [], problem: expect.stringContaining('PromptModule') });
    const noAgents = await readCluster(transport({ '/v1alpha1': JSON.stringify({ resources: [{ name: 'promptmodules', kind: 'PromptModule', namespaced: true }] }) }), { name: 'c', namespace: 'team' });
    expect(noAgents.problem).toMatch(/Agent/);
  });

  it('reads only base-layer modules for a local crew, and nothing when the kind is not served', async () => {
    const base = await readBase(transport({ '/v1alpha1': KINDS, '/promptmodules': all }));
    expect(base.map((f) => f.file)).toEqual(['ratify.md']);
    expect(await readBase(transport({ '/v1alpha1': JSON.stringify({ resources: [] }) }))).toEqual([]);
    expect(await readBase(transport({ '/v1alpha1': KINDS, '/promptmodules': '{}' }))).toEqual([]);
  });

  it('copes with a list that has no items', async () => {
    const out = await readCluster(transport({ '/v1alpha1': KINDS, '/promptmodules': '{}', '/agents': '{}' }), { name: 'c', namespace: 'team' });
    expect(out).toMatchObject({ files: [], agents: [] });
  });
});
