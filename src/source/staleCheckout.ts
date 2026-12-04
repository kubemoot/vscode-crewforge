import { withDeadline } from '../views/deadline';
import type { Exec } from './render';

/** How far a git checkout is behind the branch it tracks. */
export interface Behind {
  /** The remote branch it tracks, such as origin/main. */
  upstream: string;
  commits: number;
}

/** Git settings that keep the check from waiting on a prompt or a stalled connection: a safety net, never flow control. */
const QUIET = ['-c', 'http.lowSpeedLimit=1000', '-c', 'http.lowSpeedTime=15'];
const NO_PROMPT = { GIT_TERMINAL_PROMPT: '0' };

/** The longest the fetch is waited for: a safety net for a remote that never answers; git's own low-speed limit is the normal bound. */
export const FETCH_DEADLINE_MS = 30_000;

const git = (exec: Exec, root: string, args: string[]) => exec('git', [...QUIET, ...args], { cwd: root, env: NO_PROMPT });

/**
 * How many commits the checkout at `root` lacks from the branch it tracks, from git's own state after
 * asking the remote what it has; undefined when the folder is no checkout, tracks no branch, or is up to
 * date. A remote that cannot be reached is judged by the remote-tracking branch git already has.
 */
export async function behindUpstream(exec: Exec, root: string): Promise<Behind | undefined> {
  const upstream = await git(exec, root, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{upstream}']);
  if (upstream.code !== 0 || !upstream.stdout.trim()) return undefined;
  await withDeadline(git(exec, root, ['fetch', '--quiet']), FETCH_DEADLINE_MS, () => ({ code: 124, stdout: '', stderr: 'fetch timed out' }));
  const counted = await git(exec, root, ['rev-list', '--count', 'HEAD..@{upstream}']);
  const commits = Number(counted.stdout.trim());
  return counted.code === 0 && Number.isInteger(commits) && commits > 0 ? { upstream: upstream.stdout.trim(), commits } : undefined;
}

/** What a person is told before deploying a checkout that is behind: the source is older than its branch. */
export function staleMessage(label: string, behind: Behind): string {
  const commits = behind.commits === 1 ? '1 commit' : `${behind.commits} commits`;
  return `${label} is ${commits} behind ${behind.upstream}, so deploying it puts an older version on the cluster. Pull it first to deploy the current one.`;
}
