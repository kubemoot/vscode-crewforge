import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import Ajv from 'ajv';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Connection } from '../src/connection';
import { deleteDetail, MootCommands, type MootCommandDeps, MOOT_FILE, mootNameOf } from '../src/moot/commands';
import { audienceProblem, editableMootYaml, issuerProblem, mootObject, mootProblem } from '../src/moot/manifest';
import { KubeError } from '../src/k8s/request';
import { buildSchema } from '../src/schema/kubemootSchema';
import { parseManifests } from '../src/source/manifests';
import type { ExecResult } from '../src/source/render';
import { fixture } from './fakes';
import { moot, MOOT_PATH, mootObject as liveMoot, PathTransport } from './mootClient';
import { recorded, resetFake, Uri } from './vscodeFake';

const validate = new Ajv({ strict: false, allErrors: true }).compile(buildSchema(JSON.parse(fixture('moot-openapi.json'))));

describe('a Moot manifest', () => {
  it('is a cluster-scoped Moot named for the project, with no namespace, and empty when nothing is chosen', () => {
    expect(mootObject({ name: 'pilot' })).toEqual({ apiVersion: 'kubemoot.ai/v1alpha1', kind: 'Moot', metadata: { name: 'pilot' }, spec: {} });
  });

  it('is written for editing with comments that show how to add the sign-in and the pattern for its own space, until it has a sign-in', () => {
    const text = editableMootYaml(liveMoot('http://door', undefined as never));
    for (const word of ['issuerURL', 'audience', 'caBundle', 'namespacePattern']) expect(text).toContain(word);
    expect(parseManifests(text)[0]).toMatchObject({ kind: 'Moot' });
    expect(editableMootYaml(liveMoot('http://door', { issuerURL: 'https://idp.test', audience: 'door' }))).not.toContain('caBundle');
    expect(editableMootYaml(liveMoot('http://door', undefined as never), 'kyaml')).not.toContain('#');
  });

  it("validates against the Moot CRD's schema as the cluster serves it, and a mistyped field does not", () => {
    const signIn = { ...mootObject({ name: 'n' }), spec: { namespacePattern: 'moot-*', door: { access: { oidc: { issuerURL: 'https://idp.test', audience: 'door' } } } } };
    for (const moot of [mootObject({ name: 'n' }), signIn]) expect(validate(moot), JSON.stringify(validate.errors)).toBe(true);
    const typo = { ...mootObject({ name: 'n' }), spec: { door: { access: { oidc: { issuerUrl: 'https://idp.test', audience: 'door' } } } } };
    expect(validate(typo)).toBe(false);
    expect(JSON.stringify(validate.errors)).toContain('issuerUrl');
    const crewField = { ...mootObject({ name: 'n' }), spec: { discussion: { access: {} } } };
    expect(validate(crewField)).toBe(false);
  });

  it('is written for editing from a live Moot, without its status or the server fields', () => {
    const live = liveMoot('http://moot-door.team-a.svc', { issuerURL: 'https://idp.test', audience: 'door' }, { uid: 'u-1', resourceVersion: '12', managedFields: [{}] });
    const text = editableMootYaml(live);
    expect(text).toContain('# A Moot: a project');
    const [edited] = parseManifests(text);
    expect(edited).toMatchObject({ kind: 'Moot', metadata: { name: 'team-a' }, spec: { door: { access: { oidc: { audience: 'door' } } } } });
    expect(edited.metadata.namespace).toBeUndefined();
    expect(text).not.toMatch(/status|uid|resourceVersion|managedFields|doorAddress/);
    expect(validate(edited)).toBe(true);
    expect(editableMootYaml({ spec: {} }, 'kyaml')).not.toContain('#');
  });
});

