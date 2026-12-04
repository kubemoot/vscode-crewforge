import * as vscode from 'vscode';
import { yamlFormat } from '../connection';
import type { Manifest, ShownFormat } from '../source/manifests';
import { isTab, liveText, parseFormatChoice, TABS, type CrewTab } from './crewTabs';
import type { PageModel } from './pagePanel';

/**
 * The state every tabbed page keeps, and the page actions that change it: the shown tab (only one the page has),
 * the Live tab's format and whether the raw object is shown (one dropdown choice), Open in Editor, and Refresh.
 * One definition for the crew, Moot, object and Moots pages.
 */
export class TabbedPageState {
  tab: CrewTab = 'overview';
  raw = false;
  format: ShownFormat = yamlFormat();
  /** The objects the Live tab last showed, which Open in Editor puts in a document. */
  liveObjects: Manifest[] = [];

  /** `editorPath` names the document Open in Editor opens, without its extension: `/<space>/<name>`. */
  constructor(
    private readonly tabs: readonly CrewTab[] = TABS.map((t) => t.tab),
    private readonly editorPath: () => string = () => '/live',
  ) {}

  /** Shows a tab from the next render on; anything that is not one of this page's tabs is ignored. */
  select(tab?: string): void {
    if (isTab(tab) && this.tabs.includes(tab)) this.tab = tab;
  }

  readonly actions: Pick<PageModel['actions'], string> = {
    tab: async (arg) => this.select(arg),
    format: async (arg) => {
      const choice = parseFormatChoice(arg);
      if (choice) ({ format: this.format, raw: this.raw } = choice);
    },
    openEditor: async () => {
      const path = `${this.editorPath()}.live.${this.format === 'json' ? 'json' : 'yaml'}`;
      await vscode.commands.executeCommand('crewforge.openText', { path, text: liveText(this.liveObjects, this.raw, this.format), language: this.format === 'json' ? 'json' : 'yaml' });
    },
    refresh: async () => undefined,
  };
}
