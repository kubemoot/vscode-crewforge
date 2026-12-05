import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';

const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8')) as { contributes: { commands: { command: string; enablement?: string }[] } };

/** Whether VS Code would enable the command on a row with this context value, as its `viewItem =~ /re/` clause says. */
function enabledOn(command: string, context: string): boolean {
  const clause = pkg.contributes.commands.find((c) => c.command === command)?.enablement ?? '';
  const pattern = /viewItem =~ \/(.*)\/$/.exec(clause)?.[1];
  return pattern === undefined ? true : new RegExp(pattern).test(context);
}

describe('the actions of a deployment row in Crew Sources', () => {
  it.each(['deployment-helm', 'deployment-bundle', 'deployment-helm-running'])('Redeploy, Deploy a Git Revision and Undeploy are enabled on %s', (context) => {
    for (const command of ['crewforge.updateDeployment', 'crewforge.deployRevision', 'crewforge.removeDeployment']) expect(enabledOn(command, context), command).toBe(true);
  });

  it('runs fitness on an idle deployment, and follows the rollout only of a Flux one', () => {
    expect(enabledOn('crewforge.runFitness', 'deployment-helm')).toBe(true);
    expect(enabledOn('crewforge.runFitness', 'deployment-flux')).toBe(true);
    expect(enabledOn('crewforge.followRollout', 'deployment-flux')).toBe(true);
    expect(enabledOn('crewforge.followRollout', 'deployment-helm')).toBe(false);
  });

  it('keeps Undeploy and Redeploy off a Flux deployment, which changes through git', () => {
    expect(enabledOn('crewforge.removeDeployment', 'deployment-flux')).toBe(false);
    expect(enabledOn('crewforge.updateDeployment', 'deployment-flux')).toBe(false);
  });
});
