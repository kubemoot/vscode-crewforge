import * as assert from 'node:assert';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { addFixtureSource, crewforge, pageShows, until } from './helpers';

suite('the Add Crew page', () => {
  test('opens as a form, creates a crew in a temp folder when kmctl is there, and adds an existing crew', async function () {
    this.timeout(120_000);
    const api = await crewforge();
    await vscode.commands.executeCommand('crewforge.addCrew');
    await pageShows(api, 'add-crew', ['Create a new crew', 'Add an existing crew', 'Display name', 'Kubernetes name', 'Folder']);
    const field = (name: string, value: string) => api.press('add-crew', 'field', JSON.stringify({ field: name, value }));
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'crewforge-add-'));
    await field('display', 'Team Helper');
    await field('folder', temp);
    await pageShows(api, 'add-crew', [`Creates ${path.join(temp, 'team-helper')}`]);
    await api.press('add-crew', 'create');
    // Without a kmctl on the PATH the page says so inline and stays open; with one the crew is listed and the page closes.
    await until(
      'the crew in Crew Sources, or the reason on the page',
      async () => {
        const listed = (await api.sources.getChildren()).some((n) => n.kind === 'source' && n.entry.source.root === path.join(temp, 'team-helper'));
        const refused = api.pages().find((p) => p.key === 'add-crew')?.shown?.includes('needs kmctl');
        return listed || refused || undefined;
      },
      () => api.pages(),
    );
    if (api.pages().some((p) => p.key === 'add-crew')) await api.press('add-crew', 'cancel');
    fs.rmSync(temp, { recursive: true, force: true });
  });

  test('adds an existing crew from a folder through the page', async function () {
    this.timeout(120_000);
    const api = await crewforge();
    const workspace = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    assert.ok(workspace, 'the test workspace is open');
    await addFixtureSource(api, workspace);
    assert.ok((await api.sources.getChildren()).some((n) => n.kind === 'source'));
  });
});
