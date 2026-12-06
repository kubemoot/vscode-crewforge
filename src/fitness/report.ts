import { redact } from '../redact';
import { errorText } from '../views/errors';
import { REPORTS_PATH } from '../memory/relay';
import { checkName } from '../k8s/paths';
import type { KubeTransport } from '../k8s/request';

/** The workbook of a suite run is at most this many bytes; a larger answer is refused rather than held in memory. */
const MAX_REPORT_BYTES = 64 * 1024 * 1024;

/** Where the Kubemoot reports API serves a suite's results workbook, behind the API server, so the kubeconfig's own access is the only one used. */
export function reportPath(namespace: string, suite: string): string {
  return `${REPORTS_PATH}/namespaces/${checkName('namespace', namespace)}/crewfitnesssuites/${encodeURIComponent(suite)}/report`;
}

/** The workbook's bytes, or why they could not be read in words a person can act on. */
export async function readReport(client: KubeTransport, namespace: string, suite: string): Promise<{ bytes: Buffer } | { problem: string }> {
  if (!client.requestBinary) return { problem: 'This connection cannot download files, so the report cannot be saved from here.' };
  try {
    const reply = await client.requestBinary(reportPath(namespace, suite), MAX_REPORT_BYTES);
    if (reply.status >= 200 && reply.status < 300) return { bytes: reply.body };
    if (reply.status === 404 || reply.status === 503) return { problem: 'The Kubemoot reports API is not served on this cluster, or the report is not ready yet. The answers are kept in the Kubemoot object store.' };
    if (reply.status === 403) return { problem: `Your account may not read the report of ${suite}: it needs get on crewfitnesssuites/report in the reports.kubemoot.ai group.` };
    return { problem: `The cluster answered ${reply.status} for the report of ${suite}.` };
  } catch (err) {
    return { problem: `Could not read the report of ${suite}: ${redact(errorText(err))}` };
  }
}
