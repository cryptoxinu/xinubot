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
  constructor(key: StoreKey, at: string) {
    this.#key = key;
    this.#at = at;
  }

  async #ask(method: 'GET' | 'POST', path: string, body?: object): Promise<{ data?: Item | Item[] }> {
    const answer = await fetch(`${this.#at}/v1/${path}`, {
      method,
      headers: { authorization: `Bearer ${tokenOf(this.#key)}`, 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(60_000),
    });
    const text = await answer.text();
    let said: { data?: Item | Item[]; errors?: { code?: string; title?: string; detail?: string }[] } = {};
    try {
      said = JSON.parse(text) as typeof said;
    } catch {
      // A page of a proxy and no answer of Apple's: the number says enough.
    }
    if (answer.ok) return said;
    const [first] = said.errors ?? [];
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
    const { data } = await this.#ask('GET', `${path}?${query.toString()}`);
    return Array.isArray(data) ? data : data === undefined ? [] : [data];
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
    const { data } = await this.#ask('POST', type, {
      data: { type, attributes, ...(Object.keys(to).length === 0 ? {} : { relationships }) },
    });
    if (data === undefined || Array.isArray(data)) throw new Error(`Apple made no answer about ${type}`);
    return data;
  }
}
