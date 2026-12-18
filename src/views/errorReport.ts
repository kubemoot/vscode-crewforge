import * as vscode from 'vscode';
import type { ConnectionInfo } from '../connectionInfo';
import { ConnectionError, CredentialsError, KubeError, ResponseTooLargeError } from '../k8s/request';
import { redact } from '../redact';
import { ERROR_ROW, errorItems, errorText, rawDetail, type MessageNode } from './errors';
import type { SourceLocation } from '../source/render';

/** What is kept of a failure so a report can be made from it later: its text, its raw detail, its status, and why it likely happened. */
export interface FailureReport {
  message: string;
  detail?: string;
  status?: number;
  reason: string;
}

/** The new-issue address of the CrewForge repository. */
export const ISSUE_URL = 'https://github.com/kubemoot/vscode-crewforge/issues/new';
/** The longest address GitHub takes without refusing it. */
const MAX_ISSUE_URL = 5900;
const TITLE_POINTS = 120;
const CUT_NOTE = '\n[report cut short]';

/** The likely reason of a refusal by status, in one or two sentences. */
const BY_STATUS: Record<number, string> = {
  401: 'The cluster did not accept your credentials. The token may have expired: get a fresh kubeconfig or log in again.',
  403: 'Your Kubernetes account is not allowed to do this. Check the Role or ClusterRole bound to it.',
  404: 'The object or the API route does not exist. It may have been deleted, or the installed Kubemoot operator is older or newer than this CrewForge.',
  409: 'Another writer changed the object first, or a controller or Flux owns the field. Read it again and retry; a Flux-managed change belongs in git.',
  422: 'The cluster refused the object as invalid. The installed Kubemoot CRDs may differ from what this CrewForge writes: compare the operator and CrewForge versions below.',
  429: 'The API server is limiting requests. Wait a moment and try again.',
};

const SERVER_FAILURE = 'The Kubernetes API server or a Kubemoot webhook failed. Check the operator pods and the API server, and try again.';

/** The likely reason an error happened, from what CrewForge knows: its kind and status, never a guess about the cluster. */
export function likelyReason(err: unknown): string {
  if (err instanceof ConnectionError) return 'CrewForge could not reach the cluster. Is it running, and can this computer reach it (network, VPN, port-forward)?';
  if (err instanceof CredentialsError) return 'The kubeconfig could not produce credentials, such as a login plugin that failed or is missing.';
  if (err instanceof ResponseTooLargeError) return 'The answer was larger than CrewForge reads. Narrow what it asks for.';
  const status = err instanceof KubeError ? err.status : undefined;
  if (status !== undefined) return BY_STATUS[status] ?? (status >= 500 ? SERVER_FAILURE : 'Unknown.');
  return /kubectl|helm/i.test(errorText(err)) ? 'A program CrewForge runs (kubectl or helm) failed. Run the same command in a terminal to see more.' : 'Unknown.';
}

/** The failure of a cluster that cannot be reached, from the plain reason the notification says. */
export function unreachableFailure(reason: string): FailureReport {
  return { message: redact(reason), reason: likelyReason(new ConnectionError(reason)) };
}

/** What to keep of an error: redacted at the moment it is built, so no later reader can see a secret. */
export function failureOf(err: unknown): FailureReport {
  const raw = rawDetail(err);
  return {
    message: redact(errorText(err)),
    ...(raw ? { detail: redact(raw) } : {}),
    ...(err instanceof KubeError && err.status !== undefined ? { status: err.status } : {}),
    reason: likelyReason(err),
  };
}

/** A tree's items for a failure (see errorItems), the first of which offers Copy report and Open an issue from its menu. */
export function errorRows(err: unknown, at?: SourceLocation): MessageNode[] {
  const [first, ...rest] = errorItems(err, at);
  return [{ ...first, context: ERROR_ROW, report: failureOf(err) }, ...rest];
}

