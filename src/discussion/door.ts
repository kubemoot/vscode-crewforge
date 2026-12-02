import { checkName } from '../k8s/paths';
import { KubeError, type KubeTransport } from '../k8s/request';
import { MootDirectory, type MootObject, type MootState } from '../k8s/moot';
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

/** What is missing when the Service of a door is not in the namespace, in plain words. */
function missingText(door: DoorService, namespace: string, crew: string): string {
  if (door.kind === 'moot') return `The Moot's door Service ${door.service} is not in namespace ${namespace}. Check that the Moot is Ready.`;
  return `Crew ${crew} has no gateway service ${door.service} in namespace ${namespace}. Check that the crew is Ready and the namespace is right.`;
}

/** What a person is told when their account may not read the Moot: nothing was sent anywhere. */
export function mootUnreadable(namespace: string): MootUnreadableError {
  return new MootUnreadableError(
    `Your account may not read the Moot of namespace ${namespace}, so CrewForge cannot tell where its door is or how it checks who is asking, and sent nothing. You need get on moots in ${namespace}.`,
  );
}

/** A 403 on reading the Moot, kept apart from a refused port-forward, which has its own words. */
export class MootUnreadableError extends KubeError {
  constructor(message: string) {
    super(message, 403);
    this.name = 'MootUnreadableError';
  }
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

  /** The Service that answers for the crew. Throws, in plain words, for a Moot whose door has no address yet or that the account may not read. */
  async service(namespace: string, crew: string): Promise<DoorService> {
    const ns = checkName('namespace', namespace);
    return this.serviceFor(await this.moots.state(ns), ns, crew);
  }

  /** The Service that answers for the crew, by one reading of the Moot the caller already holds. */
  serviceFor(state: MootState, namespace: string, crew: string): DoorService {
    const ns = checkName('namespace', namespace);
    if (state.kind === 'unreadable') throw mootUnreadable(ns);
    if (state.kind === 'moot') return { kind: 'moot', ...this.mootService(state.moot, ns) };
    return { kind: 'crew', service: `${checkName('crew', crew)}-discussion`, port: GATEWAY_PORT };
  }

  /** A ready pod behind the crew's door, and the container port its Service leads to. */
  async target(namespace: string, crew: string): Promise<Target> {
    return this.targetFor(await this.moots.state(checkName('namespace', namespace)), namespace, crew);
  }

  /**
   * A ready pod behind the crew's door, from one reading of the Moot the caller holds, so the door
   * and the identity chosen for it come from the same answer. A Moot that could not be read (403)
   * names no door at all: a crew's own gateway is used only when the read says there is no Moot.
   */
  async targetFor(state: MootState, namespace: string, crew: string): Promise<Target> {
    const door = this.serviceFor(state, namespace, crew);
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
