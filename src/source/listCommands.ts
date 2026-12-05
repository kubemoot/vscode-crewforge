import * as vscode from 'vscode';
import type { CrewSource } from './discover';
import type { SourceList } from './sourceList';
import type { SourceEntry } from './service';
import type { SourceNode } from '../views/sourceTree';
import { said } from '../views/said';

export interface ListDeps {
  list: Pick<SourceList, 'add' | 'remove'>;
  /** The crew sources inside a folder. */
  find: (folder: string) => Promise<CrewSource[]>;
  /** Loads Crew Sources again after the list changed. */
  reload: () => Promise<SourceNode[] | unknown>;
  /** Shows a source row in the Crew Sources view and selects it. */
  reveal?: (node: SourceNode) => Thenable<void>;
  /** The folder the search starts in: the workspace's first folder, when there is one. */
  startFolder?: () => string | undefined;
  /** Where the folder comes from instead of the Open dialog, which no automated test can answer. */
  pickFolder?: () => Promise<vscode.Uri[] | undefined> | undefined;
}

/** What Add Crew... offers for each crew source it found. */
type Found = vscode.QuickPickItem & { source: CrewSource };

/** The crew sources in the Crew Sources list: Add Crew... searches a folder the person picks, Remove from List forgets one. */
export class SourceListCommands {
  constructor(private readonly deps: ListDeps) {}

  /** One Add Crew: asks whether to create a new crew or add one that exists, then does it. Returns what it did, or nothing when the pick is dismissed. */
  async addCrew(create: () => Promise<unknown>): Promise<'created' | 'added' | undefined> {
    const choice = await vscode.window.showQuickPick(
      [
        { label: '$(new-folder) Create a new crew', description: 'Scaffold one in a folder you pick', pick: 'created' as const },
        { label: '$(folder-opened) Add an existing crew', description: 'Find crews in a folder and add them', pick: 'added' as const },
      ],
      { placeHolder: 'Add a crew to Crew Sources' },
    );
    if (!choice) return undefined;
    await (choice.pick === 'created' ? create() : this.addExisting());
    return choice.pick;
  }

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
        title: 'Add Crew: the folder to search',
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
      void vscode.window.showInformationMessage(`No crew chart or bundle of manifests found in ${folder}. Add Crew... makes a new one.`);
      return [];
    }
    const items = found.map((source): Found => ({ label: source.title ?? source.label, description: source.kind === 'helm' ? 'Helm chart' : 'bundle of manifests', detail: source.root, source, picked: found.length === 1 }));
    const chosen = await vscode.window.showQuickPick(items, { canPickMany: true, placeHolder: 'Add which crews to Crew Sources?', matchOnDescription: true });
    const roots = (chosen ?? []).map((c) => c.source.root);
    if (roots.length === 0) return [];
    await this.deps.list.add(roots);
    const nodes = await this.deps.reload();
    await this.revealAdded(nodes, roots[0]);
    return roots;
  }

  /** Selects the row of the crew source just added, so the person sees where it went. */
  private async revealAdded(nodes: unknown, root: string): Promise<void> {
    if (!this.deps.reveal || !Array.isArray(nodes)) return;
    const node = (nodes as SourceNode[]).find((n) => n.kind === 'source' && n.entry.source.root === root);
    if (node) await this.deps.reveal(node);
  }

  /** Takes a crew source off the list and leaves its files where they are. */
  async removeFromList(node?: SourceNode): Promise<boolean> {
    const entry: SourceEntry | undefined = node && 'entry' in node ? node.entry : undefined;
    if (!entry) return false;
    await this.deps.list.remove(entry.source.root);
    await this.deps.reload();
    said(`Removed ${entry.source.label} from Crew Sources. Its files are kept in ${entry.source.root}.`);
    return true;
  }
}
