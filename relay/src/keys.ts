import { createPublicKey, verify } from 'node:crypto';
import { Farewells } from './farewells.ts';
import { type Used, isMonth } from './meter.ts';

/** What a host sends to say which keys may use the relay besides its own. */
export interface KeyList {
  v: 1;
  kind: 'relay_keys';
  /** The address of the relay it is meant for, so that no other relay can pass it on. */
  relay: string;
  at: number;
  keys: string[];
  /** Devices that were removed and have not heard of it. They may come for that word and nothing else (R-585). */
  removed?: string[];
  /** What this relay has sent this month, as it told the host last. A relay that was restarted has forgotten it. */
  used?: Used;
}

export const MAX_KEYS = 64;
export const MAX_REMOVED = 32;
/** A list whose time is further away than this is refused. */
export const MAX_SKEW_MS = 120_000;
export const LIST_PREFIX = 'XINU1RELAYKEYS\n';

const KEY = /^[0-9a-f]{64}$/;

export function readHostKeys(text: string): string[] {
  const keys = text.split(',').map((k) => k.trim().toLowerCase());
  if (keys.some((k) => !KEY.test(k)))
    throw new Error('HOST_KEYS: 64 hexadecimal digits each, a comma between');
  return [...new Set(keys)];
}

function signedBy(host: string, body: Buffer, signature: string): boolean {
  const key = createPublicKey({
    key: { kty: 'OKP', crv: 'Ed25519', x: Buffer.from(host, 'hex').toString('base64url') },
    format: 'jwk',
  });
  return verify(null, Buffer.concat([Buffer.from(LIST_PREFIX), body]), key, Buffer.from(signature, 'base64'));
}

const isKeys = (keys: unknown, most: number): keys is string[] =>
  Array.isArray(keys) && keys.length <= most && keys.every((k) => typeof k === 'string' && KEY.test(k));

const isUsed = (u: unknown): u is Used =>
  typeof u === 'object' &&
  u !== null &&
  isMonth((u as Used).month) &&
  Number.isSafeInteger((u as Used).bytes) &&
  (u as Used).bytes >= 0;

function parse(body: Buffer): KeyList | null {
  let v: unknown;
  try {
    v = JSON.parse(body.toString('utf8'));
  } catch {
    return null;
  }
  if (typeof v !== 'object' || v === null) return null;
  const l = v as Partial<KeyList>;
  const fits =
    l.v === 1 &&
    l.kind === 'relay_keys' &&
    typeof l.relay === 'string' &&
    Number.isSafeInteger(l.at) &&
    isKeys(l.keys, MAX_KEYS) &&
    (l.removed === undefined || isKeys(l.removed, MAX_REMOVED)) &&
    (l.used === undefined || isUsed(l.used));
  return fits ? (l as KeyList) : null;
}

/** `removed`: only to hear that it was. */
export type Standing = 'listed' | 'removed' | 'unknown';
/** Why a list was not taken. `untimely`: it is from a known host, whose clock is wrong or who was quicker with another. */
export type Refusal = 'unknown' | 'untimely';

interface Known {
  at: number;
  keys: ReadonlySet<string>;
  removed: ReadonlySet<string>;
}

/** Who may use this relay: the hosts by configuration, and what each host listed last. Kept in memory only. */
export class Admission {
  readonly #relay: string;
  readonly #now: () => number;
  readonly #lists = new Map<string, Known>();
  readonly #farewells: Farewells;

  constructor(o: { hosts: readonly string[]; relay: string; now?: () => number }) {
    this.#relay = o.relay;
    this.#now = o.now ?? Date.now;
    this.#farewells = new Farewells(this.#now);
    for (const h of o.hosts) this.#lists.set(h, { at: 0, keys: new Set(), removed: new Set() });
  }

  standing(key: string): Standing {
    const lists = [...this.#lists.values()];
    if (this.#lists.has(key) || lists.some((l) => l.keys.has(key))) return 'listed';
    return lists.some((l) => l.removed.has(key)) ? 'removed' : 'unknown';
  }

  /** Whether the relay lets this key in. One that was removed comes in while its share of the day lasts. */
  admits(key: string): boolean {
    const standing = this.standing(key);
    return standing === 'listed' || (standing === 'removed' && this.#farewells.hasLeft(key));
  }

  /** Counts what a removed device moves, either way. False when it has used its share of the day. */
  moves(key: string, bytes: number): boolean {
    return this.#farewells.move(key, bytes);
  }

  /** Takes a list as a whole in place of the one before it. */
  take(host: string, signature: string, body: Buffer): KeyList | Refusal {
    const known = this.#lists.get(host);
    if (known === undefined || !signedBy(host, body, signature)) return 'unknown';
    const list = parse(body);
    if (list === null || list.relay !== this.#relay) return 'unknown';
    if (Math.abs(this.#now() - list.at) > MAX_SKEW_MS || list.at <= known.at) return 'untimely';
    this.#lists.set(host, { at: list.at, keys: new Set(list.keys), removed: new Set(list.removed) });
    this.#farewells.keep((key) => this.standing(key) === 'removed');
    return list;
  }
}
