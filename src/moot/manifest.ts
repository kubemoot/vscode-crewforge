import { nameProblem } from '../k8s/paths';
import type { MootObject } from '../k8s/moot';
import { dumpYaml, isKubemoot, KUBEMOOT_GROUP, parseManifests, type Manifest, type YamlFormat } from '../source/manifests';
import { normalizeForDiff } from '../source/normalize';

export const MOOT_KIND = 'Moot';

/** What a new Moot manifest says; the empty Moot is a valid one, and the sign-in and the pattern for its space are edits to the manifest. */
export interface MootDraft {
  /** The Moot's name: the project's. */
  name: string;
}

/** The Moot a draft describes, as an object. */
export function mootObject(draft: MootDraft): Manifest {
  return { apiVersion: `${KUBEMOOT_GROUP}/v1alpha1`, kind: MOOT_KIND, metadata: { name: draft.name }, spec: {} };
}

const HEADER = '# A Moot: a project\'s door, who may ask, and what its crews share. It is cluster scoped and named for the project;\n# the operator sets it up. Crews narrow who may ask; they never widen it.\n';

/** What a new manifest says in comments about the two things a person may add before applying it. */
const NEW_HINT = `# To make the door ask people to sign in, replace spec: {} with:
# spec:
#   door:
#     access:
#       oidc:
#         issuerURL: https://idp.example.org
#         audience: the door's client id at that provider
#         caBundle: the PEM of the provider's certificate authority, only when it has a private one
# To name the Moot's own space, set spec.namespacePattern, with one * for the name (for example moot-*).
`;

/** A new Moot manifest as YAML, with a comment that says what it is and how to add a sign-in. */
export function mootYaml(draft: MootDraft, format: YamlFormat = 'yaml'): string {
  return format === 'kyaml' ? dumpYaml(mootObject(draft), format) : HEADER + NEW_HINT + dumpYaml(mootObject(draft), format);
}

/** A live Moot as an editable manifest: the server's fields and status dropped, as Compare with Live shows it. */
export function editableMootYaml(moot: MootObject, format: YamlFormat = 'yaml'): string {
  const manifest: Manifest = { apiVersion: `${KUBEMOOT_GROUP}/v1alpha1`, kind: MOOT_KIND, ...(moot as object), metadata: { ...(moot.metadata as object) } } as Manifest;
  return (format === 'kyaml' ? '' : HEADER) + dumpYaml(normalizeForDiff(manifest), format);
}

/** The Moot a text holds, or why it cannot be applied: it must hold one Moot with a name and no namespace (a Moot is cluster scoped). */
export function mootProblem(text: string): { problem: string } | { moot: Manifest } {
  let manifests: Manifest[];
  try {
    manifests = parseManifests(text);
  } catch (err) {
    return { problem: `The file is not valid YAML: ${err instanceof Error ? err.message.split('\n')[0] : String(err)}` };
  }
  const found = manifests.filter((m) => isKubemoot(m) && m.kind === MOOT_KIND);
  if (found.length === 0) return { problem: 'The file holds no Moot (apiVersion kubemoot.ai/v1alpha1, kind Moot).' };
  if (found.length > 1 || manifests.length > 1) return { problem: 'The file holds more than one object. Apply a Moot from a file that holds only it.' };
  const [moot] = found;
  if (moot.metadata.namespace) return { problem: 'A Moot is cluster scoped: remove metadata.namespace. The operator sets the Moot up.' };
  const bad = nameProblem('Moot name', moot.metadata.name);
  return bad ? { problem: bad } : { moot };
}

/** An issuer URL a door can be signed in at: https, with a host, no credentials. */
export function issuerProblem(value: string): string | undefined {
  const v = value.trim();
  if (!v) return 'Enter the issuer URL, such as https://dex.example.org.';
  if (/[\n\r]/.test(v)) return 'The issuer URL is one line.';
  try {
    const url = new URL(v);
    if (url.protocol !== 'https:') return 'The issuer URL starts with https://.';
    if (url.username || url.password) return 'The issuer URL carries no credentials.';
    return undefined;
  } catch {
    return 'Enter a full URL, such as https://dex.example.org.';
  }
}

/** An audience: the client id the door's tokens are issued for; one line, no spaces. */
export function audienceProblem(value: string): string | undefined {
  const v = value.trim();
  if (!v) return 'Enter the audience, the client id the door checks tokens for.';
  return /\s/.test(v) ? 'The audience has no spaces.' : undefined;
}
