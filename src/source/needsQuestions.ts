import type { FormAnswers, FormSpec } from '../create/formPage';
import { ABILITY_TIPS } from '../definitions';
import { ABILITIES, isSize, SIZES } from '../crew/sizes';
import { splitList } from '../crew/values';
import type { Manifest } from './manifests';
import { describeNeeds, needsOf, phasesOf, ruleFor, type PhaseNeeds } from './schedulingNeeds';

/** A phase and the needs to state for it. */
export interface NeedsAnswer {
  phase: string;
  needs: PhaseNeeds;
}

/** Answers given instead of asking, as a script or a test does: the same words the questions take. */
export interface NeedsPreset {
  phase: string;
  capabilities: string | string[];
  /** small, medium, large, or empty for no size preference. */
  size: string;
  preferFaster: string;
}

const TOKEN = /^[A-Za-z0-9][\w./-]*$/;
const PHASE = /^[a-z][a-z0-9-]*$/;

/** Why a phase name is not one, or undefined. */
export const phaseProblem = (v: string): string | undefined => (PHASE.test(v.trim()) ? undefined : 'A phase is lowercase letters, digits, and hyphens, starting with a letter.');

/** Why a preferFaster answer is not one, or undefined. */
export const fasterProblem = (v: string): string | undefined => (/^\d{1,3}$/.test(v.trim()) && Number(v) <= 100 ? undefined : 'Prefer faster models is a whole number from 0 to 100; 0 turns it off.');

/** The needs a preset states, or why it cannot be taken. */
export function presetNeeds(preset: NeedsPreset): NeedsAnswer | { problem: string } {
  const capabilities = Array.isArray(preset.capabilities) ? preset.capabilities : splitList(preset.capabilities);
  const bad = capabilities.find((c) => !TOKEN.test(c));
  const problem =
    phaseProblem(preset.phase) ??
    (bad === undefined ? undefined : `"${bad}" is not an ability.`) ??
    (preset.size === '' || isSize(preset.size) ? undefined : `"${preset.size}" is not a size: small, medium, large, or empty.`) ??
    fasterProblem(preset.preferFaster);
  if (problem) return { problem };
  return { phase: preset.phase.trim(), needs: { capabilities, size: isSize(preset.size) ? preset.size : undefined, preferFaster: Number(preset.preferFaster) } };
}

/** One plain sentence on each phase the default archetype schedules models for. */
const PHASE_HELP: Record<string, string> = {
  mulling: 'Each specialist thinks the question over by itself.',
  triage: 'The coordinator quickly sorts the question before the specialists start.',
};

/** The form that asks for one phase's needs: the phase (one of the policy's, or another typed), the abilities, the size, and preferFaster; each offers what the policy states now. */
export function needsForm(policy: Manifest, crew?: string): FormSpec {
  const phases = phasesOf(policy);
  const now = needsOf(ruleFor(policy, phases[0] ?? ''));
  const offered = [...new Set([...ABILITIES, ...now.capabilities])];
  const mark = (value: string) => (value === (now.size ?? '') ? ' (now)' : '');
  return {
    title: crew ? `Edit Scheduling Needs for ${crew}` : 'Edit Scheduling Needs',
    intro: 'State what the crew needs for one phase of a Moot; the cluster\'s model catalog supplies the models.',
    submit: 'Save',
    needsChange: true,
    fields: [
      { key: 'phase', type: 'pick', label: 'Phase', items: phases.map((p) => ({ value: p, label: p, says: [PHASE_HELP[p], describeNeeds(needsOf(ruleFor(policy, p)))].filter(Boolean).join(' ') })) },
      { key: 'another', type: 'text', label: 'Another phase (optional)', hint: "A step of the way the crew's Moot runs (its archetype: who speaks first and how agents agree), such as synthesis; it replaces the choice above.", check: (v) => (v.trim() === '' ? undefined : phaseProblem(v)) },
      { key: 'capabilities', type: 'many', label: 'Required abilities', hint: 'Abilities every model for this phase must have; none ticked requires none.', items: offered.map((v) => ({ value: v, label: v, says: ABILITY_TIPS[v] })), values: now.capabilities },
      {
        key: 'size',
        type: 'pick',
        label: 'Preferred size',
        hint: 'A preference, not a requirement: a cluster without that size still runs the crew.',
        value: now.size ?? '',
        items: [{ value: '', label: 'No size preference', says: 'The scheduler prefers quality for each agent, when nothing else is preferred' + mark('') }, ...SIZES.map((x) => ({ value: x.size, label: x.size, says: x.covers + mark(x.size) }))],
      },
      { key: 'preferFaster', type: 'text', label: 'Prefer faster models', hint: 'How strongly to favor the faster model, from 0 to 100; 0 turns it off. A size or speed preference replaces the default preference for quality in this phase.', value: String(now.preferFaster), check: fasterProblem },
    ],
  };
}

/** The needs a submitted needs form states, or undefined when it holds none. */
export function needsFromForm(answers: FormAnswers | undefined): NeedsAnswer | undefined {
  if (!answers) return undefined;
  const typed = String(answers.another).trim();
  const answer = presetNeeds({ phase: typed || String(answers.phase), capabilities: answers.capabilities as string[], size: String(answers.size), preferFaster: String(answers.preferFaster) });
  return 'problem' in answer ? undefined : answer;
}
