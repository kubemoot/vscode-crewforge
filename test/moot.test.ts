import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import Ajv from 'ajv';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Connection } from '../src/connection';
import { MootCommands, MOOT_FILE, namespaceOf } from '../src/moot/commands';
import { audienceProblem, editableMootYaml, issuerProblem, mootObject, mootProblem, mootYaml } from '../src/moot/manifest';
import { KubeError } from '../src/k8s/request';
import { buildSchema } from '../src/schema/kubemootSchema';
import { parseManifests } from '../src/source/manifests';
import type { ExecResult } from '../src/source/render';
import { fixture } from './fakes';
import { moot, MOOT_PATH, PathTransport } from './mootClient';
import { recorded, resetFake, Uri } from './vscodeFake';

const validate = new Ajv({ strict: false, allErrors: true }).compile(buildSchema(JSON.parse(fixture('moot-openapi.json'))));

describe('a Moot manifest', () => {
  it('is the namespace Moot, named moot, and empty when nothing is chosen', () => {
    expect(mootObject({ namespace: 'team-a' })).toEqual({ apiVersion: 'kubemoot.ai/v1alpha1', kind: 'Moot', metadata: { name: 'moot', namespace: 'team-a' }, spec: {} });
    expect(mootYaml({ namespace: 'team-a' })).toContain('# The Moot of this namespace');
    expect(mootYaml({ namespace: 'team-a' }, 'kyaml')).not.toContain('# The Moot');
  });

  it("asks the door to sign people in only when an issuer and an audience are both given", () => {
    const oidc = { issuerURL: 'https://idp.test', audience: 'door' };
    expect(mootObject({ namespace: 'n', ...oidc, caBundle: 'PEM' }).spec).toEqual({ door: { access: { oidc: { ...oidc, caBundle: 'PEM' } } } });
    expect(mootObject({ namespace: 'n', issuerURL: 'https://idp.test' }).spec).toEqual({});
    expect(mootObject({ namespace: 'n', audience: 'door' }).spec).toEqual({});
  });

  it("validates against the Moot CRD's schema as the cluster serves it, and a mistyped field does not", () => {
    for (const draft of [{ namespace: 'n' }, { namespace: 'n', issuerURL: 'https://idp.test', audience: 'door' }]) {
      expect(validate(mootObject(draft)), JSON.stringify(validate.errors)).toBe(true);
    }
    const typo = { ...mootObject({ namespace: 'n' }), spec: { door: { access: { oidc: { issuerUrl: 'https://idp.test', audience: 'door' } } } } };
    expect(validate(typo)).toBe(false);
    expect(JSON.stringify(validate.errors)).toContain('issuerUrl');
    const crewField = { ...mootObject({ namespace: 'n' }), spec: { discussion: { access: {} } } };
    expect(validate(crewField)).toBe(false);
  });

  it('is written for editing from a live Moot, without its status or the server fields', () => {
    const live = JSON.parse(moot('http://moot-door.team-a.svc', { issuerURL: 'https://idp.test', audience: 'door' }, { uid: 'u-1', resourceVersion: '12', managedFields: [{}] }));
    const text = editableMootYaml(live, 'team-a');
    expect(text).toContain('# The Moot of this namespace');
    const [edited] = parseManifests(text);
    expect(edited).toMatchObject({ kind: 'Moot', metadata: { name: 'moot', namespace: 'team-a' }, spec: { door: { access: { oidc: { audience: 'door' } } } } });
    expect(text).not.toMatch(/status|uid|resourceVersion|managedFields|doorAddress/);
    expect(validate(edited)).toBe(true);
    expect(editableMootYaml({ spec: {} }, 'team-a', 'kyaml')).not.toContain('#');
  });
});