describe('mootProblem', () => {
  const doc = (extra = '') => `apiVersion: kubemoot.ai/v1alpha1\nkind: Moot\nmetadata:\n  name: pilot\n${extra}`;

  it('takes one cluster-scoped Moot with a name', () => {
    expect(mootProblem(doc())).toMatchObject({ moot: { kind: 'Moot' } });
  });

  it.each([
    ['text that is not YAML', 'a: [', /not valid YAML/],
    ['no Moot', 'apiVersion: kubemoot.ai/v1alpha1\nkind: Crew\nmetadata:\n  name: c\n', /holds no Moot/],
    ['a Moot of another group', 'apiVersion: other.example/v1\nkind: Moot\nmetadata:\n  name: pilot\n', /holds no Moot/],
    ['another object beside the Moot', `${doc()}---\napiVersion: kubemoot.ai/v1alpha1\nkind: Crew\nmetadata:\n  name: c\n`, /more than one object/],
    ['two Moots', `${doc()}---\n${doc()}`, /more than one object/],
    ['a namespace on the Moot', `${doc()}  namespace: team-a\n`, /cluster scoped: remove metadata.namespace/],
    ['a name that is not a name', doc().replace('pilot', 'Team A'), /not a valid Kubernetes name/],
    ['a name over 63 characters', doc().replace('pilot', 'a'.repeat(64)), /not a valid Kubernetes name/],
  ])('refuses %s', (_name, text, message) => {
    expect(mootProblem(text)).toMatchObject({ problem: expect.stringMatching(message) });
  });
});

describe('the sign-in questions', () => {
  it.each([
    ['', /Enter the issuer/],
    ['not a url', /full URL/],
    ['http://idp.test', /https/],
    ['https://user:pw@idp.test', /credentials/],
    ['https://idp.test\nx', /one line/],
  ])('refuses the issuer %j', (value, message) => {
    expect(issuerProblem(value)).toMatch(message);
  });

  it('takes an https issuer and an audience of one word', () => {
    expect(issuerProblem(' https://dex.example.org ')).toBeUndefined();
    expect(audienceProblem('door')).toBeUndefined();
    expect(audienceProblem('')).toMatch(/Enter the audience/);
    expect(audienceProblem('two words')).toMatch(/no spaces/);
  });
});

describe('mootNameOf', () => {
  it("is the Moot's own name for a Moot node or a Moot's group, and nothing for any other", () => {
    expect(mootNameOf({ kind: 'namespace', group: { namespace: 'ns', moot: { name: 'a' } } })).toBe('a');
    expect(mootNameOf({ kind: 'moot', moot: { name: 'b' } })).toBe('b');
    expect(mootNameOf({ kind: 'namespace', group: { namespace: 'ns' } })).toBeUndefined();
    expect(mootNameOf({ kind: 'crew' })).toBeUndefined();
    expect(mootNameOf(undefined)).toBeUndefined();
  });
});

describe('deleteDetail', () => {
  it('names the crews, and says the data and everything in the Moot go', () => {
    const text = deleteDetail('pilot', ['a', 'b']);
    expect(text).toContain('crews will be deleted: a, b');
    expect(text).toContain('everything in it');
    expect(text).toContain('export the memory');
    expect(text).not.toMatch(/namespace/i);
    expect(deleteDetail('pilot', [])).toContain('It has no crews.');
    expect(deleteDetail('pilot', ['a'])).toContain('crew will be deleted: a');
  });
});

const BY_NAME = '/apis/kubemoot.ai/v1alpha1/moots/team-a';

