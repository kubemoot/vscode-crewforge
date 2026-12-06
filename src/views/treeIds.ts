import type * as vscode from 'vscode';

/** What a tree node carries once its siblings were checked: which of several rows with one id it is, counting from the second. */
export interface Repeated {
  repeat?: number;
}

/**
 * The one way a tree row gets an id that cannot collide. A row's own id names its full path (the cluster, the crew, the
 * group it sits in, what it is and its name), and a row that still shares that id with a sibling (two ModelServers
 * serving one model) is told apart by its order among them, so VS Code never sees one id twice. The first row of a
 * kind keeps the plain id, so a node made again for a reveal finds the row that was listed.
 */
export function markRepeats<T extends object>(children: T[], idOf: (child: T) => string | undefined): T[] {
  const seen = new Map<string, number>();
  for (const child of children) {
    const id = idOf(child);
    if (id === undefined) continue;
    const times = seen.get(id) ?? 0;
    seen.set(id, times + 1);
    if (times > 0) (child as Repeated).repeat = times;
  }
  return children;
}

/** The row's id with its place among equal siblings added. */
export function withRepeat(item: vscode.TreeItem, node: object): vscode.TreeItem {
  const repeat = (node as Repeated).repeat;
  if (repeat !== undefined && item.id !== undefined) item.id = `${item.id}#${repeat}`;
  return item;
}

/** The id of a row that has none of its own (a message): its parent's id, then its text. */
export function pathId(parent: string | undefined, own: string): string {
  return `${parent ?? ''}/${own}`;
}