describe('mootProblem', () => {
  const doc = (extra = '') => `apiVersion: kubemoot.ai/v1alpha1\nkind: Moot\nmetadata:\n  name: moot\n  namespace: team-a\n${extra}`;

  it('takes one Moot named moot in a namespace', () => {
    expect(mootProblem(doc())).toMatchObject({ moot: { kind: 'Moot' } });
  });

  it.each([
    ['text that is not YAML', 'a: [', /not valid YAML/],
    ['no Moot', 'apiVersion: kubemoot.ai/v1alpha1\nkind: Crew\nmetadata:\n  name: c\n', /holds no Moot/],
    ['a Moot of another group', 'apiVersion: other.example/v1\nkind: Moot\nmetadata:\n  name: moot\n', /holds no Moot/],
    ['another object beside the Moot', `${doc()}---\napiVersion: kubemoot.ai/v1alpha1\nkind: Crew\nmetadata:\n  name: c\n`, /more than one object/],
    ['two Moots', `${doc()}---\n${doc()}`, /more than one object/],
    ['another name', doc().replace('name: moot', 'name: front'), /named moot; this one is named front/],
    ['no namespace', 'apiVersion: kubemoot.ai/v1alpha1\nkind: Moot\nmetadata:\n  name: moot\n', /no namespace/],
    ['a namespace that is not a name', doc().replace('team-a', 'Team A'), /not a valid Kubernetes name/],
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

describe('namespaceOf', () => {
  it('is the namespace of a namespace node or a Moot node, and nothing for any other', () => {
    expect(namespaceOf({ kind: 'namespace', group: { namespace: 'a' } })).toBe('a');
    expect(namespaceOf({ kind: 'moot', moot: { namespace: 'b' } })).toBe('b');
    expect(namespaceOf({ kind: 'crew' })).toBeUndefined();
    expect(namespaceOf(undefined)).toBeUndefined();
  });
});

describe('MootCommands', () => {
  let dir: string;
  let api: PathTransport;
  let ran: { command: string; args: string[]; input?: string }[];
  let answer: ExecResult;
  let refreshed: number;
  let commands: MootCommands;

  beforeEach(() => {
    resetFake();
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crewforge-moot-'));
    api = new PathTransport();
    ran = [];
    answer = { code: 0, stdout: 'moot.kubemoot.ai/moot serverside-applied', stderr: '' };
    refreshed = 0;
    recorded.saveDialog = Uri.file(path.join(dir, 'out', MOOT_FILE));
    const connection = { source: '/k', context: 'lab', client: api, namespace: 'team-a' } as unknown as Connection;
    commands = new MootCommands({
      connection: () => connection,
      exec: async (command, args, options) => {
        ran.push({ command, args, input: options?.input });
        return answer;
      },
      yamlFormat: () => 'yaml',
      refresh: () => void (refreshed += 1),
    });
  });

  describe('create', () => {
    it('writes a Moot for the namespace, with Kubernetes tokens at its door, and opens it', async () => {
      recorded.inputs.push('team-a');
      recorded.quickPicks.push('Use Kubernetes tokens (no identity provider)');
      const file = await commands.create();
      expect(file).toBe(path.join(dir, 'out', MOOT_FILE));
      const [written] = parseManifests(fs.readFileSync(file!, 'utf8'));
      expect(written).toEqual({ apiVersion: 'kubemoot.ai/v1alpha1', kind: 'Moot', metadata: { name: 'moot', namespace: 'team-a' }, spec: {} });
      expect(recorded.shownDocuments).toEqual([file]);
      expect(recorded.inputOffers[0]).toBe('team-a');
    });

    it("offers the namespace the person right-clicked, and writes a sign-in at the provider they name", async () => {
      recorded.inputs.push('team-b', 'https://idp.test', 'door');
      recorded.quickPicks.push('Sign people in at an identity provider');
      const file = await commands.create({ kind: 'namespace', group: { namespace: 'team-b' } });
      expect(recorded.inputOffers[0]).toBe('team-b');
      const [written] = parseManifests(fs.readFileSync(file!, 'utf8'));
      expect(written).toMatchObject({ metadata: { namespace: 'team-b' }, spec: { door: { access: { oidc: { issuerURL: 'https://idp.test', audience: 'door' } } } } });
    });

    it.each([
      ['the namespace', [undefined], []],
      ['how people sign in', ['team-a'], [undefined]],
      ['the issuer', ['team-a', undefined], ['Sign people in at an identity provider']],
      ['the audience', ['team-a', 'https://idp.test', undefined], ['Sign people in at an identity provider']],
    ])('writes nothing when the person cancels at %s', async (_step, inputs, picks) => {
      recorded.inputs.push(...inputs);
      recorded.quickPicks.push(...picks);
      expect(await commands.create()).toBeUndefined();
      expect(fs.existsSync(path.join(dir, 'out'))).toBe(false);
    });

    it('writes nothing when the person cancels the save dialog', async () => {
      recorded.inputs.push('team-a');
      recorded.quickPicks.push('Use Kubernetes tokens (no identity provider)');
      recorded.saveDialog = undefined;
      expect(await commands.create()).toBeUndefined();
      expect(recorded.shownDocuments).toEqual([]);
    });

    it('refuses a namespace that is not a name', async () => {
      recorded.inputs.push('Team A');
      expect(await commands.create()).toBeUndefined();
    });
  });

  describe('edit', () => {
    it('writes the live Moot as an editable manifest', async () => {
      api.answers[MOOT_PATH] = moot('http://moot-door.team-a.svc', { issuerURL: 'https://idp.test', audience: 'door' });
      const file = await commands.edit({ kind: 'moot', moot: { namespace: 'team-a' } });
      const text = fs.readFileSync(file!, 'utf8');
      expect(text).toContain('issuerURL: https://idp.test');
      expect(text).not.toContain('doorAddress');
    });

    it('asks for the namespace when none is given', async () => {
      api.answers[MOOT_PATH] = moot(undefined);
      recorded.inputs.push('team-a');
      expect(await commands.edit()).toBeDefined();
      expect(recorded.inputOffers[0]).toBe('team-a');
      recorded.inputs.push(undefined);
      expect(await commands.edit()).toBeUndefined();
    });

    it('says a namespace whose Moot is not there yet is being created, and that a Moot cannot be read', async () => {
      expect(await commands.edit({ kind: 'namespace', group: { namespace: 'team-a' } })).toBeUndefined();
      expect(recorded.info.at(-1)).toContain('is being created');
      api.answers[MOOT_PATH] = new KubeError('forbidden', 403);
      await expect(commands.edit({ kind: 'namespace', group: { namespace: 'team-a' } })).rejects.toThrow('get on moots');
    });
  });

  describe('apply', () => {
    const text = 'apiVersion: kubemoot.ai/v1alpha1\nkind: Moot\nmetadata:\n  name: moot\n  namespace: team-a\nspec: {}\n';
    const editorWith = (body: string, file = path.join(dir, 'moot.yaml')) => {
      fs.writeFileSync(file, body);
      recorded.activeEditor = { document: { uri: Uri.file(file), languageId: 'yaml', getText: () => body }, selection: undefined };
      return Uri.file(file);
    };

    it('applies the Moot with kubectl server-side, to the connected context, after the person agrees', async () => {
      editorWith(text);
      recorded.warningAnswers.push('Apply');
      await commands.apply();
      expect(ran).toHaveLength(1);
      expect(ran[0].command).toBe('kubectl');
      expect(ran[0].args).toEqual(['--context', 'lab', 'apply', '--server-side', '--field-manager=crewforge', '-f', '-']);
      expect(ran[0].input).toContain('kind: Moot');
      expect(recorded.warnings[0]).toContain('team-a to lab');
      expect(refreshed).toBe(1);
      expect(recorded.info.at(-1)).toBe('Applied the Moot of team-a.');
    });

    it('applies nothing when the person does not agree', async () => {
      editorWith(text);
      await commands.apply();
      expect(ran).toEqual([]);
      expect(refreshed).toBe(0);
    });

    it('reads the file it is given from disk, not the editor that happens to be active', async () => {
      editorWith('kind: Other\n');
      const file = path.join(dir, 'given.yaml');
      fs.writeFileSync(file, text);
      recorded.warningAnswers.push('Apply');
      await commands.apply(Uri.file(file) as never);
      expect(ran[0].input).toContain('kind: Moot');
    });

    it('says why a file cannot be applied, and applies nothing', async () => {
      editorWith('apiVersion: kubemoot.ai/v1alpha1\nkind: Crew\nmetadata:\n  name: c\n');
      await commands.apply();
      expect(recorded.errors.at(-1)).toContain('holds no Moot');
      expect(ran).toEqual([]);
    });

    it('asks to open a manifest when there is none to apply', async () => {
      recorded.activeEditor = undefined;
      await commands.apply();
      expect(recorded.info.at(-1)).toBe('Open the Moot manifest to apply it.');
    });

    it('reports a failed kubectl with what it said', async () => {
      editorWith(text);
      recorded.warningAnswers.push('Apply');
      answer = { code: 1, stdout: '', stderr: 'forbidden\n' };
      await expect(commands.apply()).rejects.toThrow('kubectl apply failed: forbidden');
      expect(refreshed).toBe(0);
      recorded.warningAnswers.push('Apply');
      answer = { code: 127, stdout: '', stderr: '' };
      await expect(commands.apply()).rejects.toThrow('exit 127');
    });
  });
});
