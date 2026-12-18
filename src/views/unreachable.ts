import * as vscode from 'vscode';
import { COPY_REPORT, copyReport, unreachableFailure } from './errorReport';
import { showWarningText } from './notify';

/** The Moots view's state as its welcome text keys it: reading, cannot reach the cluster, nothing in it, or something to list. */
export type CrewsViewState = 'loading' | 'unreachable' | 'empty' | 'ready';

/** The context key the view's welcome text reads. */
export const CREWS_STATE = 'crewforge.crewsState';

/** The context key that is true once Crew Sources has listed what it found, so its empty-state text shows only for a real answer. */
export const SOURCES_LOADED = 'crewforge.sourcesLoaded';

const RETRY = 'Retry';
const SELECT = 'Select Kubernetes Context';

/**
 * Says once in a notification that a cluster cannot be reached, with Retry and Select Kubernetes
 * Context and Copy report; the same reason again (a refresh that fails the same way) says nothing more, and a
 * reason that changed, or a read that worked in between, says it again.
 */
export class UnreachableNotice {
  private said: string | undefined;

  /** Tells the person about `reason` unless they were told it already; undefined clears what was said. */
  report(reason: string | undefined): void {
    if (reason === undefined) {
      this.said = undefined;
      return;
    }
    if (reason === this.said) return;
    this.said = reason;
    void showWarningText(reason, RETRY, SELECT, COPY_REPORT).then((choice) => {
      if (choice === COPY_REPORT) return copyReport(unreachableFailure(reason));
      if (choice === RETRY) {
        this.said = undefined;
        return vscode.commands.executeCommand('crewforge.refreshCrews');
      }
      return choice === SELECT ? vscode.commands.executeCommand('crewforge.selectContext') : undefined;
    });
  }
}
