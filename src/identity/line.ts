import type { IdentityView } from './crewIdentity';

/** The host of an issuer URL, or the text itself when it is not a URL. */
export function issuerHost(issuerURL: string): string {
  try {
    return new URL(issuerURL).host;
  } catch {
    return issuerURL;
  }
}

/** The account a sign-in names without the " (host)" CrewForge adds to its label, since the line says the host itself. */
function accountName(who: string, host: string): string {
  const suffix = ` (${host})`;
  return who.endsWith(suffix) ? who.slice(0, -suffix.length) : who;
}

/** What the identity line says and whether it offers Sign In: who CrewForge acts as at the Moot's door. It holds no token. */
export function identityLine(view: IdentityView | undefined): { text: string; signIn: boolean } | undefined {
  if (!view) return undefined;
  if (view.mode === 'blocked') return { text: `No token is sent: ${view.reason}`, signIn: false };
  if (view.mode === 'kubernetes' && view.serviceAccount) return { text: `Asking as the ServiceAccount ${view.serviceAccount}`, signIn: false };
  if (view.mode === 'kubernetes') return { text: view.user ? `Acting as your kubeconfig user ${view.user}` : 'Acting as your kubeconfig user', signIn: false };
  const host = issuerHost(view.issuerURL);
  if (!view.signedIn) return { text: 'Not signed in', signIn: true };
  return { text: `Signed in as ${view.who ? accountName(view.who, host) : 'your account'} at ${host}`, signIn: false };
}
