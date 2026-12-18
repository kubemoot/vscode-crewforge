import type { KubeTransport } from '../k8s/request';
import type { PromptFile } from './model';

/** What the operator recorded about the order of an agent's system files: each file's place in system.txt, and system.txt itself. */
export interface OperatorOrder {
  /** File name to its place, from 1; empty when the operator records none. */
  positions: Record<string, number>;
  /** The agent's assembled system.txt; absent when it could not be read. */
  system?: string;
}

/** How far the order of the system files can be trusted. */
export type OrderState = 'numbered' | 'unknown' | 'unverified';

export const ORDER_UNKNOWN = 'Order unknown: this operator does not record positions.';
export const ORDER_UNVERIFIED = "Order unverified: the files joined in the recorded order differ from the agent's system.txt.";

/** The order of a set of system files: the files in the order to list them, their numbers (only when the order is verified), and what to say about it. */
export interface SystemOrder {
  state: OrderState;
  files: PromptFile[];
  numbers: Map<PromptFile, number>;
  note: string;
}

const SEPARATOR = '\n\n';

const placeOf = (positions: Record<string, number>, f: PromptFile): number | undefined => {
  const place = positions[f.file];
  return Number.isInteger(place) && place > 0 ? place : undefined;
};

/**
 * The numbers of the system files are the operator's own: the position it wrote for each file into layers.json. CrewForge
 * keeps no ordering of the system files; `listed` is only the order to list files in when the operator says nothing (the
 * containment order of the layers, which is not a claim about system.txt). The recorded order is trusted only when every file
 * has a position and the files joined with a blank line between them equal system.txt.
 */
export function systemOrder(listed: PromptFile[], recorded?: OperatorOrder): SystemOrder {
  const unknown = (): SystemOrder => ({ state: 'unknown', files: listed, numbers: new Map(), note: ORDER_UNKNOWN });
  if (listed.length === 0 || !recorded) return unknown();
  const places = listed.map((f) => placeOf(recorded.positions, f));
  if (places.some((p) => p === undefined)) return unknown();
  const ordered = listed.map((f, i) => ({ f, place: places[i] as number })).sort((a, b) => a.place - b.place);
  const joined = ordered.map((o) => o.f.body).join(SEPARATOR).trim();
  if (recorded.system === undefined || joined !== recorded.system.trim()) return { state: 'unverified', files: ordered.map((o) => o.f), numbers: new Map(), note: ORDER_UNVERIFIED };
  return { state: 'numbered', files: ordered.map((o) => o.f), numbers: new Map(ordered.map((o) => [o.f, o.place])), note: '' };
}

/** The positions in a layers.json text: each entry's `position` when it is a whole number from 1; nothing for an entry without one. */
export function positionsOf(layersJson: string | undefined): Record<string, number> {
  if (!layersJson) return {};
  try {
    const parsed: unknown = JSON.parse(layersJson);
    if (parsed === null || typeof parsed !== 'object') return {};
    const out: Record<string, number> = {};
    for (const [file, entry] of Object.entries(parsed)) {
      const place = (entry as { position?: unknown } | null)?.position;
      if (typeof place === 'number' && Number.isInteger(place) && place > 0) out[file] = place;
    }
    return out;
  } catch {
    return {};
  }
}

/** Reads what the operator recorded for each agent: its `<agent>-policy` ConfigMap, the prompt (never a Secret). An agent whose ConfigMap cannot be read has no recorded order. */
export async function readOrders(client: KubeTransport, namespace: string, agents: string[]): Promise<Record<string, OperatorOrder>> {
  const read = async (agent: string): Promise<[string, OperatorOrder] | undefined> => {
    try {
      const name = encodeURIComponent(`${agent}-policy`);
      const map = JSON.parse(await client.request('GET', `/api/v1/namespaces/${encodeURIComponent(namespace)}/configmaps/${name}`)) as { data?: Record<string, string> };
      return [agent, { positions: positionsOf(map.data?.['layers.json']), system: map.data?.['system.txt'] }];
    } catch {
      return undefined;
    }
  };
  return Object.fromEntries((await Promise.all(agents.map(read))).filter((e): e is [string, OperatorOrder] => e !== undefined));
}
