import type { SecretStorage } from 'vscode';

/** One signed-in person at one provider, as kept in SecretStorage. Holds the tokens. */
export interface StoredSession {
  id: string;
  issuerURL: string;
  clientId: string;
  /** The door audience the token was issued for; one session serves one audience. */
  audience: string;
  idToken: string;
  refreshToken?: string;
  expiresAt: number;
  label: string;
}

const KEY = 'crewforge.oidc.sessions';
const APPROVALS_KEY = 'crewforge.oidc.approvals';

/** A provider the person approved for a crew's door: where tokens may be asked for, and the CA that vouches for it. */
export interface Approval {
  issuerURL: string;
  audience: string;
  caBundle?: string;
}

/**
 * The sign-ins, in VS Code's SecretStorage (the operating system's keychain) and nowhere else:
 * never a setting, never globalState. There is one per issuer, client id and door audience.
 */
export class SessionStore {
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly secrets: Pick<SecretStorage, 'get' | 'store'>) {}

  async list(): Promise<StoredSession[]> {
    return this.read();
  }

  /** Saves a session, replacing the one of the same issuer and client id. Returns the replaced one. */
  put(session: StoredSession): Promise<StoredSession | undefined> {
    return this.change((all) => {
      const old = all.find((s) => same(s, session));
      return { next: [...all.filter((s) => !same(s, session)), session], result: old };
    });
  }

  /** Replaces a session only while one with its id is still stored, so a renewal never undoes a sign-out or a newer sign-in. */
  replaceIfPresent(session: StoredSession): Promise<boolean> {
    return this.change((all) => {
      const present = all.some((s) => s.id === session.id);
      return { next: present ? all.map((s) => (s.id === session.id ? session : s)) : all, result: present };
    });
  }

  async approvals(): Promise<Approval[]> {
    const text = await this.secrets.get(APPROVALS_KEY);
    try {
      const parsed: unknown = text ? JSON.parse(text) : [];
      return Array.isArray(parsed) ? parsed.filter((a): a is Approval => typeof a?.issuerURL === 'string' && typeof a.audience === 'string') : [];
    } catch {
      return [];
    }
  }

  async approve(approval: Approval): Promise<void> {
    const run = this.queue.then(async () => {
      const all = (await this.approvals()).filter((a) => a.issuerURL !== approval.issuerURL || a.audience !== approval.audience);
      await this.secrets.store(APPROVALS_KEY, JSON.stringify([...all, approval]));
    });
    this.queue = run.catch(() => undefined);
    await run;
  }

  /** Removes a session by id; returns it, or undefined when there was none. */
  remove(id: string): Promise<StoredSession | undefined> {
    return this.change((all) => ({ next: all.filter((s) => s.id !== id), result: all.find((s) => s.id === id) }));
  }

  /** Runs one read-modify-write at a time, so two changes never overwrite each other. */
  private change<T>(edit: (all: StoredSession[]) => { next: StoredSession[]; result: T }): Promise<T> {
    const run = this.queue.then(async () => {
      const { next, result } = edit(await this.read());
      await this.secrets.store(KEY, JSON.stringify(next));
      return result;
    });
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async read(): Promise<StoredSession[]> {
    const text = await this.secrets.get(KEY);
    if (!text) return [];
    try {
      const parsed: unknown = JSON.parse(text);
      return Array.isArray(parsed) ? parsed.filter(isSession) : [];
    } catch {
      return [];
    }
  }
}

function same(a: StoredSession, b: StoredSession): boolean {
  return a.issuerURL === b.issuerURL && a.clientId === b.clientId && a.audience === b.audience;
}

function isSession(v: unknown): v is StoredSession {
  const s = v as Partial<StoredSession> | null;
  return typeof s?.id === 'string' && typeof s.issuerURL === 'string' && typeof s.clientId === 'string' && typeof s.idToken === 'string' && typeof s.expiresAt === 'number' && typeof s.audience === 'string' && typeof s.label === 'string' && (s.refreshToken === undefined || typeof s.refreshToken === 'string');
}
