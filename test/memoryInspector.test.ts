import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { editProblem, IMPORT_LIMIT_BYTES, MemoryDashboard, readExport, exportFileName } from '../src/dashboard/memoryDashboard';
import type { FormAnswers, FormSpec } from '../src/create/formPage';
import { exportSummary, factArg, factOf, filterChoices, filterFacts, mayChange, protocolProblem, unchangeable } from '../src/memory/inspect';
import type { MemoryConnection } from '../src/memory/connect';
import { parseExport } from '../src/memory/ompi';
import { MemoryError, type MemoryChange, type MemoryRead, type MemoryScope } from '../src/memory/relay';
import { buildZip } from './zipBuilder';
import { recorded, resetFake, Uri } from './vscodeFake';

const zip = fs.readFileSync(path.join(__dirname, 'fixtures', 'memory-export.zip'));
const read: MemoryRead = { zip, parsed: parseExport(zip) };
const facts = read.parsed.facts;
const crew = { name: 'demo', namespace: 'crew-demo', ready: true, phase: 'Ready' } as never;

const manifest = (version: string) => JSON.stringify({ protocol_version: version, exported_at: '2026-11-20T12:00:00Z' });
const memory = (topic: string, key: string) => JSON.stringify({ body: 'x', 'x-kubemoot': { topic, key } });
const exportZip = (version = '0.6') => buildZip({ 'manifest.json': manifest(version), 'memories/a.json': memory('t1', 'k1'), 'memories/b.json': memory('t1', 'k2'), 'memories/c.json': memory('t2', 'k3') });

describe('the fact helpers of the memory inspector', () => {
  it('filters by text anywhere in the fact, by topic and by agent, and groups what matches', () => {
    expect(filterFacts(facts, { search: '', topic: '', agent: '' }).map((g) => [g.topic, g.facts.length])).toEqual([['cluster', 2], ['preferences', 1]]);
    expect(filterFacts(facts, { search: 'METRIC', topic: '', agent: '' })[0].facts[0].key).toBe('units');
    expect(filterFacts(facts, { search: 'scheduler', topic: '', agent: '' })[0].facts[0].key).toBe('gpu');
    expect(filterFacts(facts, { search: '', topic: 'cluster', agent: 'coordinator' })[0].facts.map((f) => f.key)).toEqual(['node-count']);
    expect(filterFacts(facts, { search: 'zzz', topic: '', agent: '' })).toEqual([]);
  });

  it('lists the topics and the agents to choose from, leaving out an unknown writer', () => {
    expect(filterChoices(facts)).toEqual({ topics: ['cluster', 'preferences'], agents: ['coordinator', 'scheduler'] });
  });

  it('names a fact in a button and finds it again, and refuses an argument that names none', () => {
    expect(factOf(factArg(facts[1]), facts)).toBe(facts[1]);
    expect(factOf('not json', facts)).toBeUndefined();
    expect(factOf(undefined, facts)).toBeUndefined();
    expect(factOf(JSON.stringify(['x', 'y']), facts)).toBeUndefined();
  });

  it('says a topic or key the operator would refuse cannot be changed', () => {
    expect(unchangeable(facts[0])).toBeUndefined();
    expect(unchangeable({ ...facts[0], key: 'has space' })).toMatch(/not one the operator can change/);
    expect(unchangeable({ ...facts[0], topic: '' })).toBeDefined();
  });

  it('accepts the protocol version it imports, and says what it imports when the version is another or missing', () => {
    expect(protocolProblem('0.6')).toBeUndefined();
    expect(protocolProblem('0.6.1')).toBeUndefined();
    expect(protocolProblem('0.7')).toBe('The export is in version 0.7 of the memory export format; CrewForge imports version 0.6.');
    expect(protocolProblem('1.0')).toMatch(/version 1.0 of the memory export format/);
    expect(protocolProblem('')).toMatch(/names no format version/);
  });

  it('summarizes an export by its facts and topics', () => {
    expect(exportSummary(read.parsed)).toBe('3 facts in cluster (2), preferences (1)');
    expect(exportSummary({ ...read.parsed, facts: [facts[0]] })).toBe('1 fact in cluster (1)');
    expect(exportSummary({ ...read.parsed, facts: [] })).toBe('0 facts');
  });

  it('asks the cluster whether the account may update the crew, or the Moot for the Moot memory, and says nothing when it does not answer', async () => {
    const sent: unknown[] = [];
    const answer = (allowed: unknown) => ({ request: async (_m: string, _p: string, body: unknown) => (sent.push(body), JSON.stringify({ status: { allowed } })) }) as never;
    expect(await mayChange(answer(true), 'ns', 'demo', 'crew')).toBe(true);
    expect(await mayChange(answer(false), 'ns', 'demo', 'moot', 'lab')).toBe(false);
    expect(await mayChange(answer(true), 'ns', 'demo', 'moot')).toBeUndefined();
    expect(await mayChange(answer('maybe'), 'ns', 'demo', 'crew')).toBeUndefined();
    expect(sent.map((s) => (s as { spec: { resourceAttributes: object } }).spec.resourceAttributes)).toEqual([
      { namespace: 'ns', verb: 'update', group: 'kubemoot.ai', resource: 'crews', name: 'demo' },
      { verb: 'update', group: 'kubemoot.ai', resource: 'moots', name: 'lab' },
      { namespace: 'ns', verb: 'update', group: 'kubemoot.ai', resource: 'crews', name: 'demo' },
    ]);
    expect(await mayChange({ request: async () => Promise.reject(new Error('no')) } as never, 'ns', 'demo', 'crew')).toBeUndefined();
    expect(await mayChange({ request: async () => 'not json' } as never, 'ns', 'demo', 'crew')).toBeUndefined();
  });
});

