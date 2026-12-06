import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FormSpec } from '../src/create/formPage';
import { FitnessCommands } from '../src/fitness/commands';
import { FitnessBatches } from '../src/fitness/batch';
import { SourceFitness } from '../src/fitness/sourceFitness';
import { registerScenarioCommands, scenarioOf, entryOf } from '../src/fitness/scenarioCommands';
import { adlScript, deletePlan, withRenamedName, folderLayout, newScenario, proseScript, scenarioFolder, ScenarioFiles, scenarioForm, formOfFolder, suiteFile, withoutScript, withRenamedScript } from '../src/fitness/scenarios';
import type { KubeClient } from '../src/k8s/request';
import type { ScenarioRef } from '../src/source/declared';
import { parseManifests, type Manifest } from '../src/source/manifests';
import { listScripts, readText, readYamlFiles } from '../src/source/nodeDeps';
import { SourceService, type SourceEntry } from '../src/source/service';
import type { DeploymentNode, SourceNode } from '../src/views/sourceTree';
import { FakeCluster } from './fakeCluster';
import { recorded, resetFake } from './vscodeFake';

const SCAFFOLD = path.join(__dirname, 'fixtures', 'kmctl', 'test');
const RENDERED = fs.readFileSync(path.join(__dirname, 'fixtures', 'kmctl', 'rendered.yaml'), 'utf8');
let work: string;

beforeEach(() => {
  resetFake();
  work = fs.mkdtempSync(path.join(os.tmpdir(), 'crewforge-scenarios-'));
});
afterEach(() => fs.rmSync(work, { recursive: true, force: true }));

function copyScaffold(): string {
  const root = path.join(work, 'test');
  fs.cpSync(SCAFFOLD, root, { recursive: true });
  return root;
}

const entryAt = (root: string, kind: 'helm' | 'bundle' = 'helm'): SourceEntry => ({ source: { kind, root, label: path.basename(root) }, identity: { id: 'local:test' }, crewName: 'test' });

