import { SCHEMA_USE, sourceName, type PromptFile } from './model';
import type { Effective } from './merge';

const inComment = (text: string): string => text.replaceAll('>', '&gt;').replaceAll(/-(?=-)/g, '-\u200B');

/** `, role <role>` for a file written for a role, and nothing for one that names none. */
const roleSuffix = (f: PromptFile): string => (f.role ? `, role ${inComment(f.role)}` : '');

/** The marker above each section of a preview: which file it came from, and in which layer. */
export const sectionMarker = (f: PromptFile): string => `<!-- from ${inComment(f.file)}, ${f.layer} layer${roleSuffix(f)}, ${inComment(sourceName(f))} -->`;

function heading(f: PromptFile, level: string): string {
  const agentOwned = f.layer === 'agent' && f.agent;
  const owner = agentOwned ? `, agent ${f.agent}` : roleSuffix(f);
  const where = `${f.layer} layer${owner}`;
  return `${level} ${f.file} (${where}${f.isDefault ? ', Kubemoot default' : ''})`;
}

const fenced = (f: PromptFile): string => (f.use === SCHEMA_USE ? `\`\`\`json\n${f.body.trimEnd()}\n\`\`\`` : f.body.trimEnd());

/**
 * The preview of an agent's merged prompt, as a read-only markdown document. The system files come first, joined with a blank
 * line as the operator joins them; the files looked up by name follow, and then the modules the operator would leave out.
 * Each section says where it came from. A file's own sections (`<!-- section: name -->` lines) are shown as written.
 */
export function previewOf(effective: Effective, crew: string, notes: string[] = []): string {
  const out = [`# Effective prompt of ${effective.agent} in ${crew}`, '', 'Merged by the operator\'s rules: base, then Moot archetype, then Moot, then crew archetype, then crew, then agent. The operator merges the real prompt; this is what the same rules give from the files and PromptModules CrewForge can read.', ''];
  if (notes.length > 0) out.push('## Archetypes', '', ...notes.map((n) => `- ${n}`), '');
  for (const c of effective.conflicts) out.push(`> Error: ${c}. The operator reports this as an error and builds no prompt for the agent.`, '');
  out.push('## System prompt', '');
  if (effective.system.length === 0) out.push('No system file applies to this agent.', '');
  for (const f of effective.system) out.push(sectionMarker(f), heading(f, '###'), '', f.body.trimEnd(), '');
  out.push('## Files looked up by name', '');
  if (effective.lookups.length === 0) out.push('No turn, tool or schema file applies to this agent.', '');
  for (const f of effective.lookups) out.push(sectionMarker(f), heading(f, '###'), '', `Use: ${f.use}`, '', fenced(f), '');
  if (effective.rejected.length > 0) {
    out.push('## Left out by the operator', '', 'The Agent shows the condition PromptOverrideRejected for these modules, and the rest still merge.', '');
    for (const f of effective.rejected) out.push(`- ${f.file} (${f.layer} layer, ${sourceName(f)}): ${f.error}`);
    out.push('');
  }
  return `${out.join('\n').trimEnd()}\n`;
}
