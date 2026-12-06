import { mootNameProblem } from '../k8s/paths';
import type { MootObject } from '../k8s/moot';
import { dumpYaml, isKubemoot, KUBEMOOT_GROUP, parseManifests, type Manifest, type YamlFormat } from '../source/manifests';
import { normalizeForDiff } from '../source/normalize';

export const MOOT_KIND = 'Moot';

/** What a new Moot manifest says; the empty Moot is a valid one, and the sign-in and the pattern for its space are edits to the manifest. */
export interface MootDraft {
  /** The Moot's name: the project's. */
  name: string;
  /** Lets anyone who can reach the door ask, as kmctl's scaffolded Moot does for a try-out; off writes no access rule at all. */
  allowAnonymous?: boolean;
}

/** What a try-out Moot's anonymous access says to a person, the words kmctl's scaffold carries beside the same setting. */
export const ANONYMOUS_LABEL = 'Let anyone who can reach the door ask (for a try-out)';
export const ANONYMOUS_WARNING = 'For a try-out on your own cluster. It lets anyone who can reach the door ask, which a kubeconfig with no bearer token (a kind cluster, a client certificate) needs. Before anyone else can reach the Moot\'s space, turn it off and set an identity: a sign-in address, or Kubernetes tokens checked. See "Who Is Asking" in the Kubemoot docs.';

/** The Moot a draft describes, as an object. */
export function mootObject(draft: MootDraft): Manifest {
  return { apiVersion: `${KUBEMOOT_GROUP}/v1alpha1`, kind: MOOT_KIND, metadata: { name: draft.name }, spec: draft.allowAnonymous ? { door: { access: { allowAnonymous: true } } } : {} };
}

const HEADER = '# A Moot: a project\'s door, who may ask, and what its crews share. It is cluster scoped and named for the project;\n# the operator sets it up. Crews narrow who may ask; they never widen it.\n';

/** What the manifest of a Moot with no sign-in says in comments about the two things a person may add: the sign-in, and the pattern for its space. */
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

/** A live Moot as an editable manifest: the server's fields and status dropped, as Compare with Live shows it; one without a sign-in carries comments that show how to add it. */
export function editableMootYaml(moot: MootObject, format: YamlFormat = 'yaml'): string {
  const manifest: Manifest = { apiVersion: `${KUBEMOOT_GROUP}/v1alpha1`, kind: MOOT_KIND, ...(moot as object), metadata: { ...(moot.metadata as object) } } as Manifest;
  const door = (moot.spec as { door?: unknown } | undefined)?.door;
  const hint = door ? '' : NEW_HINT;
  return (format === 'kyaml' ? '' : HEADER + hint) + dumpYaml(normalizeForDiff(manifest), format);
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
  const bad = mootNameProblem(moot.metadata.name);
  return bad ? { problem: bad } : { moot };
}

/** An issuer URL a door can be signed in at: https, with a host, no credentials. */
export function issuerProblem(value: string): string | undefined {
  const v = value.trim();
  if (!v) return 'Enter the sign-in address, with its scheme and host.';
  if (/[\n\r]/.test(v)) return 'The sign-in address is one line.';
  try {
    const url = new URL(v);
    if (url.protocol !== 'https:') return 'The sign-in address uses https.';
    if (url.username || url.password) return 'The sign-in address carries no credentials.';
    return undefined;
  } catch {
    return 'Enter a full URL, with its scheme and host.';
  }
}

/** An audience: the client id the door's tokens are issued for; one line, no spaces. */
export function audienceProblem(value: string): string | undefined {
  const v = value.trim();
  if (!v) return 'Enter the sign-in client id, the one the door checks tokens for.';
  return /\s/.test(v) ? 'The sign-in client id has no spaces.' : undefined;
}

/** What the Edit Moot form holds: the three things a person sets on a Moot. */
export interface MootEdits {
  pattern: string;
  issuer: string;
  audience: string;
  /** The Secret that holds the key the door hashes tokens with; the CRD requires one with a sign-in. */
  hashKey: string;
  /** Anyone who can reach the door may ask without signing in. */
  anonymous?: boolean;
}

type OidcSpec = { issuerURL?: unknown; audience?: unknown };

/** The form's starting answers, from the Moot as the cluster holds it. */
export function editsOf(moot: MootObject): MootEdits {
  const spec = (moot.spec ?? {}) as { namespacePattern?: unknown; door?: { hashKeySecretRef?: { name?: unknown }; access?: { oidc?: OidcSpec } } };
  const text = (v: unknown): string => (typeof v === 'string' ? v : '');
  const oidc = spec.door?.access?.oidc;
  return { pattern: text(spec.namespacePattern), issuer: text(oidc?.issuerURL), audience: text(oidc?.audience), hashKey: text(spec.door?.hashKeySecretRef?.name), anonymous: allowsAnonymous(moot) };
}

/** True when the Moot lets people ask without signing in. */
export function allowsAnonymous(moot: MootObject): boolean {
  const door = ((moot.spec ?? {}) as { door?: { access?: { allowAnonymous?: unknown } } }).door;
  return door?.access?.allowAnonymous === true;
}

/** Sets a value in a record when it is not empty, else drops the key. */
function setOrDrop(record: Record<string, unknown>, key: string, value: unknown): void {
  if (value === undefined) delete record[key];
  else record[key] = value;
}

/** The access rules with the form's anonymous choice and sign-in applied; the rest of the access kept. */
function accessWith(door: { access?: Record<string, unknown> }, edits: MootEdits): Record<string, unknown> {
  const access = { ...(door.access ?? {}) };
  if (edits.anonymous !== undefined) setOrDrop(access, 'allowAnonymous', edits.anonymous ? true : undefined);
  const issuer = edits.issuer.trim();
  setOrDrop(access, 'oidc', issuer ? { ...((access.oidc ?? {}) as object), issuerURL: issuer, audience: edits.audience.trim() } : undefined);
  return access;
}

/** The door with the form's sign-in applied: the sign-in, its secret, and the rest of the door kept. */
function doorWith(spec: Record<string, unknown>, edits: MootEdits): Record<string, unknown> | undefined {
  const door = { ...((spec.door ?? {}) as { access?: Record<string, unknown>; hashKeySecretRef?: object }) };
  const access = accessWith(door, edits);
  const hashKey = edits.hashKey.trim();
  const next: Record<string, unknown> = { ...door };
  setOrDrop(next, 'hashKeySecretRef', hashKey ? { ...(door.hashKeySecretRef ?? {}), name: hashKey } : undefined);
  setOrDrop(next, 'access', Object.keys(access).length > 0 ? access : undefined);
  return Object.keys(next).length > 0 ? next : undefined;
}

/** The Moot with the form's answers applied: blank clears the pattern or the sign-in; the rest of the spec (a private CA, for one) stays. */
export function withEdits(moot: MootObject, name: string, edits: MootEdits): Manifest {
  const spec = { ...((moot.spec ?? {}) as Record<string, unknown>) };
  setOrDrop(spec, 'namespacePattern', edits.pattern.trim() || undefined);
  setOrDrop(spec, 'door', doorWith(spec, edits));
  return { apiVersion: `${KUBEMOOT_GROUP}/v1alpha1`, kind: MOOT_KIND, metadata: { name }, spec } as Manifest;
}
