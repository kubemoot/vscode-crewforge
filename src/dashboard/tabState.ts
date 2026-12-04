import { yamlFormat } from '../connection';
import { isShownFormat, type ShownFormat } from '../source/manifests';
import { isTab, TABS, type CrewTab } from './crewTabs';
import type { PageModel } from './pagePanel';

/**
 * The state every tabbed page keeps, and the page actions that change it: the shown tab (only one the page has),
 * the Live tab's format (the crewforge.yamlFormat setting until the person picks one), whether the raw
 * object is shown, and Refresh. One definition for the crew, Moot, object and Moots pages.
 */
export class TabbedPageState {
  tab: CrewTab = 'overview';
  raw = false;
  format: ShownFormat = yamlFormat();

  constructor(private readonly tabs: readonly CrewTab[] = TABS.map((t) => t.tab)) {}

  /** Shows a tab from the next render on; anything that is not one of this page's tabs is ignored. */
  select(tab?: string): void {
    if (isTab(tab) && this.tabs.includes(tab)) this.tab = tab;
  }

  readonly actions: Pick<PageModel['actions'], string> = {
    tab: async (arg) => this.select(arg),
    format: async (arg) => {
      if (isShownFormat(arg)) this.format = arg;
    },
    raw: async () => {
      this.raw = !this.raw;
    },
    refresh: async () => undefined,
  };
}
