import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { askModal, confirmModal, modalAnswers } from '../src/views/confirm';
import { recorded, resetFake } from './vscodeFake';

describe('modal answers', () => {
  beforeEach(resetFake);
  afterEach(() => void (modalAnswers.answer = undefined));

  it('shows the modal when no answer is set', async () => {
    recorded.warningAnswers.push('Go');
    expect(await askModal('Sure?', 'It cannot be undone.', ['Go', 'Stop'])).toBe('Go');
    recorded.warningAnswers.push(undefined);
    expect(await confirmModal('Sure?', 'Go')).toBe(false);
  });

  it('answers from the seam without showing anything, for the confirmation and the buttons alike', async () => {
    const seen: unknown[] = [];
    modalAnswers.answer = (message, detail, buttons) => (seen.push([message, detail, buttons]), buttons[0]);
    expect(await askModal('Sure?', 'detail', ['Go', 'Stop'])).toBe('Go');
    expect(await confirmModal('Really sure?', 'Go', 'more')).toBe(true);
    expect(seen).toEqual([['Sure?', 'detail', ['Go', 'Stop']], ['Really sure?', 'more', ['Go']]]);
    expect(recorded.warnings).toEqual([]);
  });
});
