import * as path from 'node:path';
import * as vscode from 'vscode';
import type { CrewSource } from './discover';
import type { SourceList } from './sourceList';
import type { SourceEntry } from './service';
import type { SourceNode } from '../views/sourceTree';

export interface ListDeps {
  list: Pick<SourceList, 'add' | 'remove'>;
  /** The crew sources inside a folder. */
  find: (folder: string) => Promise<CrewSource[]>;
  /** Loads Crew Sources again after the list changed. */
  reload: () => Promise<unknown>;
  /** The folder the search starts in: the workspace's first folder, when there is one. */
  startFolder?: () => string | undefined;
  /** Where the folder comes from instead of the Open dialog, which no automated test can answer. */
  pickFolder?: () => Promise<vscode.Uri[] | undefined> | undefined;
}

/** What Add Existing Crew offers for each crew source it found. */
type Found = vscode.QuickPickItem & { source: CrewSource };

/** The crew sources in the Crew Sources list: Add Existing Crew searches a folder the person picks, Remove from List forgets one. */
export class SourceListCommands {
  constructor(private readonly deps: ListDeps) {}

  /** The folder to search: the host's picker when it sets one, else the Open dialog starting in the workspace. */
  private pickFolder(): Thenable<vscode.Uri[] | undefined> | Promise<vscode.Uri[] | undefined> {
    const start = this.deps.startFolder?.();
    return (
      this.deps.pickFolder?.() ??
      vscode.window.showOpenDialog({
        canSelectFolders: true,
        canSelectFiles: false,
        canSelectMany: false,
        openLabel: 'Search This Folder',
        title: 'Add Existing Crew: the folder to search',
        ...(start ? { defaultUri: vscode.Uri.file(start) } : {}),
      })
    );
  }

  /** Asks for a folder, finds the crews in it, and adds those the person ticks; nothing is added that was not ticked. */
  async addExisting(): Promise<string[]> {
    const picked = await this.pickFolder();
    const folder = picked?.[0]?.fsPath;
    if (!folder) return [];
    const found = await this.deps.find(folder);
    if (found.length === 0) {
      void vscode.window.showInformationMessage(`No crew chart or bundle of manifests found in ${folder}. Create Crew makes a new one.`);
      return [];
    }
    const items = found.map((source): Found => ({ label: source.label, description: path.relative(folder, source.root) || '.', detail: source.kind === 'helm' ? 'Helm chart' : 'bundle of manifests', source, picked: found.length === 1 }));
    const chosen = await vscode.window.showQuickPick(items, { canPickMany: true, placeHolder: 'Add which crews to Crew Sources?', matchOnDescription: true });
    const roots = (chosen ?? []).map((c) => c.source.root);
    if (roots.length === 0) return [];
    await this.deps.list.add(roots);
    await this.deps.reload();
    return roots;
  }

  /** Takes a crew source off the list and leaves its files where they are. */
  async removeFromList(node?: SourceNode): Promise<boolean> {
    const entry: SourceEntry | undefined = node && 'entry' in node ? node.entry : undefined;
    if (!entry) return false;
    await this.deps.list.remove(entry.source.root);
    await this.deps.reload();
    void vscode.window.showInformationMessage(`Removed ${entry.source.label} from Crew Sources. Its files are kept in ${entry.source.root}.`);
    return true;
  }
}