const LOCATION = '[address]';
/** Where a message names a machine: a URL's host, an IPv4 address with or without a port, a dotted host name with a port. Each has no nested repetition, so none backtracks badly. */
const ADDRESSES: RegExp[] = [/\b[a-z][a-z0-9+.-]{1,15}:\/\/[^\s/"'<>)\]]+/gi, /\b\d{1,3}(?:\.\d{1,3}){3}(?::\d{1,5})?\b/g, /\b[a-z0-9-]+(?:\.[a-z0-9-]+)+:\d{2,5}\b/gi, /\blocalhost:\d{2,5}\b/gi];
const MIN_KNOWN = 3;

/**
 * The one place a report loses where the person connected: the context name, the server address and the kubeconfig path the
 * connection reported, wherever they appear (a ConnectionError's message, a relay or gateway message, the raw detail), then any
 * URL host, IP address or host:port pattern. A message a report carries goes through here, so no field can leak a location.
 */
export function scrubLocation(text: string, info: ConnectionInfo | undefined): string {
  const known = [info?.server, info?.kubeconfig, info?.context].filter((v): v is string => typeof v === 'string' && v.length >= MIN_KNOWN).sort((a, b) => b.length - a.length);
  const withoutKnown = known.reduce((out, value) => out.split(value).join(LOCATION), text);
  return ADDRESSES.reduce((out, pattern) => out.replace(pattern, LOCATION), withoutKnown);
}

/** What a report adds beyond the failure: the CrewForge and VS Code versions, what is known of the cluster, and the time. */
export interface ReportContext {
  crewforge: string;
  vscode?: string;
  /** The last connection CrewForge read; absent before it read one. */
  info?: ConnectionInfo;
  now: Date;
}

/**
 * The versions CrewForge knows, without where it connected: the context name, the server address and the kubeconfig path are
 * the person's own, and stay out of a report that may be pasted into a public issue.
 */
function versionLines(info: ConnectionInfo | undefined): string[] {
  if (!info) return ['Kubernetes: not read', 'Kubemoot:   not read'];
  const unknown = info.unreachable ? 'cluster not reachable' : 'version unknown';
  return [`Kubernetes: ${info.kubernetes ?? unknown}`, `Kubemoot:   ${operatorText(info)}`];
}

/** The operator's version and chart as the connection read them, or why there are none. */
function operatorText(info: ConnectionInfo): string {
  const k = info.kubemoot;
  if (!k) return info.kubemootMissing ?? 'not found';
  const chart = k.chart ? ` (chart ${k.chart})` : '';
  return `${k.version ?? k.image ?? 'version unknown'}${chart}`;
}

/** The plain-text report: what failed, the likely reason, the versions, and when. It holds no token, no kubeconfig content and no Secret. */
export function buildErrorReport(failure: FailureReport, context: ReportContext): string {
  const lines = [
    'CrewForge error report',
    `Error:      ${failure.message}`,
    ...(failure.detail ? [`Detail:     ${failure.detail}`] : []),
    `Status:     ${failure.status ?? 'none (no answer from the cluster)'}`,
    `Likely:     ${failure.reason}`,
    `Time:       ${context.now.toISOString()}`,
    `CrewForge:  ${context.crewforge}`,
    ...(context.vscode ? [`VS Code:    ${context.vscode}`] : []),
    ...versionLines(context.info),
  ];
  return scrubLocation(redact(lines.join('\n')), context.info);
}

/**
 * The new-issue address with the report in the body; the person reads and edits it before submitting. The body is cut on code
 * points, since a cut inside a surrogate pair would make encodeURIComponent throw, and says it was cut.
 */
export function issueUrl(message: string, report: string): string {
  const title = encodeURIComponent(Array.from(`CrewForge error: ${message}`.split('\n')[0]).slice(0, TITLE_POINTS).join(''));
  const build = (body: string): string => `${ISSUE_URL}?title=${title}&body=${encodeURIComponent(body)}`;
  let points = Array.from(report);
  while (points.length > 0 && build(points.join('')).length > MAX_ISSUE_URL) points = points.slice(0, Math.floor(points.length * 0.9));
  const body = points.join('');
  return build(body === report ? body : `${body}${CUT_NOTE}`);
}

let known: (() => ConnectionInfo | undefined) | undefined;
let crewforgeVersion = 'dev';

/** Tells reports where to read the last connection CrewForge made and which version of CrewForge this is. */
export function useReportSource(info: () => ConnectionInfo | undefined, version: string): void {
  known = info;
  crewforgeVersion = version;
}

/** The report of a failure, with what CrewForge knows now. */
export function reportFor(failure: FailureReport): string {
  return buildErrorReport(failure, { crewforge: crewforgeVersion, vscode: typeof vscode.version === 'string' ? vscode.version : undefined, info: known?.(), now: new Date() });
}

/** Copy report: puts the report on the clipboard and says so. */
export async function copyReport(failure: FailureReport): Promise<void> {
  await vscode.env.clipboard.writeText(reportFor(failure));
  void vscode.window.showInformationMessage('CrewForge: the error report is on the clipboard.');
}

/** Open an issue: the new-issue page of the CrewForge repository, with the report as its body, to read and edit before it is sent. */
export async function openIssue(failure: FailureReport): Promise<void> {
  await vscode.env.openExternal(vscode.Uri.parse(issueUrl(scrubLocation(failure.message, known?.()), reportFor(failure))));
}

export const COPY_REPORT = 'Copy report';
export const OPEN_ISSUE = 'Open an issue';
export const CMD_COPY_REPORT = 'crewforge.copyErrorReport';
export const CMD_OPEN_ISSUE = 'crewforge.openErrorIssue';
