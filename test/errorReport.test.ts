import manifest from '../package.json';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConnectionInfo } from '../src/connectionInfo';
import { ConnectionError, CredentialsError, KubeError, ResponseTooLargeError } from '../src/k8s/request';
import { scrubLocation, buildErrorReport, copyReport, errorRows, failureOf, ISSUE_URL, issueUrl, likelyReason, openIssue, reportFor, unreachableFailure, useReportSource } from '../src/views/errorReport';
import { showError, useErrorOutput } from '../src/views/notify';
import { recorded, resetFake } from './vscodeFake';

const now = new Date('2026-12-18T10:00:00.000Z');
const info: ConnectionInfo = { crewforge: '0.99.0', context: 'my-secret-context', server: 'https://10.1.2.3:6443', kubeconfig: '/home/u/.kube/config', kubernetes: 'v1.33.0', kubemoot: { namespace: 'kubemoot', version: '0.99.1', chart: '0.99.1' } };

describe('the likely reason of an error', () => {
  it.each([
    [new ConnectionError('x'), /could not reach the cluster/],
    [new CredentialsError('x'), /could not produce credentials/],
    [new ResponseTooLargeError(10), /larger than CrewForge reads/],
    [new KubeError('x', 401), /did not accept your credentials/],
    [new KubeError('x', 403), /not allowed to do this/],
    [new KubeError('x', 404), /older or newer than this CrewForge/],
    [new KubeError('x', 409), /Another writer changed the object/],
    [new KubeError('x', 422), /CRDs may differ/],
    [new KubeError('x', 503), /API server or a Kubemoot webhook failed/],
    [new KubeError('x', 418), /^Unknown/],
    [new Error('kubectl apply failed: boom'), /kubectl or helm/],
    [new Error('anything else'), /^Unknown/],
    ['a string', /^Unknown/],
  ])('says %s', (err, expected) => {
    expect(likelyReason(err)).toMatch(expected);
  });
});

describe('the report', () => {
  it('holds the message, status, likely reason, time and the versions CrewForge knows', () => {
    const report = buildErrorReport(failureOf(new KubeError('Your account is not allowed to do this.', 403, 'GET /apis/kubemoot.ai/v1alpha1/crews returned 403')), { crewforge: '0.99.0', vscode: '1.100.0', info, now });
    expect(report).toContain('Error:      Your account is not allowed to do this.');
    expect(report).toContain('Detail:     GET /apis/kubemoot.ai/v1alpha1/crews returned 403');
    expect(report).toContain('Status:     403');
    expect(report).toContain('Likely:     Your Kubernetes account is not allowed to do this.');
    expect(report).toContain('Time:       2026-12-18T10:00:00.000Z');
    expect(report).toContain('CrewForge:  0.99.0');
    expect(report).toContain('VS Code:    1.100.0');
    expect(report).toContain('Kubernetes: v1.33.0');
    expect(report).toContain('Kubemoot:   0.99.1 (chart 0.99.1)');
  });

  it('never holds a token, the kubeconfig path, the server address or the context name', () => {
    const report = buildErrorReport(failureOf(new Error('GET failed: Authorization: Bearer abc.def.ghi and token=hunter2 at https://u:pw@host/x')), { crewforge: '0.99.0', info, now });
    for (const leaked of ['abc.def.ghi', 'hunter2', 'u:pw', 'my-secret-context', '10.1.2.3', '/home/u/.kube/config']) expect(report, leaked).not.toContain(leaked);
    expect(report).toContain('[redacted]');
  });

  it('says what it does not know: no connection read yet, an operator not found, a cluster not reachable', () => {
    expect(buildErrorReport(failureOf(new Error('x')), { crewforge: 'dev', now })).toContain('Kubernetes: not read\nKubemoot:   not read');
    const missing = buildErrorReport(failureOf(new Error('x')), { crewforge: 'dev', now, info: { crewforge: 'dev', kubernetes: 'v1.33.0', kubemootMissing: 'no Kubemoot operator found' } });
    expect(missing).toContain('Kubemoot:   no Kubemoot operator found');
    expect(buildErrorReport(failureOf(new Error('x')), { crewforge: 'dev', now, info: { crewforge: 'dev', unreachable: 'down' } })).toContain('Kubernetes: cluster not reachable');
    expect(buildErrorReport(failureOf(new Error('x')), { crewforge: 'dev', now })).toContain('Status:     none');
  });

  it('reads the connection it was told about, and the version of CrewForge', () => {
    useReportSource(() => info, '0.99.7');
    const report = reportFor(failureOf(new Error('x')));
    expect(report).toContain('CrewForge:  0.99.7');
    expect(report).toContain('VS Code:    1.100.0');
    expect(report).toContain('Kubemoot:   0.99.1');
    expect(unreachableFailure('No response from context c. Is the cluster running?').reason).toMatch(/could not reach the cluster/);
  });
});

