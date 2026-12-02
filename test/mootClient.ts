import { KubeError, type KubeTransport } from '../src/k8s/request';

/** A transport that answers each GET path from a table: a body, or an error; an unlisted path is a 404. */
export class PathTransport implements KubeTransport {
  calls: string[] = [];
  constructor(public answers: Record<string, string | Error> = {}) {}

  async request(method: string, path: string): Promise<string> {
    this.calls.push(`${method} ${path}`);
    const answer = this.answers[path];
    if (answer instanceof Error) throw answer;
    if (answer === undefined) throw new KubeError(`${path} not found`, 404);
    return answer;
  }

  stream(): Promise<void> {
    return Promise.reject(new Error('PathTransport does not stream'));
  }
}

export const MOOT_PATH = '/apis/kubemoot.ai/v1alpha1/namespaces/team-a/moots/moot';

/** A Moot of namespace team-a that is reachable at the given status address and, optionally, signs people in. */
export function moot(doorAddress: string | undefined, oidc?: Record<string, unknown>, extra: Record<string, unknown> = {}): string {
  return JSON.stringify({
    apiVersion: 'kubemoot.ai/v1alpha1',
    kind: 'Moot',
    metadata: { name: 'moot', namespace: 'team-a', creationTimestamp: '2026-12-01T00:00:00Z', ...extra },
    spec: oidc ? { door: { access: { oidc } } } : {},
    status: { ...(doorAddress ? { doorAddress } : {}), conditions: [{ type: 'Ready', status: 'True' }], crews: [{ name: 'demo', lifetime: 'standing' }] },
  });
}

/** A Service and a ready pod behind it, as the API server answers for finding a door. */
export function serviceAndPod(namespace: string, service: string, port = 80, targetPort = 8080): Record<string, string> {
  return {
    [`/api/v1/namespaces/${namespace}/services/${service}`]: JSON.stringify({ spec: { selector: { app: service }, ports: [{ port, targetPort }] } }),
    [`/api/v1/namespaces/${namespace}/pods?labelSelector=app%3D${service}`]: JSON.stringify({
      items: [{ metadata: { name: `${service}-0` }, status: { phase: 'Running', conditions: [{ type: 'Ready', status: 'True' }] } }],
    }),
  };
}
