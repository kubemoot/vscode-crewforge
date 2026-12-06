import { describe, expect, it } from 'vitest';
import { conflictWords } from '../src/deploy/conflict';

const HELM = 'Unable to continue with install: PromptModule "discussion-protocol" in namespace "team-a" exists and cannot be imported into the current release: invalid ownership metadata; annotation validation error: key "meta.helm.sh/release-name" must equal "support-desk": current value is "billing-desk"';

describe('conflictWords', () => {
  it('says which object clashes and which crew already owns it', () => {
    const words = conflictWords(`helm upgrade failed: ${HELM}`, 'team-a');
    expect(words).toContain('The PromptModule discussion-protocol already exists in the Moot team-a');
    expect(words).toContain('belongs to the crew billing-desk');
    expect(conflictWords(HELM)).toContain('in this Moot');
  });

  it('says nothing about any other error', () => {
    expect(conflictWords('connection refused')).toBeUndefined();
    expect(conflictWords('')).toBeUndefined();
    expect(conflictWords('PromptModule exists and cannot be imported into the current release')).toBeUndefined();
  });
});