describe('the memory inspector page', () => {
  let dir: string;
  let changes: { scope: MemoryScope; change: MemoryChange }[];
  let reads: MemoryScope[];
  let failure: Error | undefined;
  let allowed: boolean | undefined;
  let importAnswer: string;
  let moved = false;
  let forms: FormSpec[];
  let formAnswer: (spec: FormSpec) => FormAnswers | undefined;
  const applied: (string | undefined)[] = [];

  const connect = (): MemoryConnection => ({
    context: moved ? 'other' : 'lab',
    config: {} as never,
    client: { request: async () => JSON.stringify({ status: allowed === undefined ? {} : { allowed } }) } as never,
    operatorNamespace: 'kubemoot',
    relay: {
      read: async (_ns: string, _crew: string, scope: MemoryScope) => {
        reads.push(scope);
        return read;
      },
      change: async (_ns: string, _crew: string, scope: MemoryScope, change: MemoryChange) => {
        if (failure) throw failure;
        changes.push({ scope, change });
        return change.kind === 'import' ? importAnswer : '';
      },
    } as never,
  });
  const page = (scope: MemoryScope = 'crew') =>
    new MemoryDashboard(crew, connect, scope, { mootName: 'lab', askForm: async (spec) => {
        forms.push(spec);
        const answers = formAnswer(spec);
        // As the form page does: Save runs apply with the answers, and a problem it answers keeps the form open.
        if (answers && spec.apply) applied.push(await spec.apply(answers));
        return answers;
      } });
  const field = (name: string, value: string) => JSON.stringify({ field: name, value });

  beforeEach(() => {
    resetFake();
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crewforge-inspect-'));
    changes = [];
    reads = [];
    forms = [];
    applied.length = 0;
    failure = undefined;
    moved = false;
    allowed = true;
    importAnswer = JSON.stringify({ counts: { accepted: 2, merged: 1, replaced: 0, refused: 0, tombstones: 0 }, results: [] });
    formAnswer = () => undefined;
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('lists the facts by topic with their count, the filters, and Copy, Edit and Delete on each, and shows progress while it reads', async () => {
    const p = page();
    const html = await p.render();
    expect(recorded.progressTitles).toEqual(['Reading the memory of demo...']);
    expect(html).toContain('3 facts');
    expect(html).toContain('cluster (2)');
    for (const action of ['copyFact', 'editFact', 'deleteFact', 'topic', 'agent', 'importZip', 'clearAll', 'exportZip']) expect(html).toContain(`data-action="${action}"`);
    expect(html).toContain('data-field="search"');
    expect(html).toContain('<option value="coordinator">coordinator</option>');
    expect(html).not.toContain('Your account cannot change');
    await p.render();
    expect(reads).toEqual(['crew']);
  });

  it('narrows the list as the person types and picks, without asking the operator again, and says when nothing matches', async () => {
    const p = page();
    await p.render();
    await p.actions.field(field('search', 'metric'));
    const typed = await p.render();
    expect(typed).toContain('1 of 3 facts');
    expect(typed).toContain('value="metric"');
    expect(typed).not.toContain('Two GPU workers');
    await p.actions.field(field('search', ''));
    await p.actions.topic('cluster');
    await p.actions.agent('scheduler');
    const picked = await p.render();
    expect(picked).toContain('1 of 3 facts');
    expect(picked).toContain('<option value="cluster" selected>');
    await p.actions.field(field('search', 'zzz'));
    expect(await p.render()).toContain('No fact matches the search and filters.');
    await p.actions.field('not json');
    await p.actions.field(field('other', 'x'));
    await p.actions.topic();
    await p.actions.agent();
    await p.actions.field(field('search', ''));
    expect(await p.render()).toContain('3 facts');
    expect(reads).toEqual(['crew']);
  });

  it('explains an empty memory in a sentence, for a crew and for a Moot', async () => {
    const empty = { ...read, parsed: { ...read.parsed, facts: [] } };
    const connectEmpty = (): MemoryConnection => ({ ...connect(), relay: { read: async () => empty } as never });
    expect(await new MemoryDashboard(crew, connectEmpty).render()).toContain('This crew keeps this memory between discussions');
    const html = await new MemoryDashboard(crew, connectEmpty, 'moot', { mootName: 'lab' }).render();
    expect(html).toContain('The crews of this Moot share this memory');
    expect(html).toMatch(/data-action="clearAll"[^>]*disabled/);
  });

  it('shows a fact with no known time or writer as unknown, and a fact with no thread without a tooltip', async () => {
    const bare = { ...read, parsed: { ...read.parsed, facts: [{ topic: 'a', key: 'b', value: 'c', learnedBy: '', learnedAt: '', thread: '' }, { ...facts[0], thread: '' }] } };
    const html = await new MemoryDashboard(crew, () => ({ ...connect(), relay: { read: async () => bare } as never })).render();
    expect(html.match(/<span class="muted">unknown<\/span>/g)).toHaveLength(2);
    expect(html).not.toContain('Learned in the Moot');
  });

  it('copies the text of a fact to the clipboard', async () => {
    const p = page();
    await p.render();
    await p.actions.copyFact(factArg(facts[1]));
    await p.actions.copyFact('nothing');
    expect(recorded.clipboard).toEqual(['Two GPU workers']);
    expect(recorded.said.at(-1)).toBe('Copied the text of the fact cluster/gpu.');
  });

  it('edits a fact on a form, confirms it naming the crew, and writes it', async () => {
    const p = page();
    await p.render();
    formAnswer = () => ({ text: 'Three GPU workers\n' });
    recorded.warningAnswers.push('Change');
    await p.actions.editFact(factArg(facts[1]));
    expect(forms[0]).toMatchObject({ title: 'Edit cluster/gpu', submit: 'Save' });
    expect(forms[0].fields[0]).toMatchObject({ type: 'area', value: 'Two GPU workers' });
    expect(forms[0].validate?.({ text: 'Two GPU workers' })).toBe('Change the text first.');
    expect(forms[0].validate?.({ text: 'New' })).toBeUndefined();
    expect(recorded.warnings).toEqual(['Change the fact cluster/gpu of crew demo?']);
    expect(applied).toEqual([undefined]);
    expect(changes).toEqual([{ scope: 'crew', change: { kind: 'put', mode: 'edit', topic: 'cluster', key: 'gpu', text: 'Three GPU workers' } }]);
    expect(recorded.said.at(-1)).toBe('Changed the fact cluster/gpu of crew demo.');
    await p.render();
    expect(reads).toEqual(['crew', 'crew']);
  });

  it('writes nothing when the form is cancelled or the confirmation is declined, or the fact is not one that can change', async () => {
    const p = page();
    await p.render();
    await p.actions.editFact(factArg(facts[1]));
    formAnswer = () => ({ text: 'changed' });
    await p.actions.editFact(factArg(facts[1]));
    await p.actions.editFact('nothing');
    await new MemoryDashboard(crew, connect).actions.editFact(factArg(facts[1]));
    expect(changes).toEqual([]);
    expect(recorded.warnings).toEqual(['Change the fact cluster/gpu of crew demo?']);
    // The declined confirmation keeps the form open with its text: the form is told a problem, not that it worked.
    expect(applied.at(-1)).toMatch(/Nothing was changed/);
  });

  it('deletes a fact only after a confirmation that names the crew, and says a refusal in plain words', async () => {
    const p = page();
    await p.render();
    await p.actions.deleteFact(factArg(facts[0]));
    expect(changes).toEqual([]);
    recorded.warningAnswers.push('Delete');
    await p.actions.deleteFact(factArg(facts[0]));
    expect(recorded.warnings.at(-1)).toBe('Delete the fact cluster/node-count from crew demo?');
    expect(recorded.warningDetails.at(-1)).toBe('The deletion is permanent. Importing an export does not bring a deleted fact back.');
    expect(recorded.warningDetails.at(-1)).not.toMatch(/Export the memory first|keep a copy/);
    expect(changes).toEqual([{ scope: 'crew', change: { kind: 'delete', topic: 'cluster', key: 'node-count' } }]);
    failure = new MemoryError('To delete the fact you need update on the Crew demo in crew-demo.');
    recorded.warningAnswers.push('Delete');
    await p.actions.deleteFact(factArg(facts[0]));
    expect(recorded.errors.at(-1)).toBe('CrewForge: To delete the fact you need update on the Crew demo in crew-demo.');
    await p.actions.deleteFact('nothing');
  });

  it('clears all only when the name of the crew is typed on the page itself, naming the Moot for its own memory', async () => {
    const type = (p: MemoryDashboard, value: string) => p.actions.field(JSON.stringify({ field: 'clearName', value }));
    const p = page();
    await p.render();
    expect(await p.render()).not.toContain('f-clear');
    await p.actions.clearAll();
    const open = await p.render();
    expect(open).toContain('Type demo to confirm');
    expect(open).toMatch(/data-action="clearConfirm"[^>]*disabled/);
    expect(recorded.inputTitles).toEqual([]);
    await type(p, 'wrong');
    await p.actions.clearConfirm();
    expect(changes).toEqual([]);
    await type(p, 'demo');
    expect(await p.render()).not.toMatch(/data-action="clearConfirm"[^>]*disabled/);
    await p.actions.clearConfirm();
    expect(changes).toEqual([{ scope: 'crew', change: { kind: 'clear' } }]);
    expect(await p.render()).not.toContain('f-clear');
    await p.actions.clearAll();
    await p.actions.clearCancel();
    expect(await p.render()).not.toContain('f-clear');
    const moot = page('moot');
    await moot.render();
    await moot.actions.clearAll();
    await type(moot, 'lab');
    await moot.actions.clearConfirm();
    expect(changes.at(-1)).toEqual({ scope: 'moot', change: { kind: 'clear' } });
    expect(recorded.said.at(-1)).toBe('Cleared the memory of the Moot lab, which every crew in it shares.');
    expect(await moot.render()).toContain('lab Moot memory');
    expect(moot.title()).toBe('lab Moot memory');
    expect(reads).toContain('moot');
  });

  it('adds a fact from a form: refuses a bad name, an empty text and a fact that exists, and writes a new one', async () => {
    const p = page();
    await p.render();
    formAnswer = () => undefined;
    await p.actions.addFact();
    expect(changes).toEqual([]);
    const spec = forms.at(-1)!;
    expect(spec.title).toBe('Add a fact to demo');
    const check = (key: string, v: string) => (spec.fields.find((f) => f.key === key) as { check: (v: string) => string | undefined }).check(v);
    expect(check('topic', 'bad topic')).toMatch(/letters, digits/);
    expect(check('key', 'ok.key')).toBeUndefined();
    expect(check('text', ' ')).toMatch(/empty/);
    expect(spec.validate?.({ topic: facts[1].topic, key: facts[1].key, text: 'x' })).toMatch(/already hold a fact/);
    formAnswer = () => ({ topic: 'new-topic', key: 'k1', text: 'hello\n' });
    await p.actions.addFact();
    expect(changes.at(-1)).toEqual({ scope: 'crew', change: { kind: 'put', mode: 'add', topic: 'new-topic', key: 'k1', text: 'hello' } });
    expect(recorded.said.at(-1)).toContain('Added the fact new-topic/k1');
  });

  it('greys Import, Clear All, Edit and Delete with the reason when the cluster says the account may not change memory', async () => {
    allowed = false;
    const p = page();
    const html = await p.render();
    expect(html).toContain('Your account cannot change this memory: it needs update on the Crew demo in crew-demo.');
    expect(html).toMatch(/data-action="importZip"[^>]*disabled/);
    expect(html).toMatch(/data-action="clearAll"[^>]*disabled/);
    expect(html).toMatch(/data-action="editFact"[^>]*disabled/);
    expect(html).toMatch(/data-action="deleteFact"[^>]*disabled/);
    expect(html).toMatch(/data-action="copyFact"[^>]*title="Copy the fact/);
    formAnswer = () => ({ text: 'x' });
    await p.actions.editFact(factArg(facts[1]));
    await p.actions.deleteFact(factArg(facts[1]));
    await p.actions.clearAll();
    await p.actions.addFact();
    await p.actions.importZip();
    expect(changes).toEqual([]);
    expect(forms).toEqual([]);
    const moot = page('moot');
    expect(await moot.render()).toContain('it needs update on the Moot lab.');
  });

  it('does not grey a button when the cluster does not answer, and greys one fact the operator cannot name', async () => {
    allowed = undefined;
    const odd = { ...read, parsed: { ...read.parsed, facts: [{ ...facts[0], key: 'has space' }] } };
    const html = await new MemoryDashboard(crew, () => ({ ...connect(), relay: { read: async () => odd } as never })).render();
    expect(html).toMatch(/data-action="importZip"[^>]*title/);
    expect(html).toMatch(/data-action="editFact"[^>]*title="Edit is off: its topic or key is not one the operator can change"[^>]*disabled/);
    const p = new MemoryDashboard(crew, () => ({ ...connect(), relay: { read: async () => odd, change: async () => 'x' } as never }), 'crew', { askForm: async () => ({ text: 'x' }) });
    await p.render();
    await p.actions.deleteFact(factArg(odd.parsed.facts[0]));
    expect(recorded.warnings).toEqual([]);
  });

  describe('Import', () => {
    const pick = (file: string) => (recorded.openDialog = [Uri.file(file)]);
    const put = (name: string, bytes: Buffer) => {
      const file = path.join(dir, name);
      fs.writeFileSync(file, bytes);
      return file;
    };

    it('shows the facts, topics and protocol version, asks naming the crew, sends it, and says what was added', async () => {
      const file = put('mem.zip', exportZip());
      pick(file);
      recorded.warningAnswers.push('Import');
      await page().actions.importZip();
      expect(recorded.warnings).toEqual(['Import mem.zip into crew demo?']);
      expect(recorded.warningDetails[0]).toContain('3 facts in t1 (2), t2 (1). Memory export version 0.6.');
      expect(changes).toHaveLength(1);
      expect(changes[0].scope).toBe('crew');
      expect(changes[0].change).toMatchObject({ kind: 'import', dryRun: false });
      expect((changes[0].change as { zip: Buffer }).zip.equals(fs.readFileSync(file))).toBe(true);
      expect(recorded.said.at(-1)).toBe('Imported into crew demo: 2 facts added, 1 merged, 0 replaced, 0 refused.');
    });

    it('imports into the Moot memory under the name of the Moot, and warns of the refusals with their reasons', async () => {
      pick(put('mem.zip', exportZip()));
      recorded.warningAnswers.push('Import');
      importAnswer = JSON.stringify({ counts: { accepted: 1, refused: 2 }, results: [{ status: 'refused', identifier: 'a', reason: 'holds a credential' }, { status: 'refused', identifier: 'b', reason: 'holds a credential' }] });
      await page('moot').actions.importZip();
      expect(recorded.warnings[0]).toBe('Import mem.zip into the Moot lab, which every crew in it shares?');
      expect(changes[0].scope).toBe('moot');
      expect(recorded.warnings[1]).toBe('CrewForge: the operator refused 2 facts. Reasons: holds a credential.');
      expect(recorded.said.at(-1)).toContain('1 fact added');
    });

    it('sends nothing when the confirmation is declined or no file is picked', async () => {
      const p = page();
      pick(put('mem.zip', exportZip()));
      await p.actions.importZip();
      recorded.openDialog = undefined;
      await p.actions.importZip();
      expect(changes).toEqual([]);
      expect(recorded.errors).toEqual([]);
    });

    it('refuses a zip that is not a memory export, an unsupported protocol version, a file that is not a zip, and one too large, sending nothing', async () => {
      const p = page();
      pick(put('other.zip', buildZip({ 'readme.txt': 'hello' })));
      await p.actions.importZip();
      pick(put('new.zip', exportZip('0.7')));
      await p.actions.importZip();
      pick(put('plain.zip', Buffer.from('not a zip at all')));
      await p.actions.importZip();
      pick(path.join(dir, 'missing.zip'));
      await p.actions.importZip();
      expect(recorded.errors).toEqual([
        expect.stringMatching(/^CrewForge: other\.zip is not a memory export: .*manifest\.json/),
        'CrewForge: new.zip: The export is in version 0.7 of the memory export format; CrewForge imports version 0.6.',
        expect.stringMatching(/^CrewForge: plain\.zip is not a memory export: .*not a zip/),
        expect.stringMatching(/^CrewForge: missing\.zip could not be read/),
      ]);
      expect(changes).toEqual([]);
      expect(recorded.warnings).toEqual([]);
    });

    it('says a file larger than the operator takes is too large, before reading it', () => {
      const big = path.join(dir, 'big.zip');
      fs.closeSync(fs.openSync(big, 'w'));
      fs.truncateSync(big, IMPORT_LIMIT_BYTES + 1);
      expect(readExport(big)).toBe('big.zip is larger than the 16 MiB the operator takes in one import.');
    });

    it('says what the operator refused or an answer it cannot read, and reads the memory again either way', async () => {
      const p = page();
      await p.render();
      pick(put('mem.zip', exportZip()));
      recorded.warningAnswers.push('Import');
      failure = new MemoryError('To import the memory you need update on the Crew demo in crew-demo.');
      await p.actions.importZip();
      expect(recorded.errors.at(-1)).toBe('CrewForge: To import the memory you need update on the Crew demo in crew-demo.');
      failure = undefined;
      importAnswer = '<html>';
      recorded.warningAnswers.push('Import');
      await p.actions.importZip();
      expect(recorded.errors.at(-1)).toContain('not readable');
      await p.render();
      expect(reads).toEqual(['crew', 'crew']);
    });
  });

  it('names the export file for the crew or the Moot, and says whose memory was saved', async () => {
    expect(exportFileName('lab')).toBe('lab-memory-ompi.zip');
    const p = page('moot');
    await p.render();
    recorded.openDialog = [Uri.file(dir)];
    await p.actions.exportZip();
    expect(fs.readdirSync(dir)).toEqual(['lab-memory-ompi.zip']);
    expect(recorded.said.at(-1)).toContain('Saved the memory export of the Moot lab, which every crew in it shares to');
  });

  it('shows short agent names, and decides read-only again when the context moves', async () => {
    const p = page();
    const original = facts[1].learnedBy;
    facts[1].learnedBy = 'demo-coordinator';
    const html = await p.render();
    facts[1].learnedBy = original;
    expect(html).toContain('title="demo-coordinator"');
    expect(html).toContain('<option value="demo-coordinator">coordinator</option>');
    changes = [];
    allowed = false;
    expect(await p.render()).not.toContain('Your account cannot change this memory');
    moved = true;
    expect(await p.render()).toContain('Your account cannot change this memory');
  });

  it('keeps what it read when the connection cannot be made again', async () => {
    let broken = false;
    const p = new MemoryDashboard(crew, () => {
      if (broken) throw new Error('no kubeconfig');
      return connect();
    }, 'crew', { mootName: 'lab' });
    await p.render();
    broken = true;
    expect(await p.render()).toContain('3 facts');
  });

  it('shows no token from an operator word or a failure, in the banner or in a notification', async () => {
    const leaky = new MemoryError('refused: Authorization: Bearer abc.def and token=hunter2');
    const html = await new MemoryDashboard(crew, () => ({ ...connect(), relay: { read: async () => Promise.reject(leaky) } as never })).render();
    expect(html).not.toContain('hunter2');
    expect(html).toContain('[redacted]');
    const p = page();
    await p.render();
    failure = new MemoryError('no: token=hunter2');
    recorded.warningAnswers.push('Delete');
    await p.actions.deleteFact(factArg(facts[0]));
    expect(recorded.errors.at(-1)).toBe('CrewForge: no: token=[redacted]');
  });

  it('says which crew read the Moot memory when that crew is refused', async () => {
    const refused = new MemoryError('Reading the memory needs get on the Crew demo.', 403);
    const moot = new MemoryDashboard(crew, () => ({ ...connect(), relay: { read: async () => Promise.reject(refused) } as never }), 'moot', { mootName: 'lab' });
    expect(await moot.render()).toContain("The Moot&#39;s memory is read through crew demo.");
    const crewPage = new MemoryDashboard(crew, () => ({ ...connect(), relay: { read: async () => Promise.reject(refused) } as never }));
    expect(await crewPage.render()).not.toContain('read through crew');
    const other = new MemoryDashboard(crew, () => ({ ...connect(), relay: { read: async () => Promise.reject(new MemoryError('down', 503)) } as never }), 'moot', { mootName: 'lab' });
    expect(await other.render()).not.toContain('read through crew');
  });

  it('puts every destructive action behind the read-only check and a confirmation, and sends nothing before the person says yes', async () => {
    const destructive: [string, (p: MemoryDashboard) => Promise<unknown>, () => void][] = [
      ['editFact', (p) => p.actions.editFact(factArg(facts[1])), () => (formAnswer = () => ({ text: 'new text' }))],
      ['deleteFact', (p) => p.actions.deleteFact(factArg(facts[1])), () => undefined],
      ['clearAll', (p) => p.actions.clearAll(), () => recorded.inputs.push('nope')],
      ['importZip', (p) => p.actions.importZip(), () => (recorded.openDialog = [Uri.file(path.join(dir, 'mem.zip'))])],
    ];
    fs.writeFileSync(path.join(dir, 'mem.zip'), exportZip());
    for (const [name, press, prepare] of destructive) {
      recorded.warnings = [];
      allowed = false;
      const readOnly = page();
      await readOnly.render();
      prepare();
      await press(readOnly);
      expect(changes, `${name} read-only`).toEqual([]);
      expect(recorded.warnings, `${name} read-only asks nothing`).toEqual([]);
      allowed = true;
      const open = page();
      await open.render();
      prepare();
      await press(open);
      expect(changes, `${name} unconfirmed`).toEqual([]);
    }
  });

  it('checks the new text of a fact', () => {
    expect(editProblem('  ', 'a')).toBe('The text is empty.');
    expect(editProblem('a', 'a')).toBe('Change the text first.');
    expect(editProblem('x'.repeat(61 * 1024), 'a')).toMatch(/too long/);
    expect(editProblem('b', 'a')).toBeUndefined();
  });

});

describe('memory page extras', () => {
  it('names the Moot in the Refresh tooltip of a Moot, and clears the filters when none match', async () => {
    const { renderMemoryPage } = await import('../src/dashboard/memoryPage');
    const parsed = { manifest: { protocolVersion: '0.6', exportedAt: '', skipped: 0 }, facts: [{ topic: 't', key: 'k', value: 'v', learnedBy: 'a', learnedAt: '', thread: '' }] } as never;
    const base = { crew: 'demo', title: 'demo', namespace: 'n', context: 'lab', parsed };
    expect(renderMemoryPage({ ...base, scope: 'moot' })).toContain('Read the Moot memory again');
    expect(renderMemoryPage({ ...base, scope: 'crew' })).toContain('Read the crew memory again');
    const none = renderMemoryPage({ ...base, filter: { search: 'zzz', topic: '', agent: '' } });
    expect(none).toContain('data-action="clearFilters"');
    const p = new MemoryDashboard({ name: 'demo', namespace: 'crew-demo', ready: true, phase: 'Ready' } as never, () => { throw new Error('unused'); });
    await p.actions.field(JSON.stringify({ field: 'search', value: 'zzz' }));
    await p.actions.clearFilters();
    expect((p as never as { filter: unknown }).filter).toEqual({ search: '', topic: '', agent: '' });
  });
});
