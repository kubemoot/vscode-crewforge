import type { Connection } from '../connection';
import type { MootObject } from '../k8s/moot';
import { accessOf, type IdentityView } from './crewIdentity';

/** Who CrewForge acts as at a Moot's door, as the Moot's page says: its sign-in when the door takes one, else the kubeconfig user. */
export async function mootIdentity(connection: Pick<Connection, 'identity' | 'user'>, moot?: MootObject): Promise<IdentityView> {
  const access = accessOf(moot);
  if (connection.identity) return connection.identity.viewOf(access);
  if (access.kind === 'oidc') return { mode: 'oidc', issuerURL: access.target.issuerURL, signedIn: false };
  if (access.kind === 'blocked') return { mode: 'blocked', reason: access.reason };
  return { mode: 'kubernetes', ...(connection.user ? { user: connection.user } : {}) };
}