describe('MootCommands', () => {
  let dir: string;
  let api: PathTransport;
  let ran: { command: string; args: string[]; input?: string }[];
  let answer: ExecResult;
  let refreshed: number;
  let commands: MootCommands;
  let deps: MootCommandDeps;

  beforeEach(() => {
    resetFake();
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crewforge-moot-'));
    api = new PathTransport();
    ran = [];
    answer = { code: 0, stdout: 'moot.kubemoot.ai/moot serverside-applied', stderr: '' };
    refreshed = 0;
    recorded.saveDialog = Uri.file(path.join(dir, 'out', MOOT_FILE));
    const connection = { source: '/k', context: 'lab', client: api, namespace: 'team-a' } as unknown as Connection;
    deps = {
      connection: () => connection,
      exec: async (command, args, options) => {
        ran.push({ command, args, input: options?.input });
        return answer;
      },
      yamlFormat: () => 'yaml',
      refresh: () => void (refreshed += 1),
    };
    commands = new MootCommands(deps);
  });

  describe('New Moot', () => {
    const applied = () => ran.filter((r) => r.command === 'kubectl');

    it('asks only for the name, applies the Moot with defaults, and opens its page, with no editor and no choice', async () => {
      const opened: string[] = [];
      commands = new MootCommands({ ...deps, openPage: (name) => void opened.push(name) });
      recorded.inputs.push('pilot');
      expect(await commands.newMoot()).toBe('pilot');
      expect(recorded.inputTitles).toHaveLength(1);
      expect(recorded.quickPickPlaceholders).toEqual([]);
      expect(recorded.shownDocuments).toEqual([]);
      expect(recorded.info).toEqual([]);
      expect(applied()).toHaveLength(1);
      expect(applied()[0].args).toEqual(['--context', 'lab', 'apply', '--server-side', '--field-manager=crewforge', '-f', '-']);
      const [moot] = parseManifests(applied()[0].input ?? '');
      expect(moot).toMatchObject({ kind: 'Moot', metadata: { name: 'pilot' }, spec: {} });
      expect(opened).toEqual(['pilot']);
      expect(refreshed).toBe(1);
      expect(recorded.said.at(-1)).toContain('Applied the Moot pilot');
    });

    it('works without a page to open', async () => {
      recorded.inputs.push('pilot');
      expect(await commands.newMoot()).toBe('pilot');
    });

    it('applies nothing and opens nothing when the person cancels the name', async () => {
      const opened: string[] = [];
      commands = new MootCommands({ ...deps, openPage: (name) => void opened.push(name) });
      recorded.inputs.push(undefined as never);
      expect(await commands.newMoot()).toBeUndefined();
      expect(applied()).toEqual([]);
      expect(opened).toEqual([]);
    });

    it('refuses a name that is not a name', async () => {
      recorded.inputs.push('Team A');
      expect(await commands.newMoot()).toBeUndefined();
      expect(applied()).toEqual([]);
    });

    it('applies nothing when the Moot exists, says so with an Open action to its page, and leaves the Moot untouched', async () => {
      const opened: string[] = [];
      commands = new MootCommands({ ...deps, openPage: (name) => void opened.push(name) });
      api.answers[BY_NAME] = JSON.stringify(liveMoot('http://moot-door.team-a.svc', { issuerURL: 'https://idp.test', audience: 'door' }));
      recorded.inputs.push('team-a');
      recorded.infoAnswers.push('Open');
      expect(await commands.newMoot()).toBeUndefined();
      expect(applied()).toEqual([]);
      expect(refreshed).toBe(0);
      expect(recorded.info.at(-1)).toBe('team-a already exists on lab. Nothing was changed.');
      await vi.waitFor(() => expect(opened).toEqual(['team-a']));
    });

    it('does not open the page of an existing Moot unless Open is chosen, and offers none without a page to open', async () => {
      api.answers[BY_NAME] = JSON.stringify(liveMoot('http://moot-door.team-a.svc', undefined as never));
      recorded.inputs.push('team-a');
      expect(await commands.newMoot()).toBeUndefined();
      expect(applied()).toEqual([]);
      const opened: string[] = [];
      commands = new MootCommands({ ...deps, openPage: (name) => void opened.push(name) });
      recorded.inputs.push('team-a');
      recorded.infoAnswers.push(undefined);
      await commands.newMoot();
      await Promise.resolve();
      expect(opened).toEqual([]);
    });

    it('names the cluster in the prompt and applies to that same cluster when the context changes while the person types', async () => {
      let context = 'lab';
      const conn = (name: string) => ({ source: '/k', context: name, client: api, namespace: 'team-a' }) as unknown as Connection;
      commands = new MootCommands({ ...deps, connection: () => conn(context) });
      recorded.inputs.push('pilot');
      const asked = recorded.inputTitles.length;
      const pending = commands.newMoot();
      context = 'other';
      expect(await pending).toBe('pilot');
      expect(recorded.inputTitles[asked]).toMatch(/^New Moot in lab/);
      expect(applied()[0].args.slice(0, 2)).toEqual(['--context', 'lab']);
    });

    it('reports a failed kubectl with what it said, and opens no page', async () => {
      const opened: string[] = [];
      commands = new MootCommands({ ...deps, openPage: (name) => void opened.push(name) });
      recorded.inputs.push('pilot');
      answer = { code: 1, stdout: '', stderr: 'forbidden\n' };
      await expect(commands.newMoot()).rejects.toThrow('kubectl apply failed: forbidden');
      recorded.inputs.push('pilot');
      answer = { code: 127, stdout: '', stderr: '' };
      await expect(commands.newMoot()).rejects.toThrow('exit 127');
      expect(refreshed).toBe(0);
      expect(opened).toEqual([]);
    });
  });

  describe('Edit', () => {

    const editing = async (spec: string) => {
      api.answers[BY_NAME] = JSON.stringify(liveMoot('http://moot-door.team-a.svc', { issuerURL: 'https://idp.test', audience: 'door' }));
      recorded.infoAnswers.push('Apply');
      recorded.editedText = `apiVersion: kubemoot.ai/v1alpha1\nkind: Moot\nmetadata:\n  name: team-a\n${spec}`;
      return commands.edit({ kind: 'moot', moot: { name: 'team-a' } });
    };
    const kubectls = () => ran.filter((r) => r.command === 'kubectl');

    it.each([
      ['a namespace pattern without exactly one *', 'spec:\n  namespacePattern: moot\n', /exactly one \*/],
      ['a sign-in with no audience', 'spec:\n  door:\n    access:\n      oidc:\n        issuerURL: https://idp.test\n', /Enter the audience/],
      ['a sign-in with a bad issuer', 'spec:\n  door:\n    access:\n      oidc:\n        issuerURL: idp\n        audience: door\n', /./],
      ['a non-text pattern and issuer', 'spec:\n  namespacePattern: 5\n  door:\n    access:\n      oidc:\n        issuerURL: 7\n', /issuer|Enter/i],
    ])('refuses to apply an edit with %s, and says why', async (_what, spec, message) => {
      expect(await editing(spec)).toBeUndefined();
      expect(recorded.errors.at(-1)).toMatch(message);
      expect(kubectls()).toEqual([]);
    });

    it('says why an edit that is not a Moot cannot be applied, and refuses to rename the Moot', async () => {
      expect(await editing('')).toBe('team-a');
      recorded.editedText = 'apiVersion: kubemoot.ai/v1alpha1\nkind: Crew\nmetadata:\n  name: c\n';
      api.answers[BY_NAME] = JSON.stringify(liveMoot('http://moot-door.team-a.svc', { issuerURL: 'https://idp.test', audience: 'door' }));
      recorded.infoAnswers.push('Apply');
      expect(await commands.edit({ kind: 'moot', moot: { name: 'team-a' } })).toBeUndefined();
      expect(recorded.errors.at(-1)).toContain('holds no Moot');
      recorded.editedText = 'apiVersion: kubemoot.ai/v1alpha1\nkind: Moot\nmetadata:\n  name: other\n';
      api.answers[BY_NAME] = JSON.stringify(liveMoot('http://moot-door.team-a.svc', { issuerURL: 'https://idp.test', audience: 'door' }));
      recorded.infoAnswers.push('Apply');
      expect(await commands.edit({ kind: 'moot', moot: { name: 'team-a' } })).toBeUndefined();
      expect(recorded.errors.at(-1)).toContain('metadata.name stays team-a');
      expect(kubectls()).toHaveLength(1);
    });

    it('offers to save a copy after applying an edit, and writes it where the person says', async () => {
      api.answers[BY_NAME] = JSON.stringify(liveMoot('http://moot-door.team-a.svc', { issuerURL: 'https://idp.test', audience: 'door' }));
      recorded.infoAnswers.push('Apply and Save a Copy...');
      expect(await commands.edit({ kind: 'moot', moot: { name: 'team-a' } })).toBe('team-a');
      const [saved] = parseManifests(fs.readFileSync(path.join(dir, 'out', MOOT_FILE), 'utf8'));
      expect(saved).toMatchObject({ kind: 'Moot', metadata: { name: 'team-a' } });
    });

    it('applies the edit and writes no copy when the save dialog is cancelled', async () => {
      api.answers[BY_NAME] = JSON.stringify(liveMoot('http://moot-door.team-a.svc', { issuerURL: 'https://idp.test', audience: 'door' }));
      recorded.infoAnswers.push('Apply and Save a Copy...');
      recorded.saveDialog = undefined;
      expect(await commands.edit({ kind: 'moot', moot: { name: 'team-a' } })).toBe('team-a');
      expect(kubectls()).toHaveLength(1);
      expect(fs.existsSync(path.join(dir, 'out'))).toBe(false);
    });

    it('applies an edit with no spec, or with a valid sign-in', async () => {
      expect(await editing('')).toBe('team-a');
      recorded.errors.length = 0;
      expect(await editing('spec:\n  door:\n    access:\n      oidc:\n        issuerURL: https://idp.test\n        audience: door\n')).toBe('team-a');
      expect(recorded.errors).toEqual([]);
      expect(kubectls()).toHaveLength(2);
    });

    it('opens the live Moot to change and applies it, with no file picker', async () => {
      api.answers[BY_NAME] = JSON.stringify(liveMoot('http://moot-door.team-a.svc', { issuerURL: 'https://idp.test', audience: 'door' }));
      recorded.infoAnswers.push('Apply');
      expect(await commands.edit({ kind: 'moot', moot: { name: 'team-a' } })).toBe('team-a');
      const text = recorded.shownDocuments[0];
      expect(text).toContain('issuerURL: https://idp.test');
      expect(text).not.toContain('doorAddress');
      expect(ran.filter((r) => r.command === 'kubectl')).toHaveLength(1);
    });

    it('refuses an edit that changes metadata.name, which would apply a different Moot', async () => {
      api.answers[BY_NAME] = JSON.stringify(liveMoot(undefined));
      recorded.editedText = 'apiVersion: kubemoot.ai/v1alpha1\nkind: Moot\nmetadata:\n  name: other\nspec: {}\n';
      recorded.infoAnswers.push('Apply');
      expect(await commands.edit({ kind: 'moot', moot: { name: 'team-a' } })).toBeUndefined();
      expect(recorded.errors.at(-1)).toContain('metadata.name stays team-a');
      expect(ran.filter((r) => r.command === 'kubectl')).toHaveLength(0);
    });

    it('asks for the name when none is given', async () => {
      api.answers[BY_NAME] = JSON.stringify(liveMoot(undefined));
      recorded.inputs.push('team-a');
      expect(await commands.edit()).toBeUndefined();
      expect(recorded.shownDocuments).toHaveLength(1);
      recorded.inputs.push(undefined);
      expect(await commands.edit()).toBeUndefined();
      expect(recorded.shownDocuments).toHaveLength(1);
    });

    it('says a Moot that is not there is not there, and that a Moot cannot be read', async () => {
      expect(await commands.edit({ kind: 'moot', moot: { name: 'team-a' } })).toBeUndefined();
      expect(recorded.info.at(-1)).toContain('no Moot named team-a');
      api.answers[BY_NAME] = new KubeError('forbidden', 403);
      await expect(commands.edit({ kind: 'moot', moot: { name: 'team-a' } })).rejects.toThrow('may not read the Moot team-a');
      api.answers[BY_NAME] = new KubeError('down', 500);
      await expect(commands.edit({ kind: 'moot', moot: { name: 'team-a' } })).rejects.toThrow('down');
    });
  });

  describe('delete', () => {
    const BY_NAME = '/apis/kubemoot.ai/v1alpha1/moots/team-a';
    const DELETE = 'Delete Moot and Its Data';
    const EXPORT = 'Export Memory First...';
    const node = { kind: 'moot', moot: { name: 'team-a' } };
    const deletes = () => api.calls.filter((c) => c.startsWith('DELETE'));

    beforeEach(() => {
      api.answers[BY_NAME] = JSON.stringify(liveMoot('http://moot-door.team-a.svc'));
    });

    it('confirms with its crews and its data named, then deletes only the Moot resource', async () => {
      recorded.warningAnswers.push(DELETE);
      expect(await commands.delete(node)).toBe(true);
      expect(recorded.warnings[0]).toContain('Delete the Moot team-a from lab?');
      expect(recorded.warningDetails[0]).toContain('crew will be deleted: demo');
      expect(recorded.warningDetails[0]).toContain('everything in it');
      expect(recorded.warningDetails[0]).toContain('Everything the Moot stored');
      expect(deletes()).toEqual([`DELETE ${BY_NAME}`]);
      expect(api.calls.some((c) => c.includes('/namespaces'))).toBe(false);
      expect(refreshed).toBe(1);
    });

    it('says in words when the Moot cannot be read, and deletes nothing', async () => {
      api.answers[BY_NAME] = new KubeError('forbidden', 403);
      await expect(commands.delete(node)).rejects.toThrow('may not read the Moot team-a');
      expect(deletes()).toEqual([]);
    });

    it('deletes nothing when the person cancels', async () => {
      expect(await commands.delete(node)).toBe(false);
      expect(deletes()).toEqual([]);
      expect(refreshed).toBe(0);
    });

    it("offers the crews' memory first, opens it, and deletes nothing", async () => {
      const opened: string[] = [];
      commands = new MootCommands({ ...deps, crewsIn: (ns) => [{ name: 'demo', namespace: ns, ready: true, phase: 'Ready' }], openMemory: (crew) => void opened.push(`${crew.namespace}/${crew.name}`) });
      recorded.warningAnswers.push(EXPORT);
      expect(await commands.delete(node)).toBe(false);
      expect(opened).toEqual(['team-a/demo']);
      expect(deletes()).toEqual([]);
      expect(recorded.info.at(-1)).toContain('Nothing was deleted');
    });

    it('says so when the Moots view lists no crew of the Moot to open', async () => {
      commands = new MootCommands({ ...deps, crewsIn: () => [], openMemory: () => undefined });
      recorded.warningAnswers.push(EXPORT);
      expect(await commands.delete(node)).toBe(false);
      expect(recorded.info.at(-1)).toContain('lists no crews of team-a');
      expect(deletes()).toEqual([]);
    });

    it('picks the Moot from the ones the person may view when none is given', async () => {
      api.answers[MOOT_PATH] = moot('http://moot-door.team-a.svc');
      recorded.quickPicks.push((items: { label: string }[]) => items[0]);
      recorded.warningAnswers.push(DELETE);
      expect(await commands.delete()).toBe(true);
      expect(deletes()).toEqual([`DELETE ${BY_NAME}`]);
    });

    it('says so when there is no Moot to pick, or the named one is gone', async () => {
      api.answers[MOOT_PATH] = JSON.stringify({ items: [] });
      expect(await commands.delete()).toBe(false);
      expect(recorded.info.at(-1)).toContain('No Moots found');
      delete api.answers[BY_NAME];
      expect(await commands.delete(node)).toBe(false);
      expect(recorded.info.at(-1)).toContain('no Moot named team-a');
    });
  });
});
