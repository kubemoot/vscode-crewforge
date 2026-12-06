import * as vscode from 'vscode';
import { Doors } from './discussion/door';
import { GatewayClient, kubeconfigBearer, type CallerSettings, type GatewayTransport } from './discussion/gateway';
import { bearerSourceFor, CrewIdentity, DEFAULT_CLIENT_ID } from './identity/crewIdentity';
import { currentProvider } from './identity/runtime';
import { loadKubeconfig } from './k8s/kubeconfig';
import type { NamespaceScope } from './k8s/crews';
import { MootDirectory } from './k8s/moot';
import { KubeClient } from './k8s/request';
import type { YamlFormat } from './source/manifests';
import { trimEnd } from './text';

/** The cluster CrewForge talks to: which kubeconfig, which context, and a client for it. */
export interface Connection {
  source: string;
  context: string;
  client: KubeClient;
  /** The API server's URL, from the kubeconfig's current cluster. */
  server?: string;
  /** The user the kubeconfig's context names: who the Kubernetes token acts as. */
  user?: string;
  /** The namespace the kubeconfig's context sets, as `kubectl config set-context --namespace` does. */
  namespace?: string;
  /**
   * A client for the door that answers for a crew (its namespace's Moot door), reached over a
   * port-forward so the request carries the caller's token. Close it with the chat that uses it.
   */
  gateway?: (namespace: string, crew: string) => GatewayTransport;
  /** How a door knows who is asking: the person's sign-in at the identity provider the namespace's Moot names. */
  identity?: CrewIdentity;
  /** Where each crew's door is, read from the namespace's Moot. */
  doors?: Doors;
}

/** The client id CrewForge presents to an identity provider: a public client, with no secret. */
export function oidcClientId(): string {
  return vscode.workspace.getConfiguration('crewforge').get<string>('oidcClientId', DEFAULT_CLIENT_ID).trim() || DEFAULT_CLIENT_ID;
}

/** Who CrewForge is at a crew's gateway, from the settings. */
export function callerSettings(): CallerSettings {
  const settings = vscode.workspace.getConfiguration('crewforge');
  return {
    tokenServiceAccount: settings.get<string>('tokenServiceAccount', '').trim(),
    tokenAudiences: settings.get<string[]>('tokenAudiences', []).map((a) => a.trim()).filter((a) => a !== ''),
  };
}

/** Connects with the settings, or with an explicit context (to continue a saved conversation). */
export function connect(contextOverride?: string): Connection {
  const settings = vscode.workspace.getConfiguration('crewforge');
  const { source, config } = loadKubeconfig(settings.get<string>('kubeconfig', ''), contextOverride ?? settings.get<string>('context', ''));
  const client = new KubeClient(config);
  const provider = currentProvider();
  const user = config.getContextObject(config.getCurrentContext())?.user || undefined;
  const moots = new MootDirectory(client);
  const doors = new Doors(client, moots);
  const identity = provider && new CrewIdentity(client, provider, oidcClientId, Date.now, moots, user, async () => {
    const serviceAccount = callerSettings().tokenServiceAccount;
    return serviceAccount ? { serviceAccount, token: true } : { token: (await kubeconfigBearer(config)) !== undefined };
  });
  return {
    source,
    context: config.getCurrentContext(),
    client,
    server: config.getCurrentCluster()?.server,
    namespace: config.getContextObject(config.getCurrentContext())?.namespace || undefined,
    user,
    identity,
    doors,
    gateway: (namespace, crew) =>
      new GatewayClient(client, config, namespace, crew, callerSettings(), doors, undefined, identity && bearerSourceFor(identity, crew)),
  };
}

/** The setting entry that shows every namespace you can read. */
export const ALL_NAMESPACES = '*';

/**
 * The namespaces to show crews from. The `crewforge.namespaces` setting wins when it lists
 * any (`*` there means every namespace). Left empty, the kubeconfig context's namespace is
 * the default, so a view opens with a call or two instead of reading the whole cluster
 * through a slow tunnel; with no namespace in the context, every namespace is read, in one call.
 */
export function namespaceScope(connection: Pick<Connection, 'namespace'>): NamespaceScope {
  const listed = vscode.workspace.getConfiguration('crewforge').get<string[]>('namespaces', []).map((n) => n.trim()).filter((n) => n !== '');
  if (listed.includes(ALL_NAMESPACES)) return { namespaces: [] };
  if (listed.length > 0) return { namespaces: listed };
  return connection.namespace ? { namespaces: [connection.namespace], implicit: true } : { namespaces: [] };
}

export function streamTimeoutMs(): number {
  const seconds = vscode.workspace.getConfiguration('crewforge').get<number>('streamTimeoutSeconds', 600);
  return Math.max(60, seconds) * 1000;
}

export function dashboardUrl(): string {
  return vscode.workspace.getConfiguration('crewforge').get<string>('dashboardUrl', '').trim();
}

/** The dashboard URL without a trailing slash, for building paths on it; empty when unset. */
export function dashboardBase(): string {
  return trimEnd(dashboardUrl(), '/');
}

/** How the YAML views write objects: `kyaml` when the setting says so, otherwise block YAML. */
export function yamlFormat(): YamlFormat {
  return vscode.workspace.getConfiguration('crewforge').get<string>('yamlFormat', 'yaml') === 'kyaml' ? 'kyaml' : 'yaml';
}
