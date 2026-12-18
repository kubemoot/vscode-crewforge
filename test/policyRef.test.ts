import { describe, expect, it } from 'vitest';
import { policyNameOf, policyOf, setSchedulingPolicyRef } from '../src/source/policyRef';
import { obj } from './fakeCluster';

const CREW = 'apiVersion: kubemoot.ai/v1alpha1\nkind: Crew\nmetadata:\n  name: lab\nspec:\n  description: d\n';

describe('the crew names its scheduling policy', () => {
  it('indents by two when spec holds only Helm lines, and leaves a Crew whose spec is not a block', () => {
    const helm = 'kind: Crew\nmetadata:\n  name: lab\nspec:\n{{- if .Values.x }}\n{{- end }}\n';
    expect(setSchedulingPolicyRef(helm, 'p')).toContain('spec:\n  schedulingPolicyRef: "p"\n');
    expect(setSchedulingPolicyRef('kind: Crew\nmetadata:\n  name: lab\nspec: {}\n', 'p')).toBeUndefined();
    expect(setSchedulingPolicyRef('kind: Agent\nmetadata:\n  name: a\n', 'p')).toBeUndefined();
  });

  it('reads the name from the Crew, and finds the policy it names among the objects', () => {
    const objects = [obj('Crew', 'lab', 'n', { schedulingPolicyRef: 'shared' }), obj('Crew', 'other', 'n', {}), obj('CrewSchedulingPolicy', 'shared', 'n', {}), obj('CrewSchedulingPolicy', 'unused', 'n', {})];
    expect(policyNameOf(objects, 'lab')).toBe('shared');
    expect(policyOf(objects, 'lab')?.metadata.name).toBe('shared');
    expect(policyNameOf(objects, 'other')).toBeUndefined();
    expect(policyOf(objects, 'other')).toBeUndefined();
    expect(policyNameOf(objects, 'absent')).toBeUndefined();
    expect(policyOf([obj('Crew', 'lab', 'n', { schedulingPolicyRef: 'gone' })], 'lab')).toBeUndefined();
    expect(policyNameOf([obj('Crew', 'lab', 'n', { schedulingPolicyRef: 7 })], 'lab')).toBeUndefined();
  });

  it('adds spec.schedulingPolicyRef first under spec, keeping the rest of the file', () => {
    expect(setSchedulingPolicyRef(CREW, 'lab-scheduling')).toBe(`${CREW.replace('spec:\n', 'spec:\n  schedulingPolicyRef: "lab-scheduling"\n')}`);
    const crlf = setSchedulingPolicyRef(CREW.replaceAll('\n', '\r\n'), 'p');
    expect(crlf).toContain('spec:\r\n  schedulingPolicyRef: "p"\r\n  description: d');
  });

  it('replaces a one-line entry, and leaves a Helm-wrapped or multi-line one to a person', () => {
    const named = CREW.replace('spec:\n', 'spec:\n  schedulingPolicyRef: old # keep me\n');
    expect(setSchedulingPolicyRef(named, 'new')).toBe(CREW.replace('spec:\n', 'spec:\n  schedulingPolicyRef: "new"\n'));
    expect(setSchedulingPolicyRef(CREW.replace('spec:\n', 'spec:\n  schedulingPolicyRef: >\n    long\n'), 'new')).toBeUndefined();
  });

  it('declines a file with no Crew, or a Crew whose spec is not a block', () => {
    expect(setSchedulingPolicyRef('kind: Agent\nmetadata:\n  name: a\n', 'p')).toBeUndefined();
    expect(setSchedulingPolicyRef('apiVersion: kubemoot.ai/v1alpha1\nkind: Crew\nmetadata:\n  name: lab\nspec: {}\n', 'p')).toBeUndefined();
  });

  it('writes into the Crew document of a multi-document file, after a Helm action line', () => {
    const text = `${'apiVersion: kubemoot.ai/v1alpha1\nkind: Agent\nmetadata:\n  name: a\nspec:\n  x: 1\n---\n'}apiVersion: kubemoot.ai/v1alpha1\nkind: Crew\nmetadata:\n  name: lab\nspec:\n  {{- if .Values.x }}\n  description: d\n  {{- end }}\n`;
    const out = setSchedulingPolicyRef(text, 'p') as string;
    expect(out.split('\n')).toContain('  schedulingPolicyRef: "p"');
    expect(out.indexOf('schedulingPolicyRef')).toBeGreaterThan(out.indexOf('kind: Crew'));
    expect(out.startsWith('apiVersion: kubemoot.ai/v1alpha1\nkind: Agent\nmetadata:\n  name: a\nspec:\n  x: 1\n---\n')).toBe(true);
  });
});
