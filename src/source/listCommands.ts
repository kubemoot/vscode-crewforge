import * as vscode from 'vscode';
import type { CrewSource } from './discover';
import type { SourceList } from './sourceList';
import type { SourceEntry } from './service';
import type { SourceNode } from '../views/sourceTree';
import { said } from '../views/said';

export interface ListDeps {
  list: Pick<SourceList, 'add' | 'remove'> & { roots?: () => string[] };
  /** The crew sources inside a folder. */
  find: (folder: string) => Promise<CrewSource[]>;
  /** Loads Crew Sources again after the list changed. */
  reload: () => Promise<SourceNode[]>;
  /** Shows a source row in the Crew Sources view and selects it. */
  reveal?: (node: SourceNode) => Thenable<void>;
  /** The folder the search starts in: the workspace's first folder, when there is one. */
  startFolder?: () => string | undefined;
  /** Every workspace folder, whose crews Add Crew offers first. */
  workspaceFolders?: () => string[];
  /** Where the last folder picked is kept between sessions (global state). */
  memory?: { get<T>(key: string): T | undefined; update(key: string, value: unknown): Thenable<void> };
  /** Where the folder comes from instead of the Open dialog, which no automated test can answer. */
  pickFolder?: () => Promise<vscode.Uri[] | undefined> | undefined;
}

/** Where the Open dialog was last pointed, kept so the next one starts there. */
export const LAST_FOLDER_KEY = 'crewforge.lastFolder';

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

  /** The folder the Open dialog starts in: the last one picked, else the workspace root, never the extension's own working folder. */
  private dialogStart(): string | undefined {
    return this.deps.memory?.get<string>(LAST_FOLDER_KEY) ?? this.deps.startFolder?.() ?? this.deps.workspaceFolders?.()[0];
  }

  /** The folder to search: the host's picker when it sets one, else the Open dialog; the folder picked is remembered. */
  private async pickFolder(): Promise<vscode.Uri[] | undefined> {
    const start = this.dialogStart();
    const picked =
      (await this.deps.pickFolder?.()) ??
      (await vscode.window.showOpenDialog({
        canSelectFolders: true,
        canSelectFiles: false,
        canSelectMany: false,
        openLabel: 'Search This Folder',
        title: 'Add Crew: the folder to search',
        ...(start ? { defaultUri: vscode.Uri.file(start) } : {}),
      }));
    const folder = picked?.[0]?.fsPath;
    if (folder) await this.deps.memory?.update(LAST_FOLDER_KEY, folder);
    return picked;
  }

  /** The crews under the workspace folders that are not on the list yet, each once. */
  private async inWorkspace(): Promise<CrewSource[]> {
    const have = new Set(this.deps.list.roots?.() ?? []);
    const seen = new Set<string>();
    const out: CrewSource[] = [];
    for (const folder of this.deps.workspaceFolders?.() ?? []) {
      for (const source of await this.deps.find(folder).catch(() => [])) {
        if (have.has(source.root) || seen.has(source.root)) continue;
        seen.add(source.root);
        out.push(source);
      }
    }
    return out;
  }

  private item(source: CrewSource, picked: boolean): Found {
    return { label: source.title ?? source.label, description: source.kind === 'helm' ? 'Helm chart' : 'bundle of manifests', detail: source.root, source, picked };
  }

  /**
   * Offers the crews found under the workspace folders, with Browse... to look in another folder (opened where the last one was);
   * with no workspace crew to offer it goes straight to the folder. Nothing is added that was not ticked.
   */
  async addExisting(): Promise<string[]> {
    const offered = await this.inWorkspace();
    if (offered.length === 0) return this.addFromFolder();
    const browse = { label: '$(folder-opened) Browse...', description: 'Search another folder', browse: true } as const;
    const items = [...offered.map((s) => this.item(s, offered.length === 1)), browse];
    const chosen = await vscode.window.showQuickPick(items, { canPickMany: true, placeHolder: 'Add which crews to Crew Sources?', matchOnDescription: true });
    if (!chosen) return [];
    const roots = chosen.flatMap((c) => ('source' in c ? [c.source.root] : []));
    const more = chosen.some((c) => 'browse' in c) ? await this.addFromFolder() : [];
    return [...roots.length ? await this.addRoots(roots) : [], ...more];
  }

  private async addRoots(roots: string[]): Promise<string[]> {
    await this.deps.list.add(roots);
    const nodes = await this.deps.reload();
    await this.revealAdded(nodes, roots[0]);
    return roots;
  }

  /** Asks for a folder, finds the crews in it, and adds those the person ticks. */
  private async addFromFolder(): Promise<string[]> {
    const picked = await this.pickFolder();
    const folder = picked?.[0]?.fsPath;
    if (!folder) return [];
    const found = await this.deps.find(folder);
    if (found.length === 0) {
      void vscode.window.showInformationMessage(`No crew chart or bundle of manifests found in ${folder}. Add Crew... makes a new one.`);
      return [];
    }
    const chosen = await vscode.window.showQuickPick(found.map((s) => this.item(s, found.length === 1)), { canPickMany: true, placeHolder: 'Add which crews to Crew Sources?', matchOnDescription: true });
    const roots = (chosen ?? []).map((c) => c.source.root);
    return roots.length === 0 ? [] : this.addRoots(roots);
  }

  /** Selects the row of the crew source just added, so the person sees where it went. */
  private async revealAdded(nodes: SourceNode[], root: string): Promise<void> {
    if (!this.deps.reveal) return;
    const node = nodes.find((n) => n.kind === 'source' && n.entry.source.root === root);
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
