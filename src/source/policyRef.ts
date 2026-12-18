import { specOf } from '../crew/values';
import type { Manifest } from './manifests';
import { blockEnd, editLines, findDocument, findKey, indentOf, isContent, isHelmLine, valueOf } from './yamlLines';

/** The key of a Crew that names its CrewSchedulingPolicy: a policy names no crew, so any number of crews may share one. */
export const POLICY_REF_KEY = 'schedulingPolicyRef';

/** The name of the CrewSchedulingPolicy the crew `crew` names in its spec, or undefined when it names none. */
export function policyNameOf(objects: Manifest[], crew: string): string | undefined {
  const named = specOf(objects.find((m) => m.kind === 'Crew' && m.metadata.name === crew) ?? { apiVersion: '', kind: '', metadata: { name: '' } })[POLICY_REF_KEY];
  return typeof named === 'string' && named !== '' ? named : undefined;
}

/** The CrewSchedulingPolicy of the objects that the crew `crew` names, or undefined when it names none or the source does not declare it. */
export function policyOf(objects: Manifest[], crew: string): Manifest | undefined {
  const name = policyNameOf(objects, crew);
  return name === undefined ? undefined : objects.find((m) => m.kind === 'CrewSchedulingPolicy' && m.metadata.name === name);
}

/** The name as a YAML double-quoted scalar: a JSON string is one. */
const scalar = (name: string): string => JSON.stringify(name);

/**
 * Sets `spec.schedulingPolicyRef` in the text of a file that holds the Crew, line by line so the rest of the file (comments,
 * order, Helm actions) stays as it is. Replaces an existing one-line entry, or adds the key first under `spec`. Undefined when the
 * file has no Crew with a block `spec`, or the entry is not a plain one-line value (left to a person).
 */
export function setSchedulingPolicyRef(text: string, name: string): string | undefined {
  return editLines(text, (lines) => {
    const doc = findDocument(lines, 'Crew');
    if (!doc) return undefined;
    const spec = findKey(lines, doc, 0, 'spec');
    if (spec < 0 || valueOf(lines[spec], 0, 'spec') !== '') return undefined;
    const end = blockEnd(lines, spec, 0, doc.end);
    const indent = firstIndent(lines, spec + 1, end);
    const at = findKey(lines, { start: spec + 1, end }, indent, POLICY_REF_KEY);
    const entry = `${' '.repeat(indent)}${POLICY_REF_KEY}: ${scalar(name)}`;
    if (at < 0) return [...lines.slice(0, spec + 1), entry, ...lines.slice(spec + 1)];
    const value = valueOf(lines[at], indent, POLICY_REF_KEY) ?? '';
    if (/^[|>]/.test(value) || blockEnd(lines, at, indent, end) > at + 1) return undefined;
    return [...lines.slice(0, at), entry, ...lines.slice(at + 1)];
  });
}

/** The indent of the first YAML content line in [start, end), a Helm action line aside; two when there is none. */
function firstIndent(lines: string[], start: number, end: number): number {
  for (let i = start; i < end; i++) if (isContent(lines[i]) && !isHelmLine(lines[i])) return indentOf(lines[i]);
  return 2;
}
