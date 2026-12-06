import { describe, expect, it } from 'vitest';
import { readReport, reportPath } from '../src/fitness/report';
import type { KubeTransport } from '../src/k8s/request';

const client = (requestBinary?: (path: string, max: number) => Promise<{ status: number; body: Buffer }>): KubeTransport => ({ request: async () => '', requestBinary }) as unknown as KubeTransport;
const replying = (status: number) => client(async () => ({ status, body: Buffer.from('xlsx') }));

describe('reportPath', () => {
  it('names the suite under the reports API and refuses a namespace that is not a name', () => {
    expect(reportPath('team-a', 's 1')).toBe('/apis/reports.kubemoot.ai/v1alpha1/namespaces/team-a/crewfitnesssuites/s%201/report');
    expect(() => reportPath('Bad Name', 's')).toThrow('not a valid Kubernetes name');
  });
});

describe('readReport', () => {
  it('returns the bytes on any 2xx', async () => {
    for (const status of [200, 204, 299]) expect(await readReport(replying(status), 'team-a', 's')).toEqual({ bytes: Buffer.from('xlsx') });
  });

  it('says in words what 403, 404, 503 and any other status mean', async () => {
    expect(await readReport(replying(403), 'team-a', 's')).toEqual({ problem: expect.stringContaining('needs get on crewfitnesssuites/report') });
    for (const status of [404, 503]) expect(await readReport(replying(status), 'team-a', 's')).toEqual({ problem: expect.stringContaining('reports API is not served') });
    expect(await readReport(replying(500), 'team-a', 's')).toEqual({ problem: 'The cluster answered 500 for the report of s.' });
    expect(await readReport(replying(302), 'team-a', 's')).toEqual({ problem: 'The cluster answered 302 for the report of s.' });
  });

  it('says so when the connection cannot download, and turns a throw or a bad namespace into a problem with secrets taken out', async () => {
    expect(await readReport(client(), 'team-a', 's')).toEqual({ problem: expect.stringContaining('cannot download files') });
    const thrown = await readReport(client(async () => Promise.reject(new Error('failed with Bearer abc.def and token=zzz'))), 'team-a', 's');
    expect(thrown).toEqual({ problem: expect.stringContaining('Could not read the report of s: failed with') });
    expect(JSON.stringify(thrown)).not.toMatch(/abc\.def|zzz/);
    expect(await readReport(replying(200), 'Bad Name', 's')).toEqual({ problem: expect.stringContaining('not a valid Kubernetes name') });
    expect(await readReport(client(async () => Promise.reject('plain')), 'team-a', 's')).toEqual({ problem: 'Could not read the report of s: plain' });
  });
});