describe('where the person connected never reaches a report', () => {
  const where: ConnectionInfo = { ...info, context: 'prod-eu-west', server: 'https://k8s.corp.example.com:6443', kubeconfig: '/home/u/.kube/work-config' };
  const messages = [
    new ConnectionError('No response from context prod-eu-west. Is the cluster running?'),
    new ConnectionError('request to https://k8s.corp.example.com:6443/apis failed: connect ECONNREFUSED 10.20.30.40:6443'),
    new Error('relay: dial tcp 10.20.30.40:6443: i/o timeout (context prod-eu-west)'),
    new Error('gateway: GET https://gw.internal.example.net:8443/mcp returned 502 for k8s.corp.example.com:6443'),
    new KubeError('The server at 192.168.1.5 refused', 500, 'read /home/u/.kube/work-config failed; localhost:8001 down'),
  ];
  const leaks = ['prod-eu-west', 'k8s.corp.example.com', '10.20.30.40', 'gw.internal.example.net', '192.168.1.5', '/home/u/.kube/work-config', 'localhost:8001', ':6443', ':8443'];

  it.each(messages.map((m) => [m.message.slice(0, 40), m] as const))('scrubs %s from every field of the report', (_name, err) => {
    const report = buildErrorReport(failureOf(err), { crewforge: '0.99.0', info: where, now });
    for (const leaked of leaks) expect(report, leaked).not.toContain(leaked);
    expect(report).toContain('[address]');
  });

  it('scrubs the title and body of the issue, and keeps the rest of the message', async () => {
    resetFake();
    useReportSource(() => where, '0.99.0');
    await openIssue(failureOf(new ConnectionError('No response from context prod-eu-west. Is the cluster running?')));
    const url = decodeURIComponent(recorded.opened[0]);
    expect(url).not.toContain('prod-eu-west');
    expect(url).toContain('CrewForge error: No response from context [address]. Is the cluster running?');
  });

  it('scrubs by pattern when no connection is known, and leaves versions, times and plain words alone', () => {
    expect(scrubLocation('connect ECONNREFUSED 10.0.0.1:6443 and https://u.example.org/x and a.b.example:8080', undefined)).toBe('connect ECONNREFUSED [address] and [address]/x and [address]');
    expect(scrubLocation('Kubemoot 0.99.1 (chart 0.99.1) at 2026-12-18T10:00:00.000Z, Kubernetes v1.33.0', undefined)).toBe('Kubemoot 0.99.1 (chart 0.99.1) at 2026-12-18T10:00:00.000Z, Kubernetes v1.33.0');
    expect(scrubLocation('a context ab and the word prod', { crewforge: 'x', context: 'ab' })).toBe('a context ab and the word prod');
    expect(scrubLocation('x', undefined)).toBe('x');
  });
});

describe('the issue address', () => {
  it('carries the title and the report, encoded, on the CrewForge repository', () => {
    const url = new URL(issueUrl('Failed\nsecond line', 'line one\nline two'));
    expect(url.origin + url.pathname).toBe(ISSUE_URL);
    expect(url.searchParams.get('title')).toBe('CrewForge error: Failed');
    expect(url.searchParams.get('body')).toBe('line one\nline two');
  });

  it('cuts a long report on code points and says it was cut, never inside a surrogate pair', () => {
    const long = '𝒳'.repeat(4000);
    const url = issueUrl('x', long);
    expect(url.length).toBeLessThanOrEqual(5900 + '%5Breport%20cut%20short%5D'.length + 20);
    const body = new URL(url).searchParams.get('body') ?? '';
    expect(body.endsWith('\n[report cut short]')).toBe(true);
    const kept = body.slice(0, body.length - '\n[report cut short]'.length);
    expect([...kept].every((c) => c === '𝒳')).toBe(true);
    expect(() => issueUrl('x'.repeat(500), long)).not.toThrow();
    expect(new URL(issueUrl('😀'.repeat(200), 'r')).searchParams.get('title')).toBe(`CrewForge error: ${'😀'.repeat(103)}`);
  });
});

describe('where the report is offered', () => {
  beforeEach(() => {
    resetFake();
    useReportSource(() => info, '0.99.0');
    useErrorOutput(undefined);
  });

  it('offers Copy report and Open an issue on every error notification, and acts on the answer', async () => {
    recorded.errorAnswers.push('Copy report');
    await showError(new KubeError('The cluster refused.', 403));
    await vi.waitFor(() => expect(recorded.clipboard).toHaveLength(1));
    expect(recorded.clipboard[0]).toContain('Likely:     Your Kubernetes account is not allowed to do this.');
    recorded.errorAnswers.push('Open an issue');
    await showError(new Error('boom'));
    await vi.waitFor(() => expect(recorded.opened).toHaveLength(1));
    expect(recorded.opened[0]).toContain('https://github.com/kubemoot/vscode-crewforge/issues/new?title=');
  });

  it('puts the report on the first row of a tree failure, whose menu offers the two actions', async () => {
    const rows = errorRows(new KubeError('Cannot read crews.', 500));
    expect(rows[0]).toMatchObject({ context: 'crewforge.errorRow', report: { message: 'Cannot read crews.', status: 500 } });
    await copyReport(rows[0].report!);
    expect(recorded.clipboard[0]).toContain('Status:     500');
    await openIssue(rows[0].report!);
    expect(recorded.opened).toHaveLength(1);
    const refused = errorRows(new ConnectionError('No response from context c.'));
    expect(refused.map((r) => r.text)).toEqual(['No response from context c.', 'Select Kubernetes Context...']);
    expect(refused[1].report).toBeUndefined();
  });
});

describe('the inline action on a failed row', () => {
  it('shows Copy Error Report as an inline button on the failed rows of both views', () => {
    const menus = manifest.contributes.menus['view/item/context'] as { command: string; when: string; group: string }[];
    for (const view of ['crewforge.crews', 'crewforge.sources']) {
      expect(menus.some((m) => m.command === 'crewforge.copyErrorReport' && m.group === 'inline@0' && m.when === `view == ${view} && viewItem == crewforge.errorRow`), view).toBe(true);
    }
    expect(manifest.contributes.commands.find((c) => c.command === 'crewforge.copyErrorReport')).toHaveProperty('icon');
  });
});