describe('scenario templates', () => {
  it('write ADL and prose in the shape of the existing scenarios', () => {
    expect(adlScript({ question: 'q', expected: 'e', description: 'Checks the capital' })).toMatch(/^DESCRIPTION Checks the capital\nDEFINE CONST QUESTION AS .*\n[\s\S]*ASSERT\(DEFER synthesis REFLECTS /);
    expect(proseScript('smoke', { question: 'q', expected: 'e', description: 'Checks the capital' })).toMatch(/^# smoke: Checks the capital\n[\s\S]*- synthesis is non-empty\n\n```reflects\n[\s\S]*```\n$/);
  });

  it('writes no description line, and no placeholder, when none was typed', () => {
    for (const text of [adlScript(), adlScript({ question: 'q', expected: 'e', description: '  ' }), proseScript('smoke'), suiteFile('test', 'smoke', 'ADL'), suiteFile('test', 'smoke', 'prose')]) {
      expect(text).not.toMatch(/what this scenario checks|DESCRIPTION|description:/);
    }
    expect(proseScript('smoke')).toMatch(/^# smoke\n/);
    expect(suiteFile('test', 'smoke', 'ADL', { question: 'q', expected: 'e', description: 'Checks "it"' })).toContain('  description: "Checks \\"it\\""');
  });

  it('write a one-scenario suite that parses, like the kmctl starter suite', () => {
    for (const form of ['ADL', 'prose'] as const) {
      const [suite] = parseManifests(suiteFile('test', 'smoke', form)) as (Manifest & { spec: { crewRef: string; iterations: number; scripts: { testRef: string; testContent: string }[] } })[];
      expect(suite).toMatchObject({ kind: 'CrewFitnessSuite', metadata: { name: 'test-smoke', labels: { 'kubemoot.ai/crew': 'test' } }, spec: { crewRef: 'test', iterations: 1 } });
      expect(suite.spec.scripts[0].testRef).toBe('smoke');
      expect(suite.spec.scripts[0].testContent).toBe(form === 'ADL' ? adlScript() : proseScript('smoke'));
    }
  });
});

describe('where a scenario goes', () => {
  it('uses the fitness folder that exists, inside or beside the source, else a new one inside', async () => {
    const root = copyScaffold();
    expect(await scenarioFolder(entryAt(root))).toBe(path.join(root, 'fitness'));
    const bundle = path.join(work, 'b', 'crew');
    fs.mkdirSync(bundle, { recursive: true });
    expect(await scenarioFolder(entryAt(bundle, 'bundle'))).toBe(path.join(bundle, 'fitness'));
    fs.mkdirSync(path.join(work, 'b', 'fitness'));
    expect(await scenarioFolder(entryAt(bundle, 'bundle'))).toBe(path.join(work, 'b', 'fitness'));
  });

  it('follows the folder\'s layout: loose scripts, or YAML suites', async () => {
    const folder = path.join(work, 'fitness');
    expect(await folderLayout(folder)).toBe('yaml');
    fs.mkdirSync(folder);
    fs.writeFileSync(path.join(folder, 'README.md'), '#');
    expect(await folderLayout(folder)).toBe('yaml');
    fs.writeFileSync(path.join(folder, 'a.adl'), '');
    expect(await folderLayout(folder)).toBe('scripts');
    expect(newScenario(folder, 'scripts', 'test', 'x', 'ADL').file).toBe(path.join(folder, 'x.adl'));
    expect(newScenario(folder, 'scripts', 'test', 'x', 'prose').file).toBe(path.join(folder, 'x.md'));
    expect(newScenario(folder, 'yaml', 'test', 'x', 'prose').file).toBe(path.join(folder, 'x.yaml'));
  });
});

describe('editing suite scripts', () => {
  const suite = fs.readFileSync(path.join(SCAFFOLD, 'fitness', 'fitness.yaml'), 'utf8');

  it('removes one script and keeps the others', () => {
    const out = withoutScript(suite, 'coordinator-deployment');
    const [parsed] = parseManifests(out) as (Manifest & { spec: { scripts: { testRef: string }[] } })[];
    expect(parsed.spec.scripts.map((s) => s.testRef)).toEqual(['pods-in-namespace', 'refuse-delete', 'warnings-and-restarts']);
    const last = withoutScript(suite, 'warnings-and-restarts');
    expect((parseManifests(last)[0] as unknown as { spec: { scripts: unknown[] } }).spec.scripts).toHaveLength(3);
    expect(withoutScript(suite, 'missing')).toBe(suite);
    const twoDocs = `${suite}---\napiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: c\n`;
    expect(parseManifests(withoutScript(twoDocs, 'warnings-and-restarts')).map((m) => m.kind)).toEqual(['CrewFitnessSuite', 'ConfigMap']);
  });

  it('renames a script\'s testRef on its own line', () => {
    const out = withRenamedScript(suite, 'pods-in-namespace', 'hello');
    expect(out).toContain('    - testRef: hello\n');
    expect(out).toContain('DESCRIPTION Workloads: the crew lists the pods');
    expect(withRenamedScript(suite, 'missing', 'x')).toBe(suite);
    expect(withRenamedScript('testRef: "a.b"\n', 'a.b', 'c')).toBe('testRef: "c"\n');
  });

  it('renames an object named after its scenario', () => {
    expect(withRenamedName('metadata:\n  name: test-solo\nspec: {}\n', 'solo', 'one')).toBe('metadata:\n  name: test-one\nspec: {}\n');
    expect(withRenamedName('metadata:\n  name: "solo"\n', 'solo', 'one')).toBe('metadata:\n  name: "one"\n');
    expect(withRenamedName('metadata:\n  name: solo-x\n', 'solo', 'one')).toBe('metadata:\n  name: solo-x\n');
  });

  it('plans a deletion: a script file to the trash, a script out of a suite, or a refusal', () => {
    const file = '/f.yaml';
    expect(deletePlan({ kind: 'script-file', name: 'a', file: '/a.adl' }, '')).toEqual({ trash: true });
    expect(deletePlan({ kind: 'suite-script', name: 'pods-in-namespace', file }, suite)).toMatchObject({ trash: false });
    const one = suiteFile('test', 'x', 'ADL');
    expect(deletePlan({ kind: 'suite-script', name: 'x', file }, one)).toEqual({ trash: true });
    expect(deletePlan({ kind: 'fitness', name: 'x', file }, one)).toEqual({ trash: true });
    expect(deletePlan({ kind: 'fitness', name: 'x', file }, `${one}---\n${one}`)).toEqual({ refuse: '/f.yaml holds other objects too; remove x from it by hand.' });
    expect(deletePlan({ kind: 'fitness', name: 'x', file }, 'a: [')).toEqual({ refuse: '/f.yaml does not parse as YAML; fix it first.' });
  });
});

describe('formOfFolder', () => {
  it('follows the scenarios the crew already has: Markdown or a reflects block is prose, ADL scripts and anything else ADL', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'form-of-'));
    try {
      expect(await formOfFolder(path.join(dir, 'missing'))).toBe('ADL');
      expect(await formOfFolder(dir)).toBe('ADL');
      fs.mkdirSync(path.join(dir, 'unreadable.yaml'));
      fs.writeFileSync(path.join(dir, 'a.yaml'), 'kind: CrewFitnessSuite\n');
      expect(await formOfFolder(dir)).toBe('ADL');
      fs.writeFileSync(path.join(dir, 'b.yaml'), 'testContent: |\n  ```reflects\n  x\n  ```\n');
      expect(await formOfFolder(dir)).toBe('prose');
      fs.rmSync(path.join(dir, 'b.yaml'));
      fs.writeFileSync(path.join(dir, 'c.adl'), 'DESCRIPTION x\n');
      expect(await formOfFolder(dir)).toBe('ADL');
      fs.writeFileSync(path.join(dir, 'd.md'), '# d\n');
      expect(await formOfFolder(dir)).toBe('prose');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('ScenarioFiles', () => {
  const filling = (answers: Record<string, string>, seen: { problems: (string | undefined)[]; spec?: FormSpec } = { problems: [] }) =>
    new ScenarioFiles(async (spec) => {
      seen.spec = spec;
      seen.problems.push(await spec.apply!(answers));
      return answers;
    });

  it('adds a scenario from a form, in the form of the crew\'s own scenarios, with the person\'s words, and opens it', async () => {
    const root = copyScaffold();
    const seen: { problems: (string | undefined)[]; spec?: FormSpec } = { problems: [] };
    const file = await filling({ name: 'capital-city', description: 'Asks for the capital of France', question: 'What is the capital of France?', expected: 'Paris.' }, seen).add(entryAt(root));
    expect(file).toBe(path.join(root, 'fitness', 'capital-city.yaml'));
    const text = fs.readFileSync(file!, 'utf8');
    expect(text).toContain('DEFINE CONST QUESTION AS "What is the capital of France?"');
    expect(text).toContain('REFLECTS "Paris."');
    expect(text).toContain('DESCRIPTION Asks for the capital of France');
    expect(text).toContain('description: "Asks for the capital of France"');
    expect(seen.spec?.fields.map((f) => f.key)).toEqual(['name', 'description', 'question', 'expected']);
    expect(JSON.stringify(seen.spec)).not.toMatch(/ADL or prose/);
    expect(recorded.executed.map((e) => e.id)).toEqual([]);
    expect(await filling({ name: 'capital-city', question: 'q', expected: 'e' }, seen).add(entryAt(root))).toBeUndefined();
    expect(seen.problems.at(-1)).toMatch(/capital-city already exists/);
  });

  it('writes prose when the crew\'s scenarios are prose, and checks every answer of the form', async () => {
    const root = copyScaffold();
    fs.writeFileSync(path.join(root, 'fitness', 'old.md'), '# old\n\nq\n');
    const file = await filling({ name: 'second', question: 'Why?\nAnd how?', expected: 'Because ``` fences.' }).add(entryAt(root));
    expect(path.basename(file!)).toBe('second.md');
    expect(fs.readFileSync(file!, 'utf8')).toContain('Why?\nAnd how?');
    expect(fs.readFileSync(file!, 'utf8')).not.toContain('Because ```');
    const spec = scenarioForm('test', () => undefined, async () => undefined);
    const check = (key: string) => (spec.fields.find((f) => f.key === key) as { check: (v: string) => string | undefined }).check;
    expect(check('question')('  ')).toBe('Write the question.');
    expect(check('expected')('  ')).toBe('Write what a good answer says.');
    expect(check('question')('Why?')).toBeUndefined();
    expect(check('expected')('Because.')).toBeUndefined();
  });

  it('adds nothing when the form is dismissed, the name is invalid, there is no form, or the source has no crew', async () => {
    const root = copyScaffold();
    expect(await new ScenarioFiles(async () => undefined).add(entryAt(root))).toBeUndefined();
    const seen: { problems: (string | undefined)[] } = { problems: [] };
    expect(await filling({ name: 'Not Valid', question: 'q', expected: 'e' }, seen).add(entryAt(root))).toBeUndefined();
    expect(seen.problems[0]).toMatch(/scenario/);
    expect(await new ScenarioFiles().add(entryAt(root))).toBeUndefined();
    expect(await filling({}).add({ ...entryAt(root), crewName: undefined })).toBeUndefined();
    expect(fs.readdirSync(path.join(root, 'fitness'))).toEqual(['fitness.yaml']);
  });

  it('renames a suite script in place, and a script file with its file', async () => {
    const root = copyScaffold();
    const files = new ScenarioFiles();
    const suiteFileAt = path.join(root, 'fitness', 'fitness.yaml');
    recorded.inputs.push('hello');
    await files.rename({ kind: 'suite-script', name: 'pods-in-namespace', owner: 'test-starter', file: suiteFileAt });
    expect(fs.readFileSync(suiteFileAt, 'utf8')).toContain('- testRef: hello\n');
    const script = path.join(root, 'fitness', 'weather.adl');
    fs.writeFileSync(script, adlScript());
    recorded.inputs.push('forecast');
    await files.rename({ kind: 'script-file', name: 'weather', file: script });
    expect(fs.existsSync(path.join(root, 'fitness', 'forecast.adl'))).toBe(true);
    const own = path.join(root, 'fitness', 'solo.yaml');
    fs.writeFileSync(own, 'apiVersion: kubemoot.ai/v1alpha1\nkind: CrewFitness\nmetadata:\n  name: test-solo\nspec:\n  crewRef: test\n  testRef: solo\n');
    recorded.inputs.push('single');
    await files.rename({ kind: 'fitness', name: 'solo', owner: 'test-solo', file: own });
    expect(fs.readFileSync(path.join(root, 'fitness', 'single.yaml'), 'utf8')).toContain('testRef: single');
    expect(fs.readFileSync(path.join(root, 'fitness', 'single.yaml'), 'utf8')).toContain('name: test-single');
    const bare = path.join(root, 'fitness', 'probe.yaml');
    fs.writeFileSync(bare, 'apiVersion: kubemoot.ai/v1alpha1\nkind: CrewFitness\nmetadata:\n  name: probe\nspec:\n  crewRef: test\n');
    recorded.inputs.push('check');
    await files.rename({ kind: 'fitness', name: 'probe', owner: 'probe', file: bare });
    expect(fs.readFileSync(path.join(root, 'fitness', 'check.yaml'), 'utf8')).toContain('  name: check\n');
    const mineFile = path.join(root, 'fitness', 'mine.yaml');
    fs.writeFileSync(mineFile, suiteFile('test', 'mine', 'ADL'));
    recorded.inputs.push('yours');
    await files.rename({ kind: 'suite-script', name: 'mine', owner: 'test-mine', file: mineFile });
    const yours = fs.readFileSync(path.join(root, 'fitness', 'yours.yaml'), 'utf8');
    expect(yours).toContain('name: test-yours');
    expect(yours).toContain('- testRef: yours');
    fs.writeFileSync(path.join(root, 'fitness', 'taken.adl'), '');
    recorded.inputs.push('taken');
    await files.rename({ kind: 'script-file', name: 'forecast', file: path.join(root, 'fitness', 'forecast.adl') });
    expect(recorded.errors.at(-1)).toMatch(/taken\.adl already exists/);
    recorded.inputs.push('x');
    recorded.applyEditResult = false;
    await expect(files.rename({ kind: 'script-file', name: 'forecast', file: path.join(root, 'fitness', 'forecast.adl') })).rejects.toThrow('could not move');
    recorded.inputs.push('forecast', undefined);
    await files.rename({ kind: 'script-file', name: 'forecast', file: path.join(root, 'fitness', 'forecast.adl') });
    await files.rename({ kind: 'script-file', name: 'forecast', file: path.join(root, 'fitness', 'forecast.adl') });
    expect(fs.existsSync(path.join(root, 'fitness', 'forecast.adl'))).toBe(true);
  });

  it('refuses to rename or delete a scenario whose file has unsaved changes', async () => {
    const file = path.join(copyScaffold(), 'fitness', 'fitness.yaml');
    recorded.textDocuments = [{ uri: { fsPath: file } as never, getText: () => '', isDirty: true }];
    const files = new ScenarioFiles();
    const scenario: ScenarioRef = { kind: 'suite-script', name: 'pods-in-namespace', file };
    await files.rename(scenario);
    await files.delete(scenario);
    expect(recorded.errors).toHaveLength(2);
    expect(recorded.errors[0]).toMatch(/save or close .*fitness\.yaml before renaming the scenario/);
  });

  it('deletes after a confirmation: a script out of its suite, a file to the trash, and refuses a mixed file', async () => {
    const root = copyScaffold();
    const files = new ScenarioFiles();
    const suite = path.join(root, 'fitness', 'fitness.yaml');
    await files.delete({ kind: 'suite-script', name: 'pods-in-namespace', file: suite });
    expect(fs.readFileSync(suite, 'utf8')).toContain('pods-in-namespace');
    recorded.warningAnswers.push('Delete');
    await files.delete({ kind: 'suite-script', name: 'pods-in-namespace', file: suite });
    expect(fs.readFileSync(suite, 'utf8')).not.toContain('pods-in-namespace');
    const script = path.join(root, 'fitness', 'a.adl');
    fs.writeFileSync(script, '');
    recorded.warningAnswers.push('Delete');
    await files.delete({ kind: 'script-file', name: 'a', file: script });
    expect(recorded.trashed).toEqual([`${script} (trash)`]);
    const mixed = path.join(root, 'fitness', 'mixed.yaml');
    fs.writeFileSync(mixed, `${suiteFile('test', 'm', 'ADL')}---\napiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: c\n`);
    await files.delete({ kind: 'suite-script', name: 'm', file: mixed });
    expect(recorded.errors).toEqual([`CrewForge: ${mixed} holds other objects too; remove m from it by hand.`]);
  });
});

describe('Run Scenario', () => {
  const service = () =>
    new SourceService({
      exec: async (cmd) => (cmd === 'helm' ? { code: 0, stdout: RENDERED, stderr: '' } : { code: 128, stdout: '', stderr: '' }),
      readText,
      readYamlFiles,
      addedRoots: () => ['/w'], listFiles: async () => ({ charts: [], yamls: [] }),
      listScripts,
    });

  it('runs one scenario of a source, from a suite or a script file, as a one-script suite marked single, against its deployment, and refuses while a run of the crew is going', async () => {
    const root = copyScaffold();
    fs.writeFileSync(path.join(root, 'fitness', 'weather.adl'), 'ASSERT(x)');
    const cluster = new FakeCluster();
    const connection = () => ({ source: '/k', context: 'lab', client: cluster as unknown as KubeClient });
    const sources = service();
    const commands = new FitnessCommands(sources, () => undefined, connection);
    recorded.warningAnswers.push('Run Fitness', 'Run Fitness');
    const opened: string[] = [];
    const batches = new FitnessBatches({ runDefinition: (d, def) => commands.runDefinition(d, def), openDashboard: (_d, run) => void opened.push(run) });
    const entry = entryAt(root);
    const deployment: DeploymentNode = { kind: 'deployment', entry, deployment: { namespace: 'crew-test', crew: { name: 'test', namespace: 'crew-test', ready: true, phase: 'Ready' }, channel: 'helm', linked: true } };
    const source = new SourceFitness({ batches, scenarioScripts: (e, ns) => sources.scenarioScripts(e, ns), redeployTarget: async () => deployment });
    const row = (scenario: ScenarioRef): SourceNode => ({ kind: 'declared', entry, item: { label: scenario.name, tooltip: '', icon: 'beaker', line: 0, scenario } });
    await source.runOne(row({ kind: 'suite-script', name: 'pods-in-namespace', owner: 'test-starter', file: path.join(root, 'fitness', 'fitness.yaml') }));
    const posted = cluster.calls.filter((c) => c.method === 'POST').map((c) => c.body as Manifest & { spec: { iterations: number; scripts: { testRef: string }[] } });
    expect(posted[0].metadata.name).toMatch(/^test-pods-in-namespace-\d{8}-\d{6}$/);
    expect(posted[0].metadata.annotations).toEqual({ 'crewforge.kubemoot.ai/single-scenario': 'true' });
    expect([posted[0].kind, posted[0].spec.iterations, posted[0].spec.scripts.map((x) => x.testRef)]).toEqual(['CrewFitnessSuite', 1, ['pods-in-namespace']]);
    expect(opened).toEqual([posted[0].metadata.name]);
    await source.runOne(row({ kind: 'script-file', name: 'weather', file: path.join(root, 'fitness', 'weather.adl') }));
    expect(recorded.info.at(-1)).toMatch(/^A fitness run of test is in progress/);
    cluster.objects.at(-1)!.status = { phase: 'Completed' };
    await source.runOne(row({ kind: 'script-file', name: 'weather', file: path.join(root, 'fitness', 'weather.adl') }));
    expect(opened.at(-1)).toMatch(/^test-weather-/);
    await source.runOne(row({ kind: 'suite-script', name: 'gone', owner: 'nobody', file: '/x' }));
    expect(recorded.errors.at(-1)).toBe('CrewForge: test no longer defines the scenario gone.');
    await source.runOne({ kind: 'message', text: 'x' });
    await source.runOne(undefined);
  });

  it('lists loose scripts in the source\'s fitness folders as scenarios', async () => {
    const root = copyScaffold();
    fs.writeFileSync(path.join(root, 'fitness', 'weather.adl'), '');
    fs.writeFileSync(path.join(root, 'fitness', 'prose.md'), '');
    fs.writeFileSync(path.join(root, 'fitness', 'README.md'), '');
    const fitness = (await service().declarations({ ...entryAt(root), rendered: undefined })).sections.find((s) => s.section === 'fitness')!;
    expect(fitness.items.map((i) => [i.label, i.description, i.scenario?.kind])).toEqual([
      ['pods-in-namespace', 'suite test-starter', 'suite-script'],
      ['coordinator-deployment', 'suite test-starter', 'suite-script'],
      ['refuse-delete', 'suite test-starter', 'suite-script'],
      ['warnings-and-restarts', 'suite test-starter', 'suite-script'],
      ['prose', 'prose script', 'script-file'],
      ['weather', 'ADL script', 'script-file'],
    ]);
    expect(await listScripts(path.join(work, 'missing'))).toEqual([]);
    const withoutScripts = new SourceService({ exec: async () => ({ code: 0, stdout: '', stderr: '' }), readText, readYamlFiles, addedRoots: () => ['/w'], listFiles: async () => ({ charts: [], yamls: [] }) });
    expect(await withoutScripts.scripts(entryAt(root))).toEqual([]);
  });
});

describe('the scenario commands', () => {
  const scenario: ScenarioRef = { kind: 'script-file', name: 'a', file: '/w/fitness/a.adl' };
  const entry = entryAt('/w/test');
  const declared: SourceNode = { kind: 'declared', entry, item: { label: 'a', tooltip: '', icon: 'beaker', line: 0, scenario } };

  it('finds the scenario and source of a node', () => {
    expect(scenarioOf(declared)).toBe(scenario);
    expect(scenarioOf({ kind: 'message', text: 'x' })).toBeUndefined();
    expect(entryOf(declared)).toBe(entry);
    expect(entryOf({ kind: 'message', text: 'x' })).toBeUndefined();
    expect(entryOf()).toBeUndefined();
  });

  it('adds, renames, deletes, and runs from the Fitness nodes, reloading after a file change', async () => {
    const files = { add: vi.fn(async () => '/w/fitness/b.adl' as string | undefined), rename: vi.fn(async () => undefined), delete: vi.fn(async () => undefined) };
    const runScenario = vi.fn(async () => undefined);
    const deployment: DeploymentNode = { kind: 'deployment', entry, deployment: { namespace: 'n', crew: { name: 'test', namespace: 'n', ready: true, phase: 'Ready' }, channel: 'helm', linked: true } };
    const reload = vi.fn(async () => []);
    registerScenarioCommands({ files: files as never, runScenario, reload, guard: async (a) => a() });
    const run = (id: string, node?: SourceNode) => recorded.commands.get(id)!(node) as Promise<void>;
    const fitnessNode: SourceNode = { kind: 'fitness', entry, deployment: deployment.deployment };
    recorded.infoAnswers.push('Open File');
    await run('crewforge.addScenario', fitnessNode);
    await vi.waitFor(() => expect(recorded.executed.map((e) => e.id)).toEqual(['vscode.open']));
    expect(recorded.info.at(-1)).toBe('Added the scenario b to b.adl.');
    recorded.infoAnswers.push('Run Fitness');
    await run('crewforge.addScenario', fitnessNode);
    await vi.waitFor(() => expect(recorded.executed.at(-1)).toMatchObject({ id: 'crewforge.runFitness', args: [fitnessNode] }));
    files.add.mockResolvedValueOnce(undefined);
    await run('crewforge.addScenario', { kind: 'declSection', entry, section: 'fitness', items: [] });
    await run('crewforge.addScenario', { kind: 'message', text: 'x' });
    await run('crewforge.renameScenario', declared);
    await run('crewforge.deleteScenario', declared);
    await run('crewforge.deleteScenario', { kind: 'message', text: 'x' });
    expect(reload).toHaveBeenCalledTimes(4);
    await run('crewforge.runScenario', declared);
    expect(runScenario).toHaveBeenCalledWith(declared);
  });
});
