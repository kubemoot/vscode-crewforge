import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';

const SUITE = path.join(__dirname, 'integration', 'suite');
const TDD = /^\s*(suite|test|setup|teardown|suiteSetup|suiteTeardown)(\.\w+)?\(/m;

/** The integration runner configures mocha's BDD interface, so the TDD globals do not exist there. */
describe('the integration tests', () => {
  const files = fs.readdirSync(SUITE).filter((f) => f.endsWith('.it.ts'));

  it('finds the integration test files', () => {
    expect(files.length).toBeGreaterThan(0);
  });

  it.each(files)('%s uses describe and it, never the TDD globals', (file) => {
    expect(fs.readFileSync(path.join(SUITE, file), 'utf8')).not.toMatch(TDD);
  });

  it('the pattern catches a TDD file', () => {
    expect(TDD.test("suite('x', () => {\n  test('y', () => {});\n});")).toBe(true);
    expect(TDD.test("describe('x', () => {\n  it('y', () => {});\n});")).toBe(false);
  });
});
