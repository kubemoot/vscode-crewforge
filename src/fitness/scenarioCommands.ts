import * as path from 'node:path';
import * as vscode from 'vscode';
import type { ScenarioRef } from '../source/declared';
import type { SourceEntry } from '../source/service';
import type { CrewNode } from '../views/crewTree';
import type { SourceNode } from '../views/sourceTree';
import type { ScenarioFiles } from './scenarios';

export interface ScenarioCommandDeps {
  files: ScenarioFiles;
  /** Runs one scenario row: a declared scenario of Crew Sources, or a deployed scenario of a live crew, under the one name Run Scenario. */
  runScenario: (node: SourceNode | CrewNode) => Promise<void>;
  /** Reloads Crew Sources after a scenario file changes. */
  reload: () => Promise<unknown>;
  guard: (action: () => Promise<void>) => Promise<void>;
}

/** The scenario a node stands for: a declared fitness scenario of Crew Sources. */
export function scenarioOf(node?: SourceNode): ScenarioRef | undefined {
  return node?.kind === 'declared' ? node.item.scenario : undefined;
}

/** The source a Fitness node, a Fitness section, a scenario, or a source belongs to. */
export function entryOf(node?: SourceNode): SourceEntry | undefined {
  return node && 'entry' in node ? node.entry : undefined;
}

const RUN_IT = 'Run Fitness';
const OPEN_FILE = 'Open File';

/** Says what the form made, in words, and offers the next step: running fitness, or reading the file. Nothing opens by itself. */
async function offerNext(file: string, node?: SourceNode): Promise<void> {
  const answer = await vscode.window.showInformationMessage(`Added the scenario ${path.basename(file, path.extname(file))} to ${path.basename(file)}.`, RUN_IT, OPEN_FILE);
  if (answer === RUN_IT) await vscode.commands.executeCommand('crewforge.runFitness', node);
  if (answer === OPEN_FILE) await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(file));
}

/** Add Scenario, Rename Scenario, Delete Scenario, and Run Scenario, from the Fitness nodes of Crew Sources. */
export function registerScenarioCommands(deps: ScenarioCommandDeps): vscode.Disposable[] {
  const command = (id: string, run: (node?: SourceNode) => Promise<unknown>) =>
    vscode.commands.registerCommand(id, (node?: SourceNode) =>
      deps.guard(async () => {
        await run(node);
      }),
    );
  const edit = (change: (scenario: ScenarioRef) => Promise<void>) => async (node?: SourceNode) => {
    const scenario = scenarioOf(node);
    if (!scenario) return;
    await change(scenario);
    await deps.reload();
  };
  return [
    command('crewforge.addScenario', async (node) => {
      const entry = entryOf(node);
      const file = entry ? await deps.files.add(entry) : undefined;
      if (!file) return;
      await deps.reload();
      void offerNext(file, node);
    }),
    command('crewforge.renameScenario', edit((s) => deps.files.rename(s))),
    command('crewforge.deleteScenario', edit((s) => deps.files.delete(s))),
    command('crewforge.runScenario', (node) => deps.runScenario(node as SourceNode | CrewNode)),
  ];
}
