import { SCHEMA_USE, sourceName, type PromptFile } from './model';
import type { Effective } from './merge';

/** The marker above each section of a preview: which file it came from, and in which layer. */
const inComment = (text: string): string => text.replaceAll('>', '&gt;').replaceAll(/-(?=-)/g, '-\u200B');
export const sectionMarker = (f: PromptFile): string => `<!-- from ${inComment(f.file)}, ${f.layer} layer, ${inComment(sourceName(f))} -->`;

function heading(f: PromptFile, level: string): string {
  const where = f.layer === 'agent' && f.agent ? `${f.layer} layer, agent ${f.agent}` : `${f.layer} layer`;
  return `${level} ${f.file} (${where})`;
}

const fenced = (f: PromptFile): string => (f.use === SCHEMA_USE ? `\`\`\`json\n${f.body.trimEnd()}\n\`\`\`` : f.body.trimEnd());

/**
 * The preview of an agent's merged prompt, as a read-only markdown document. The system files come first, joined with a blank
 * line as the operator joins them; the files looked up by name follow. Each section says where it came from.
 */
export function previewOf(effective: Effective, crew: string): string {
  const out = [`# Effective prompt of ${effective.agent} in ${crew}`, '', 'Merged by the documented layer rules: base, then Moot, then crew, then agent. The operator and the runtime read the real merge; this is what the same rules give from the files and PromptModules CrewForge can see.', ''];
  for (const n of effective.notes) out.push(`> Warning: ${n}`, '');
  out.push('## System prompt', '');
  if (effective.system.length === 0) out.push('No system file applies to this agent.', '');
  for (const f of effective.system) out.push(sectionMarker(f), heading(f, '###'), '', f.body.trimEnd(), '');
  out.push('## Files looked up by name', '');
  if (effective.lookups.length === 0) out.push('No turn, tool or schema file applies to this agent.', '');
  for (const f of effective.lookups) out.push(sectionMarker(f), heading(f, '###'), '', `Use: ${f.use}`, '', fenced(f), '');
  return `${out.join('\n').trimEnd()}\n`;
}
