import type { OidcAuthenticationProvider } from './authProvider';

let provider: OidcAuthenticationProvider | undefined;

/** The provider the extension registered at activation; connections made before that have no sign-in. */
export function setProvider(p: OidcAuthenticationProvider | undefined): void {
  provider = p;
}

export function currentProvider(): OidcAuthenticationProvider | undefined {
  return provider;
}
