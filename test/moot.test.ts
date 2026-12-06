import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import Ajv from 'ajv';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Connection } from '../src/connection';
import { deleteDetail, editMootSpec, MootCommands, type MootCommandDeps, mootNameOf } from '../src/moot/commands';
import { audienceProblem, editableMootYaml, editsOf, issuerProblem, mootObject, mootProblem, withEdits } from '../src/moot/manifest';
import { KubeError } from '../src/k8s/request';
import { buildSchema } from '../src/schema/kubemootSchema';
import { parseManifests } from '../src/source/manifests';
import type { ExecResult } from '../src/source/render';
import { fixture } from './fakes';
import { moot, MOOT_PATH, mootObject as liveMoot, PathTransport } from './mootClient';
import { recorded, resetFake } from './vscodeFake';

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
    ['', /Enter the sign-in address/],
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
    expect(audienceProblem('')).toMatch(/Enter the sign-in client id/);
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

    it('says a Kubemoot without Moots has none, instead of opening the form or showing a raw kubectl error', async () => {
      api.answers['/apis/kubemoot.ai/v1alpha1'] = JSON.stringify({ resources: [{ name: 'crews', kind: 'Crew', namespaced: true }] });
      const forms: string[] = [];
      commands = new MootCommands({ ...deps, openForm: (context) => void forms.push(context) });
      await commands.newMoot();
      expect(recorded.info.at(-1)).toBe("This cluster's Kubemoot has no Moots; Moots need Kubemoot 0.98 or later.");
      expect(forms).toEqual([]);
      expect(recorded.inputTitles).toHaveLength(0);
    });

    it('opens the form for the cluster, which asks only for the name; Create applies the Moot with defaults and opens its page', async () => {
      const opened: string[] = [];
      let create: (name: string, anonymous: boolean) => Promise<{ name?: string; problem?: string }> = async () => ({});
      const forms: string[] = [];
      commands = new MootCommands({ ...deps, openPage: (name) => void opened.push(name), openForm: (context, c) => (forms.push(context), (create = c)) });
      await commands.newMoot();
      expect(forms).toEqual(['lab']);
      expect(recorded.inputTitles).toHaveLength(0);
      expect(await create(' pilot ', false)).toEqual({ name: 'pilot' });
      expect(applied()[0].args).toEqual(['--context', 'lab', 'apply', '--server-side', '--field-manager=crewforge', '-f', '-']);
      const [moot] = parseManifests(applied()[0].input ?? '');
      expect(moot).toMatchObject({ kind: 'Moot', metadata: { name: 'pilot' }, spec: {} });
      expect(opened).toEqual(['pilot']);
      expect(refreshed).toBe(1);
      expect(recorded.said.at(-1)).toContain('Applied the Moot pilot');
    });

    it('creates a try-out Moot that lets anyone who can reach the door ask, as kmctl\'s scaffold does, when the box is ticked', async () => {
      let create: (name: string, anonymous: boolean) => Promise<{ name?: string; problem?: string }> = async () => ({});
      commands = new MootCommands({ ...deps, openForm: (_c, c) => void (create = c) });
      await commands.newMoot();
      expect(await create('tryout', true)).toEqual({ name: 'tryout' });
      expect(parseManifests(applied()[0].input ?? '')[0]).toMatchObject({ metadata: { name: 'tryout' }, spec: { door: { access: { allowAnonymous: true } } } });
    });

    it('works without a form or a page to open, and applies to the cluster the form was opened for when the context changes', async () => {
      await commands.newMoot();
      let context = 'lab';
      const conn = (name: string) => ({ source: '/k', context: name, client: api, namespace: 'team-a' }) as unknown as Connection;
      let create: (name: string, anonymous: boolean) => Promise<{ name?: string; problem?: string }> = async () => ({});
      commands = new MootCommands({ ...deps, connection: () => conn(context), openForm: (_c, c) => void (create = c) });
      await commands.newMoot();
      context = 'other';
      expect(await create('pilot', false)).toEqual({ name: 'pilot' });
      expect(applied().at(-1)?.args.slice(0, 2)).toEqual(['--context', 'lab']);
    });

    it('returns what is wrong with a name that is not a name, and applies nothing', async () => {
      expect(await commands.createMoot('Team A')).toMatchObject({ problem: expect.stringContaining('Moot name') });
      expect(applied()).toEqual([]);
    });

    it('applies nothing when the Moot exists, and says so for the form to show', async () => {
      api.answers[BY_NAME] = JSON.stringify(liveMoot('http://moot-door.team-a.svc', { issuerURL: 'https://idp.test', audience: 'door' }));
      expect(await commands.createMoot('team-a')).toEqual({ problem: 'team-a already exists on lab. Nothing was changed.' });
      expect(applied()).toEqual([]);
      expect(refreshed).toBe(0);
    });

    it('reports a failed kubectl with what it said, and opens no page', async () => {
      const opened: string[] = [];
      commands = new MootCommands({ ...deps, openPage: (name) => void opened.push(name) });
      answer = { code: 1, stdout: '', stderr: 'forbidden\n' };
      await expect(commands.createMoot('pilot')).rejects.toThrow('kubectl apply failed: forbidden');
      answer = { code: 127, stdout: '', stderr: '' };
      await expect(commands.createMoot('pilot')).rejects.toThrow('exit 127');
      expect(refreshed).toBe(0);
      expect(opened).toEqual([]);
    });
  });

  describe('Edit', () => {
    const OIDC = { issuerURL: 'https://idp.test', audience: 'door' };
    const file = () => path.join(dir, 'lab', 'team-a.yaml');
    const doc = (spec: string, name = 'team-a') => `apiVersion: kubemoot.ai/v1alpha1\nkind: Moot\nmetadata:\n  name: ${name}\n${spec}`;
    const kubectls = () => ran.filter((r) => r.command === 'kubectl');
    beforeEach(() => {
      commands = new MootCommands({ ...deps, editDir: dir });
      api.answers[BY_NAME] = JSON.stringify(liveMoot('http://moot-door.team-a.svc', OIDC));
    });
    /** Opens the Moot for editing, then saves the text the person made. */
    const editAndSave = async (text: string) => {
      expect(await commands.edit({ kind: 'moot', moot: { name: 'team-a' } })).toBe('team-a');
      fs.writeFileSync(file(), text);
      return commands.saved(file());
    };

    it('opens the live spec in a file of its own, never an untitled buffer, and applies nothing until it is saved', async () => {
      expect(await commands.edit({ kind: 'moot', moot: { name: 'team-a' } })).toBe('team-a');
      expect(recorded.shownDocuments).toEqual([file()]);
      const text = fs.readFileSync(file(), 'utf8');
      expect(text).toContain('issuerURL: https://idp.test');
      expect(text).toContain('name: team-a');
      expect(text).not.toContain('doorAddress');
      expect(recorded.info.at(-1)).toBe('Edit the Moot team-a, then save to apply it to lab. metadata.name stays team-a.');
      expect(kubectls()).toEqual([]);
    });

    it('applies the saved spec to the cluster the Moot was read from', async () => {
      expect(await editAndSave(doc('spec:\n  door:\n    access:\n      oidc:\n        issuerURL: https://idp2.test\n        audience: door\n'))).toBe(true);
      expect(kubectls()).toHaveLength(1);
      expect(kubectls()[0].args.slice(0, 2)).toEqual(['--context', 'lab']);
      expect(kubectls()[0].input).toContain('idp2.test');
      expect(recorded.said.at(-1)).toContain('Applied the Moot team-a');
      expect(await editAndSave(doc(''))).toBe(true);
      expect(kubectls()).toHaveLength(2);
    });

    it('forgets a Moot file when its editor closes and deletes it, and says a later save of a file like it applies nothing', async () => {
      expect(await commands.edit({ kind: 'moot', moot: { name: 'team-a' } })).toBe('team-a');
      expect(await commands.closed(file())).toBe(true);
      expect(fs.existsSync(file())).toBe(false);
      expect(await commands.closed(file())).toBe(false);
      expect(await commands.saved(file())).toBe(true);
      expect(recorded.errors.at(-1)).toContain('no longer open for editing');
      expect(kubectls()).toEqual([]);
    });

    it('ignores the save of any other file', async () => {
      expect(await commands.saved(path.join(os.tmpdir(), 'elsewhere-crewforge.yaml'))).toBe(false);
      expect(kubectls()).toEqual([]);
    });

    it.each([
      ['a namespace pattern without exactly one *', 'spec:\n  namespacePattern: moot\n', /exactly one \*/],
      ['a sign-in with no audience', 'spec:\n  door:\n    access:\n      oidc:\n        issuerURL: https://idp.test\n', /Enter the sign-in client id/],
      ['a sign-in with a bad issuer', 'spec:\n  door:\n    access:\n      oidc:\n        issuerURL: idp\n        audience: door\n', /./],
      ['a non-text pattern and issuer', 'spec:\n  namespacePattern: 5\n  door:\n    access:\n      oidc:\n        issuerURL: 7\n', /issuer|Enter/i],
    ])('refuses to apply a saved spec with %s, and says why', async (_what, spec, message) => {
      expect(await editAndSave(doc(spec))).toBe(true);
      expect(recorded.errors.at(-1)).toMatch(message);
      expect(recorded.errors.at(-1)).toContain('Nothing was applied.');
      expect(kubectls()).toEqual([]);
    });

    it('refuses a saved file that is not a Moot, or whose metadata.name changed, since the name of a Moot cannot change', async () => {
      await editAndSave('apiVersion: kubemoot.ai/v1alpha1\nkind: Crew\nmetadata:\n  name: c\n');
      expect(recorded.errors.at(-1)).toContain('holds no Moot');
      await commands.saved(file());
      fs.writeFileSync(file(), doc('', 'other'));
      await commands.saved(file());
      expect(recorded.errors.at(-1)).toContain('metadata.name stays team-a');
      expect(kubectls()).toEqual([]);
    });

    it('asks for the name when none is given, and stops when cancelled', async () => {
      recorded.inputs.push('team-a');
      expect(await commands.edit()).toBe('team-a');
      expect(recorded.shownDocuments).toHaveLength(1);
      recorded.inputs.push(undefined);
      expect(await commands.edit()).toBeUndefined();
      expect(recorded.shownDocuments).toHaveLength(1);
    });

    it('says a Moot that is not there is not there, and that a Moot cannot be read', async () => {
      api.answers = {};
      expect(await commands.edit({ kind: 'moot', moot: { name: 'team-a' } })).toBeUndefined();
      expect(recorded.info.at(-1)).toContain('no Moot named team-a');
      api.answers[BY_NAME] = new KubeError('forbidden', 403);
      await expect(commands.edit({ kind: 'moot', moot: { name: 'team-a' } })).rejects.toThrow('may not read the Moot team-a');
      api.answers[BY_NAME] = new KubeError('down', 500);
      await expect(commands.edit({ kind: 'moot', moot: { name: 'team-a' } })).rejects.toThrow('down');
    });
  });

  describe('Edit as a form', () => {
    const BY_NAME = '/apis/kubemoot.ai/v1alpha1/moots/team-a';
    const kubectls = () => ran.filter((r) => r.command === 'kubectl');
    let asked: ReturnType<typeof editMootSpec> | undefined;
    let applied: string | undefined;
    const withAnswers = (answers?: Record<string, string | string[]>, extra: Partial<ConstructorParameters<typeof MootCommands>[0]> = {}) => {
      applied = undefined;
      commands = new MootCommands({
        ...deps,
        ...extra,
        askForm: async (_key, spec) => {
          asked = spec as ReturnType<typeof editMootSpec>;
          if (answers) applied = await spec.apply?.(answers);
          return answers;
        },
      });
    };
    beforeEach(() => {
      asked = undefined;
      api.answers[BY_NAME] = JSON.stringify(liveMoot('http://moot-door.team-a.svc', { issuerURL: 'https://idp.test', audience: 'door', caBundle: 'PEM' }, {}));
    });

    it('asks in plain words with the current values, and the Moot defined in one sentence', async () => {
      withAnswers(undefined);
      await commands.edit({ kind: 'moot', moot: { name: 'team-a' } });
      expect(asked?.title).toBe('Edit Moot team-a');
      expect(asked?.intro).toContain('A Moot is a shared space in the cluster where crews run and keep their memory');
      expect(asked?.fields.map((f) => f.label)).toEqual(['Name pattern for its space', 'Sign-in address', 'Sign-in client id', 'Sign-in secret', 'Asking without signing in']);
      expect(JSON.stringify(asked?.fields)).not.toMatch(/namespace/i);
      expect(asked?.fields.find((f) => f.key === 'issuer')).toMatchObject({ value: 'https://idp.test' });
      expect(kubectls()).toEqual([]);
    });

    it('shows the pattern read-only with the reason once the Moot has its space, and lists the Secrets and anonymous access', async () => {
      api.answers[BY_NAME] = JSON.stringify(liveMoot('http://d', { issuerURL: 'https://idp.test', audience: 'door' }, { namespace: 'moot-team-a' }));
      const asks: unknown[][] = [];
      withAnswers(undefined, { secrets: async (...args) => (asks.push(args), ['door-hash', 'other']) });
      await commands.edit({ kind: 'moot', moot: { name: 'team-a' } });
      expect(asks).toEqual([['team-a', undefined]]);
      expect(asked?.fields[0]).toMatchObject({ type: 'note', reason: expect.stringContaining('cannot change') });
      expect(asked?.fields.find((f) => f.key === 'hashKey')).toMatchObject({ type: 'select', items: [{ value: '' }, { value: 'door-hash' }, { value: 'other' }] });
      expect(asked?.fields.find((f) => f.key === 'anonymous')).toMatchObject({ type: 'many', values: [], items: [{ value: 'allow', label: 'Let anyone who can reach the door ask (for a try-out)' }], hint: expect.stringContaining('For a try-out on your own cluster') });
    });

    it('keeps the form open with the error in the form words when the apply fails', async () => {
      withAnswers({ pattern: 'moot-*', issuer: 'https://idp2.test', audience: 'door2', hashKey: 'k' }, { exec: async () => ({ code: 1, stdout: '', stderr: 'spec.door.access.oidc.issuerURL: Invalid value: Bearer abc.def token=zzz' }) });
      await commands.edit({ kind: 'moot', moot: { name: 'team-a' } });
      expect(applied).toContain('Sign-in address: Invalid value');
      expect(applied).not.toContain('zzz');
      expect(applied).not.toContain('abc.def');
    });

    it('copes with Secrets that cannot be listed and with a Moot that allows anonymous access', async () => {
      api.answers[BY_NAME] = JSON.stringify({ ...liveMoot('http://d', undefined, {}), spec: { door: { access: { allowAnonymous: true } } } });
      withAnswers(undefined, { secrets: async () => { throw new Error('forbidden'); } });
      await commands.edit({ kind: 'moot', moot: { name: 'team-a' } });
      expect(asked?.fields.find((f) => f.key === 'hashKey')).toMatchObject({ hint: expect.stringContaining('make the Secret in the space') });
      expect(asked?.fields.find((f) => f.key === 'anonymous')).toMatchObject({ type: 'many', values: ['allow'] });
    });

    it('turns anonymous asking on and off with the box, keeping the sign-in and the rest of the spec', async () => {
      withAnswers({ pattern: 'moot-*', issuer: '', audience: '', hashKey: '', anonymous: ['allow'] });
      await commands.edit({ kind: 'moot', moot: { name: 'team-a' } });
      expect(parseManifests(kubectls()[0].input ?? '')[0]).toMatchObject({ spec: { door: { access: { allowAnonymous: true } } } });
      api.answers[BY_NAME] = JSON.stringify({ ...liveMoot('http://d', undefined, {}), spec: { door: { access: { allowAnonymous: true } } } });
      withAnswers({ pattern: 'moot-*', issuer: '', audience: '', hashKey: '', anonymous: [] });
      await commands.edit({ kind: 'moot', moot: { name: 'team-a' } });
      expect(JSON.stringify(parseManifests(kubectls().at(-1)?.input ?? '')[0])).not.toContain('allowAnonymous');
    });

    it('applies the answers on Save and keeps the rest of the spec', async () => {
      withAnswers({ pattern: 'moot-*', issuer: 'https://idp2.test', audience: 'door2', hashKey: 'door-hash' });
      await commands.edit({ kind: 'moot', moot: { name: 'team-a' } });
      expect(kubectls()).toHaveLength(1);
      const sent = kubectls()[0].input ?? '';
      expect(sent).toContain('idp2.test');
      expect(sent).toContain('moot-*');
      expect(sent).toContain('PEM');
    });

    it('checks the answers as they are typed', () => {
      const spec = editMootSpec('team-a', 'lab', { pattern: '', issuer: '', audience: '', hashKey: '' });
      const check = (key: string, v: string) => (spec.fields.find((f) => f.key === key) as { check: (v: string) => string | undefined }).check(v);
      expect(check('pattern', 'no-star')).toMatch(/exactly one \*/);
      expect(check('issuer', 'http://x')).toMatch(/https/);
      expect(check('issuer', '')).toBeUndefined();
      expect(check('audience', 'anything')).toBeUndefined();
      expect(spec.validate?.({ pattern: '', issuer: 'https://i.test', audience: '', hashKey: 'k' })).toMatch(/Enter the sign-in client id/);
      expect(spec.validate?.({ pattern: '', issuer: 'https://i.test', audience: 'a', hashKey: '' })).toMatch(/Pick the sign-in secret/);
      expect(spec.validate?.({ pattern: '', issuer: '', audience: 'x', hashKey: '' })).toMatch(/sign-in address too/);
      expect(spec.validate?.({ pattern: '', issuer: '', audience: '', hashKey: '' })).toBeUndefined();
    });

    it('clears the pattern and the sign-in when they are emptied, and keeps nothing of an empty door', () => {
      const live = JSON.parse(JSON.stringify(liveMoot('http://d', { issuerURL: 'https://i.test', audience: 'a' }))) as never;
      expect(editsOf(live)).toEqual({ pattern: '', issuer: 'https://i.test', audience: 'a', hashKey: '', anonymous: false });
      expect(withEdits(live, 'team-a', { pattern: '', issuer: '', audience: '', hashKey: '' }).spec).toEqual({});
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
      expect(refreshed).toBe(2);
    });

    it('shows progress until the Moot is gone, then says it was deleted', async () => {
      recorded.warningAnswers.push(DELETE);
      await commands.delete(node);
      expect(api.calls.filter((c) => c === `GET ${BY_NAME}`).length).toBeGreaterThan(1);
      expect(recorded.said.at(-1)).toBe('Deleted the Moot team-a.');
    });

    it('says it is still being deleted when the cluster still holds it after the wait', async () => {
      api.keepOnDelete = true;
      commands = new MootCommands({ ...deps, pollMs: 0 });
      recorded.warningAnswers.push(DELETE);
      await commands.delete(node);
      expect(recorded.said.at(-1)).toContain('still being deleted');
    });

    it('keeps waiting, and says so at the end, when the cluster cannot be read while the Moot is deleted', async () => {
      const original = api.request.bind(api);
      api.request = async (method: string, path: string) => {
        if (method === 'DELETE') {
          api.answers[path] = new KubeError('down', 500);
          return '';
        }
        return original(method, path);
      };
      commands = new MootCommands({ ...deps, pollMs: 0 });
      recorded.warningAnswers.push(DELETE);
      await commands.delete(node);
      expect(recorded.said.at(-1)).toContain('still being deleted');
    });

    it("names the crews the Moots view lists, not the Moot's last report", async () => {
      commands = new MootCommands({ ...deps, crewsIn: () => [{ name: 'listed', namespace: 'team-a', ready: true, phase: 'Ready' }] });
      recorded.warningAnswers.push(DELETE);
      await commands.delete(node);
      expect(recorded.warningDetails[0]).toContain('listed');
      expect(recorded.warningDetails[0]).not.toContain('demo');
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

describe('withEdits keeps what the form does not hold', () => {
  it('sets a pattern, drops an emptied one, keeps the other door settings, and drops a door left empty', () => {
    const live = { metadata: { name: 'a' }, spec: { namespacePattern: 'old-*', door: { access: { oidc: { issuerURL: 'https://i.test', audience: 'x', caBundle: 'PEM' }, other: 1 } } } } as never;
    const set = withEdits(live, 'a', { pattern: 'new-*', issuer: 'https://j.test', audience: 'y', hashKey: '' }).spec as { namespacePattern: string; door: { access: { oidc: Record<string, string>; other: number } } };
    expect(set.namespacePattern).toBe('new-*');
    expect(set.door.access.oidc).toEqual({ issuerURL: 'https://j.test', audience: 'y', caBundle: 'PEM' });
    expect(set.door.access.other).toBe(1);
    const cleared = withEdits(live, 'a', { pattern: '', issuer: '', audience: '', hashKey: '' }).spec as Record<string, unknown>;
    expect(cleared.namespacePattern).toBeUndefined();
    expect(cleared.door).toEqual({ access: { other: 1 } });
    const bare = { metadata: { name: 'a' }, spec: { door: { access: { oidc: { issuerURL: 'https://i.test', audience: 'x' } } } } } as never;
    expect(withEdits(bare, 'a', { pattern: '', issuer: '', audience: '', hashKey: '' }).spec).toEqual({});
    expect(editsOf({ metadata: { name: 'a' } } as never)).toEqual({ pattern: '', issuer: '', audience: '', hashKey: '', anonymous: false });
  });
});

describe('withEdits on a Moot with nothing set', () => {
  it('adds a sign-in to a Moot with no spec, no door and no access', () => {
    const spec = withEdits({ metadata: { name: 'a' } } as never, 'a', { pattern: '', issuer: 'https://i.test', audience: 'x', hashKey: 'k' }).spec;
    expect(spec).toEqual({ door: { hashKeySecretRef: { name: 'k' }, access: { oidc: { issuerURL: 'https://i.test', audience: 'x' } } } });
  });
});
