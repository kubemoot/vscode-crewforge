import { checkName } from '../k8s/paths';
import type { KubeTransport } from '../k8s/request';
import { MootDirectory, type MootObject } from '../k8s/moot';
import { GATEWAY_PORT, resolveServiceTarget, type Target } from './target';

/**
 * The Service of a Moot's door. It is the Service the operator creates for every Moot, and it is
 * used only when the address in the Moot's status is not an in-cluster Service address (an install
 * that publishes the door at a Gateway name), since a port-forward needs a Service to forward to.
 */
export const MOOT_DOOR_SERVICE = 'moot-door';

/** The Service behind a door, and the port of it a client reaches. */
export interface DoorService {
  /** Whether a Moot answers for the crew, or the crew keeps a gateway of its own (a namespace with no Moot). */
  kind: 'moot' | 'crew';
  service: string;
  port: number;
}

const DEFAULT_PORTS: Record<string, number> = { 'http:': GATEWAY_PORT, 'https:': 443 };

/**
 * The Service a Moot's `status.doorAddress` names, as `http://moot-door.<namespace>.svc[.cluster.local][:port]`.
 * The address is the operator's own record of where the door is, and the Service is always the Moot's
 * door Service of this namespace; a host that is not a Service (the install's Gateway name) leads to
 * the same Service on its own port.
 */
export function serviceOfAddress(address: string, namespace: string): { service: string; port: number } {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    throw new Error(`The Moot in namespace ${namespace} names a door address CrewForge cannot read: ${address}`);
  }
  const labels = url.hostname.split('.');
  const tail = labels.slice(2).join('.');
  const inCluster = labels.length >= 3 && (tail === 'svc' || tail === 'svc.cluster.local');
  if (!inCluster) return { service: MOOT_DOOR_SERVICE, port: GATEWAY_PORT };
  if (labels[1] !== namespace) throw new Error(`The Moot in namespace ${namespace} names a door in another namespace (${labels[1]}), which CrewForge will not reach.`);
  // The operator names the door Service of every Moot the same; any other Service would be sent a person's token for nothing the Moot did.
  if (labels[0] !== MOOT_DOOR_SERVICE) throw new Error(`The Moot in namespace ${namespace} names the Service ${labels[0]} as its door, not ${MOOT_DOOR_SERVICE}, which CrewForge will not reach.`);
  const port = url.port ? Number(url.port) : (DEFAULT_PORTS[url.protocol] ?? GATEWAY_PORT);
  return { service: MOOT_DOOR_SERVICE, port };
}

/** The hint added to a missing crew gateway when the namespace's Moot could not be read. */
const UNREADABLE_HINT = " If the namespace has a Moot, your account may not read it: the door's address is in the Moot's status, so it needs get on moots.";

/** What is missing when the Service of a door is not in the namespace, in plain words. */
function missingText(door: DoorService & { unreadable?: boolean }, namespace: string, crew: string): string {
  if (door.kind === 'moot') return `The Moot's door Service ${door.service} is not in namespace ${namespace}. Check that the Moot is Ready.`;
  const hint = door.unreadable ? UNREADABLE_HINT : '';
  return `Crew ${crew} has no gateway service ${door.service} in namespace ${namespace}. Check that the crew is Ready and the namespace is right.${hint}`;
}

/**
 * Where a crew's door is: the Moot's door when the namespace has a Moot (the address from the
 * Moot's status, never a name worked out from the crew), else the crew's own gateway Service
 * `<crew>-discussion` in a namespace with no Moot.
 */
export class Doors {
  constructor(
    private readonly api: KubeTransport,
    readonly moots: MootDirectory = new MootDirectory(api),
  ) {}

  /** The Service that answers for the crew. Throws, in plain words, for a Moot whose door has no address yet. */
  async service(namespace: string, crew: string): Promise<DoorService & { unreadable?: boolean }> {
    const ns = checkName('namespace', namespace);
    const state = await this.moots.state(ns);
    if (state.kind === 'moot') return { kind: 'moot', ...this.mootService(state.moot, ns) };
    return { kind: 'crew', service: `${checkName('crew', crew)}-discussion`, port: GATEWAY_PORT, ...(state.kind === 'unreadable' ? { unreadable: true } : {}) };
  }

  /** A ready pod behind the crew's door, and the container port its Service leads to. */
  async target(namespace: string, crew: string): Promise<Target> {
    const door = await this.service(namespace, crew);
    return resolveServiceTarget(this.api, {
      namespace,
      service: door.service,
      port: door.port,
      missing: missingText(door, namespace, crew),
      notReady: door.kind === 'moot' ? 'Check that the Moot is Ready.' : 'Check that the crew is Ready.',
    });
  }

  private mootService(moot: MootObject, namespace: string): { service: string; port: number } {
    const address = moot.status?.doorAddress?.trim();
    if (!address) throw new Error(`The Moot in namespace ${namespace} has no door address yet (status.doorAddress is empty). Check that the Moot is Ready.`);
    return serviceOfAddress(address, namespace);
  }
}
