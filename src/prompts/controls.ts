import * as vscode from 'vscode';
import { filterText, isFiltered, NO_FILTER, PROMPT_VIEWS, USE_FILTERS, VIEW_HINT, VIEW_LABEL, type PromptFilter, type PromptViewMode, type UseFilter } from './sent';

/** The views of the Prompt Layers view as a pick, the current one first and marked. */
export async function chooseView(current: PromptViewMode): Promise<PromptViewMode | undefined> {
  const items = PROMPT_VIEWS.map((view) => ({ label: VIEW_LABEL[view], description: view === current ? 'current' : undefined, detail: VIEW_HINT[view], view }));
  const pick = await vscode.window.showQuickPick(items, { title: 'Prompt Layers: View', placeHolder: 'How to list the files of each agent' });
  return pick?.view;
}

/** What the Filter pick can do. */
type FilterAction = 'replaced' | 'name' | 'use' | 'clear';

const useLabel = (use: UseFilter): string => (use === 'all' ? 'all uses' : use);

function filterItems(filter: PromptFilter): { label: string; description: string; action: FilterAction }[] {
  return [
    { label: 'Replaced only', description: filter.replacedOnly ? 'on' : 'off', action: 'replaced' },
    { label: 'Name contains...', description: filter.name.trim() === '' ? 'any' : `"${filter.name.trim()}"`, action: 'name' },
    { label: 'Use...', description: useLabel(filter.use), action: 'use' },
    ...(isFiltered(filter) ? [{ label: 'Clear filters', description: filterText(filter), action: 'clear' as const }] : []),
  ];
}

async function chooseUse(current: UseFilter): Promise<UseFilter | undefined> {
  const items = USE_FILTERS.map((use) => ({ label: useLabel(use), description: use === current ? 'current' : undefined, use }));
  return (await vscode.window.showQuickPick(items, { title: 'Prompt Layers: Use', placeHolder: 'Show files of one use: system, turn, tool or schema' }))?.use;
}

/**
 * Changes one filter of the Prompt Layers view: replaced only (toggled), the name text, the use, or clears them all. Returns the
 * new filter, or undefined when cancelled.
 */
export async function chooseFilter(current: PromptFilter): Promise<PromptFilter | undefined> {
  const pick = await vscode.window.showQuickPick(filterItems(current), { title: 'Prompt Layers: Filter', placeHolder: 'Narrow the files shown' });
  switch (pick?.action) {
    case 'replaced':
      return { ...current, replacedOnly: !current.replacedOnly };
    case 'name': {
      const name = await vscode.window.showInputBox({ title: 'Prompt Layers: Filter by name', prompt: 'Show the files whose name contains this text; empty shows all.', value: current.name });
      return name === undefined ? undefined : { ...current, name: name.trim() };
    }
    case 'use': {
      const use = await chooseUse(current.use);
      return use === undefined ? undefined : { ...current, use };
    }
    case 'clear':
      return NO_FILTER;
    default:
      return undefined;
  }
}
