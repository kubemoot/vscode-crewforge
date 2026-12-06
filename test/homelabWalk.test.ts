import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { keepWithCrew } from '../src/create/scaffold';
import { objectButtons, type ObjectView } from '../src/dashboard/objectPage';
import { editMootSpec } from '../src/moot/commands';
import { originOf } from '../src/k8s/moot';
import { runSummary, type FitnessRun } from '../src/fitness/fitness';
import { inCrewForgeWords } from '../src/text';
import { resetFake } from './vscodeFake';

beforeEach(resetFake);

describe('a fitness run page', () => {
  const target = { kind: 'CrewFitnessSuite', name: 'run-1', namespace: 'team-a' } as ObjectView['target'];

  it('says a run is made by Run Fitness, not that no source declares it, and keeps the plain reason for other objects', () => {
    const run = objectButtons({ target } as ObjectView).find((b) => b.disabled)?.disabled;
    expect(run).toContain('A fitness run is made when Run Fitness starts it');
    const other = objectButtons({ target: { ...target, kind: 'Agent' } } as ObjectView).find((b) => b.disabled)?.disabled;
    expect(other).toBe('No source file declares this object.');
  });

  it('gives a running run a status with its iterations', () => {
    const base = { kind: 'CrewFitnessSuite', name: 'r', crew: 'c', createdAt: '', assertions: [] } as unknown as FitnessRun;
    expect(runSummary({ ...base, phase: 'Running', iterationsTotal: 3, iterationsCompleted: 1 })).toBe('Running · 1 of 3 iterations');
    expect(runSummary({ ...base, phase: '', iterationsTotal: 2 })).toBe('Running · 0 of 2 iterations');
    expect(runSummary({ ...base, phase: '' })).toBe('Pending');
  });
});

describe('the Edit Moot anonymous access line', () => {
  const now = { pattern: '', issuer: '', audience: '', hashKey: '' };
  const reason = (origin?: 'git' | 'crewforge') => (editMootSpec('m', 'lab', now, { origin }).fields.find((f) => f.key === 'anonymous') as { reason: string }).reason;

  it('says where anonymous access is set from where the Moot came from', () => {
    expect(reason('git')).toContain('manifest in git');
    expect(reason('crewforge')).toContain('CrewForge made this Moot');
    expect(reason('crewforge')).not.toContain('in git');
    expect(reason()).not.toContain('in git');
  });

  it('reads the origin from who applied the Moot', () => {
    const by = (...managers: string[]) => originOf({ metadata: { managedFields: managers.map((manager) => ({ manager })) } });
    expect(by('kustomize-controller')).toBe('git');
    expect(by('helm-controller', 'crewforge')).toBe('git');
    expect(by('crewforge')).toBe('crewforge');
    expect(by('kubectl')).toBeUndefined();
    expect(originOf({})).toBeUndefined();
  });
});

describe('a Moot manifest kmctl leaves beside a new crew', () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'walk-'));
    fs.mkdirSync(path.join(dir, 'demo'));
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('moves into the crew folder when the scaffold made it, so Delete Files removes it, and stays when it was there before', () => {
    const stray = path.join(dir, 'demo-moot.yaml');
    fs.writeFileSync(stray, 'kind: Moot\n');
    keepWithCrew(stray, false, path.join(dir, 'demo'));
    expect(fs.existsSync(stray)).toBe(false);
    expect(fs.existsSync(path.join(dir, 'demo', 'demo-moot.yaml'))).toBe(true);
    fs.writeFileSync(stray, 'mine\n');
    keepWithCrew(stray, true, path.join(dir, 'demo'));
    expect(fs.readFileSync(stray, 'utf8')).toBe('mine\n');
    fs.rmSync(stray);
    expect(() => keepWithCrew(stray, false, path.join(dir, 'demo'))).not.toThrow();
  });
});

describe('the operator words', () => {
  it('name the Add Agent button where the operator names the kmctl command', () => {
    expect(inCrewForgeWords('The crew has no agents. Add agents with `kmctl agent add`.')).toBe('The crew has no agents. Add agents with Add Agent (in More).');
    expect(inCrewForgeWords('Ready')).toBe('Ready');
  });
});
