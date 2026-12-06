/** Where the docs say how a crew's door checks who is asking, and the title the link to it carries. */
export const IDENTITY_DOCS = 'https://kubemoot.org/docs/concepts/who-is-asking/';
export const IDENTITY_DOCS_TITLE = 'Read: Who is asking';

/** What a person needs before asking a crew whose Moot has no sign-in and whose kubeconfig holds no token, in plain words. */
export const NO_TOKEN_NOTE =
  'The Moot door has no token to check: your kubeconfig signs in with a certificate. For a try-out, edit the Moot to let anyone who can reach the door ask. Otherwise set up an identity for the Moot (people sign in at an identity provider), or name a ServiceAccount you may create tokens for.';
