import { nameProblem } from '../k8s/paths';
import type { MootObject } from '../k8s/moot';
import { dumpYaml, isKubemoot, KUBEMOOT_GROUP, parseManifests, type Manifest, type YamlFormat } from '../source/manifests';
import { normalizeForDiff } from '../source/normalize';

export const MOOT_KIND = 'Moot';

/** What a new Moot manifest says; every part is optional, and the empty Moot is a valid one. */
export interface MootDraft {
  /** The Moot's name: the project's. */
  name: string;
  /** Names the namespace the operator makes: one `*` stands for the name. Unset uses the install's default. */
  namespacePattern?: string;
  /** Where people sign in at the door. With the audience, it makes the door ask for a sign-in. */
  issuerURL?: string;
  audience?: string;
  /** PEM of the certificate authority of a provider with a private one. */
  caBundle?: string;
}

/** The Moot a draft describes, as an object. */
export function mootObject(draft: MootDraft): Manifest {
  const oidc = draft.issuerURL && draft.audience ? { issuerURL: draft.issuerURL, audience: draft.audience, ...(draft.caBundle ? { caBundle: draft.caBundle } : {}) } : undefined;
  return {
    apiVersion: `${KUBEMOOT_GROUP}/v1alpha1`,
    kind: MOOT_KIND,
    metadata: { name: draft.name },
    spec: { ...(draft.namespacePattern ? { namespacePattern: draft.namespacePattern } : {}), ...(oidc ? { door: { access: { oidc } } } : {}) },
  };
}

const HEADER = '# A Moot: a project\'s door, who may ask, and what its crews share. It is cluster scoped and named for the project;\n# the operator makes its namespace. Crews narrow who may ask; they never widen it.\n';

/** A new Moot manifest as YAML, with a comment that says what it is. */
export function mootYaml(draft: MootDraft, format: YamlFormat = 'yaml'): string {
  return format === 'kyaml' ? dumpYaml(mootObject(draft), format) : HEADER + dumpYaml(mootObject(draft), format);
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
  if (moot.metadata.namespace) return { problem: 'A Moot is cluster scoped: remove metadata.namespace. The operator makes its namespace.' };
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
