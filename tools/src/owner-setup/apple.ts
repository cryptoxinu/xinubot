import { sign } from 'node:crypto';

/**
 * What this program may create at Apple. It has no request that changes, revokes or removes anything, because other
 * apps of the same team live there.
 */
export type Creates =
  'bundleIds' | 'bundleIdCapabilities' | 'certificates' | 'profiles' | 'betaGroups' | 'betaTesters';

export interface Item {
  id: string;
  type: string;
  attributes: Record<string, unknown>;
}
/** The key of App Store Connect: its private half, its number and the one of the team. */
export interface StoreKey {
  pem: string;
  id: string;
  issuer: string;
}

/** Apple said no. `detail` is Apple's own sentence. */
export class AppleRefused extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, detail: string) {
    super(detail);
    this.name = 'AppleRefused';
    this.status = status;
    this.code = code;
  }
}

/** Nothing came back from Apple, or only that it cannot answer now. The same request may work a moment later. */
export class AppleAway extends Error {
  constructor(cause?: unknown) {
    super(
      'The connection to Apple was lost, or Apple does not answer now. Start again: what is done stays done',
      {
        cause,
      },
    );
    this.name = 'AppleAway';
  }
}

/** Apple answers nothing at all before the newest agreement is signed. */
const UNSIGNED = 'FORBIDDEN.REQUIRED_AGREEMENTS_MISSING_OR_EXPIRED';
const TRIES = 3;
const PAUSE_MS = 2_000;
const TOKEN_S = 10 * 60;
const part = (o: object): string => Buffer.from(JSON.stringify(o)).toString('base64url');

function tokenOf(key: StoreKey): string {
  const iat = Math.floor(Date.now() / 1000);
  const words = [
    part({ alg: 'ES256', kid: key.id, typ: 'JWT' }),
    part({ iss: key.issuer, iat, exp: iat + TOKEN_S, aud: 'appstoreconnect-v1' }),
  ].join('.');
  const signature = sign('sha256', Buffer.from(words), { key: key.pem, dsaEncoding: 'ieee-p1363' });
  return `${words}.${signature.toString('base64url')}`;
}

export class Apple {
  readonly #key: StoreKey;
  readonly #at: string;
  readonly #sleep: (ms: number) => Promise<void>;
  constructor(key: StoreKey, at: string, sleep: (ms: number) => Promise<void>) {
    this.#key = key;
    this.#at = at;
    this.#sleep = sleep;
  }

  /** Only a question is put again: what was to be made may have been made, and the next start finds it. */
  async #get(path: string): Promise<Item | Item[]> {
    for (let n = 1; ; n++)
      try {
        return await this.#ask('GET', path);
      } catch (e) {
        if (!(e instanceof AppleAway) || n === TRIES) throw e;
        await this.#sleep(PAUSE_MS * n);
      }
  }

  async #ask(method: 'GET' | 'POST', path: string, body?: object): Promise<Item | Item[]> {
    const headers = { authorization: `Bearer ${tokenOf(this.#key)}`, 'content-type': 'application/json' };
    const [answer, text] = await (async () => {
      const got = await fetch(`${this.#at}/v1/${path}`, {
        ...{ method, headers, signal: AbortSignal.timeout(60_000) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      return [got, await got.text()] as const;
    })().catch((e: unknown) => {
      throw new AppleAway(e);
    });
    if (answer.status === 429 || answer.status >= 500) throw new AppleAway();
    let said: { data?: Item | Item[]; errors?: { code?: string; title?: string; detail?: string }[] } = {};
    try {
      said = JSON.parse(text) as typeof said;
    } catch {
      // A page of a proxy and no answer of Apple's: the number says enough.
    }
    if (answer.ok) {
      // Somebody between here and Apple has answered. Taken for "there is none", it would have something made twice.
      if (said.data === undefined) throw new AppleAway();
      return said.data;
    }
    const [first] = said.errors ?? [];
    if (first?.code === UNSIGNED)
      throw new Error(
        'Apple waits for your signature: appstoreconnect.apple.com, Business. Sign, wait five minutes, start again',
      );
    throw new AppleRefused(
      answer.status,
      first?.code ?? '',
      first?.detail ?? first?.title ?? `Apple answered ${answer.status}`,
    );
  }

  /** The first 200 that match, which is more than one team has of anything asked for here. */
  async list(path: string, filter: Record<string, string> = {}): Promise<Item[]> {
    const query = new URLSearchParams({ limit: '200' });
    for (const [name, value] of Object.entries(filter)) query.set(`filter[${name}]`, value);
    const data = await this.#get(`${path}?${query.toString()}`);
    return Array.isArray(data) ? data : [data];
  }

  async create(
    type: Creates,
    attributes: Record<string, unknown>,
    to: Record<string, Item | Item[]> = {},
  ): Promise<Item> {
    const point = ({ id, type: kind }: Item): object => ({ id, type: kind });
    const relationships = Object.fromEntries(
      Object.entries(to).map(([k, v]) => [k, { data: Array.isArray(v) ? v.map(point) : point(v) }]),
    );
    const data = await this.#ask('POST', type, {
      data: { type, attributes, ...(Object.keys(to).length === 0 ? {} : { relationships }) },
    });
    if (Array.isArray(data)) throw new Error(`Apple made no answer about ${type}`);
    return data;
  }
}
