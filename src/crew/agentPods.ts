import { checkName } from '../k8s/paths';
import type { KubeTransport } from '../k8s/request';
import type { AgentInfo } from './details';

/** The label the operator puts on an Agent's pods; its value is the Agent's name. */
const AGENT_LABEL = 'kubemoot.ai/agent';

interface PodList {
  items?: { metadata?: { labels?: Record<string, string>; deletionTimestamp?: string }; status?: { conditions?: { type?: string; status?: string }[] } }[];
}

/** The agents of a namespace that have a pod whose Ready condition is True; undefined when the pods cannot be read. */
export async function agentsWithReadyPod(client: KubeTransport, namespace: string): Promise<Set<string> | undefined> {
  try {
    const list = JSON.parse(await client.request('GET', `/api/v1/namespaces/${checkName('namespace', namespace)}/pods?labelSelector=${encodeURIComponent(AGENT_LABEL)}`)) as PodList;
    const ready = (list.items ?? [])
      .filter((p) => !p.metadata?.deletionTimestamp && p.status?.conditions?.some((c) => c.type === 'Ready' && c.status === 'True'))
      .map((p) => p.metadata?.labels?.[AGENT_LABEL])
      .filter((n): n is string => !!n);
    return new Set(ready);
  } catch {
    return undefined;
  }
}

/**
 * An Agent's status.ready is the operator's report, not proof that its pod is Ready: an agent counts ready only when the
 * pod's own Ready condition says so too. When the pods cannot be read the operator's report stands.
 */
export async function confirmedByPods(client: KubeTransport, namespace: string, agents: AgentInfo[]): Promise<AgentInfo[]> {
  const ready = await agentsWithReadyPod(client, namespace);
  if (!ready) return agents;
  return agents.map((a) => (a.ready && !ready.has(a.name) ? { ...a, ready: false, phase: a.phase ?? 'pod not ready' } : a));
}
