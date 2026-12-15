import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { dumpYaml, joinDocuments, parseManifests, type YamlFormat } from '../src/source/manifests';

// Property tests on the manifest parser, the one place CrewForge reads text a person or a cluster
// supplies. Each property runs with fast-check's default 100 generated inputs on every test run, and
// shrinks a failure to the smallest input.

const NAME = fc.stringMatching(/^[a-z][a-z0-9-]{0,20}$/);

/** A Kubernetes-shaped object: the three fields the parser requires, plus any JSON under spec. */
const manifest = fc.record({
  apiVersion: fc.constantFrom('kubemoot.ai/v1alpha1', 'v1', 'apps/v1'),
  kind: fc.constantFrom('Crew', 'Agent', 'ConfigMap', 'Deployment'),
  metadata: fc.record({ name: NAME }),
  spec: fc.dictionary(NAME, fc.jsonValue()),
});

/** A valid manifest with a few characters inserted or cut out, which is what a half-typed edit looks like. */
const damagedYaml = fc
  .tuple(manifest, fc.nat(400), fc.nat(40), fc.string({ maxLength: 8 }))
  .map(([m, at, cut, insert]) => {
    const text = dumpYaml(m);
    return text.slice(0, at) + insert + text.slice(at + cut);
  });

const FORMATS: YamlFormat[] = ['yaml', 'kyaml'];

describe('parseManifests properties', () => {
  it.each(FORMATS)('reads back what dumpYaml writes (%s)', (format) => {
    fc.assert(
      fc.property(manifest, (m) => {
        const parsed = parseManifests(dumpYaml(m, format));
        expect(parsed).toHaveLength(1);
        // JSON text compares -0 with 0 and ignores key order the way a person reading the YAML does.
        expect(JSON.parse(JSON.stringify(parsed[0]))).toEqual(JSON.parse(JSON.stringify(m)));
      }),
    );
  });

  it.each(FORMATS)('keeps every document of a stream, in order (%s)', (format) => {
    fc.assert(
      fc.property(fc.array(manifest, { minLength: 1, maxLength: 5 }), (ms) => {
        const text = joinDocuments(
          ms.map((m) => dumpYaml(m, format)),
          format,
        );
        expect(parseManifests(text).map((p) => p.metadata.name)).toEqual(ms.map((m) => m.metadata.name));
      }),
    );
  });

  it('either returns manifests with a kind and a name, or throws a YAML error, for any text', () => {
    fc.assert(
      fc.property(fc.oneof(fc.string(), fc.string({ unit: 'binary' }), fc.string({ unit: 'grapheme' }), damagedYaml), (text) => {
        let parsed;
        try {
          parsed = parseManifests(text);
        } catch (e) {
          expect((e as Error).name).toBe('YAMLException');
          return;
        }
        for (const m of parsed) {
          expect(typeof m.apiVersion).toBe('string');
          expect(typeof m.kind).toBe('string');
          expect(typeof m.metadata.name).toBe('string');
        }
      }),
      { numRuns: 500 },
    );
  });

  it('skips documents that are not objects with a kind and a name', () => {
    fc.assert(
      fc.property(fc.array(fc.jsonValue({ maxDepth: 2 }), { maxLength: 6 }), (docs) => {
        const text = docs.map((d) => dumpYaml(d)).join('---\n');
        for (const m of parseManifests(text)) {
          expect(typeof m.metadata.name).toBe('string');
        }
      }),
    );
  });
});
