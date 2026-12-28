import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import type { UnlockAnswer } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { IdentityKey } from '../gateway/ports.ts';
import type { Clock } from '../ports.ts';
import type { Tx } from '../store/index.ts';

const SECOND_MS = 1000;
const MINUTE_MS = 60 * SECOND_MS;
/** So many wrong PINs lock the device. */
export const MOST_WRONG = 10;
/** How long the next try waits after so many wrong ones. The first three cost nothing: fingers slip. */
const WAITS: readonly number[] = [
  ...[0, 0, 0, 0, 30 * SECOND_MS, MINUTE_MS, 5 * MINUTE_MS],
  ...[15 * MINUTE_MS, 60 * MINUTE_MS, 180 * MINUTE_MS],
];

const BYTES = 32;
/** About 60 ms on a Mac, and 32 MB. */
const COST = { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
/** What the hash is made with beside the salt. It follows from the key of this installation, which no backup holds. */
const LABEL = 'xinu-owner-pin/v1';

/** The same few digits again and again. */
const REPEATS = /^(\d{1,3})\1+$/;
const PAIRS = /^(?:(\d)\1)+$/;
/** One digit after the other, up or down, also over the zero. */
function isRow(pin: string): boolean {
  const steps = [...pin].slice(1).map((d, i) => (Number(d) - Number(pin[i]) + 10) % 10);
  return steps.every((s) => s === steps[0]) && (steps[0] === 1 || steps[0] === 9);
}

/** Six digits or more, and not one of those that are tried first. */
export function requirePin(pin: string): void {
  if (!/^\d{6,32}$/.test(pin)) throw new XinuError('invalid_argument', 'a PIN has at least 6 digits');
  if (REPEATS.test(pin) || PAIRS.test(pin) || isRow(pin))
    throw new XinuError('invalid_argument', 'this PIN is easy to guess, so choose another one');
}

export interface Hashed {
  salt: string;
  hash: string;
}

/** What became of a try. `right` counts for this transaction alone. */
export type Tried =
  | { state: 'right' }
  | (Pick<UnlockAnswer, 'waitUntil' | 'left'> & { state: 'wrong_pin' | 'wait' | 'locked' });

/** The owner's PIN: checked here, never kept, and each wrong one counts against the device that sent it. */
export class Pin {
  readonly #clock: Clock;
  readonly #identity: () => IdentityKey;

  constructor(o: { clock: Clock; identity: () => IdentityKey }) {
    this.#clock = o.clock;
    this.#identity = o.identity;
  }

  isSet(r: Reader): boolean {
    return rowOf(r) !== null;
  }

  saltOf(r: Reader): string | null {
    return rowOf(r)?.salt ?? null;
  }

  /** The slow part, before the transaction. Null: there is no PIN to compare with. */
  async hashed(salt: string | null, pin: string): Promise<Hashed | null> {
    return salt === null ? null : { salt, hash: await this.#hash(pin, salt) };
  }

  async fresh(pin: string): Promise<Hashed> {
    requirePin(pin);
    const salt = randomBytes(16).toString('base64url');
    return { salt, hash: await this.#hash(pin, salt) };
  }

  set(t: Tx, h: Hashed): void {
    t.prepare(
      `INSERT INTO owner_pin (id, salt, hash, created_at) VALUES (1, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET salt = excluded.salt, hash = excluded.hash, created_at = excluded.created_at`,
    ).run([h.salt, h.hash, this.#clock.now()]);
  }

  end(t: Tx): void {
    t.prepare('DELETE FROM owner_pin').run();
  }

  /** Whether the device has to wait, or is locked, whatever it sends. Null: it may try. */
  held(r: Reader, deviceId: string): (Tried & { state: 'wait' | 'locked' }) | null {
    const d = deviceOf(r, deviceId);
    if (d.lockedAt !== null) return { state: 'locked' };
    const wait = WAITS[d.wrong] ?? 0;
    if (wait === 0) return null;
    const until = d.lastWrongAt + wait;
    // Behind a clock that was set back it waits longer, never shorter.
    return this.#clock.now() < until ? { state: 'wait', waitUntil: until, left: MOST_WRONG - d.wrong } : null;
  }

  /** The count goes up in the transaction of the answer, so an answer that somebody has seen was counted. */
  check(t: Tx, deviceId: string, given: Hashed | null): Tried {
    const held = this.held(t, deviceId);
    if (held !== null) return held;
    const row = rowOf(t);
    // It was changed since the try was prepared: the old one is worth nothing.
    const isRight =
      row !== null &&
      given !== null &&
      row.salt === given.salt &&
      timingSafeEqual(Buffer.from(row.hash, 'base64url'), Buffer.from(given.hash, 'base64url'));
    const now = this.#clock.now();
    if (isRight) {
      t.prepare('UPDATE unlock_devices SET wrong_pins = 0, last_wrong_at = NULL WHERE device_id = ?').run([
        deviceId,
      ]);
      return { state: 'right' };
    }
    t.prepare(
      `INSERT INTO unlock_devices (device_id, proves, wrong_pins, last_wrong_at, created_at) VALUES (?1, 0, 1, ?2, ?2)
       ON CONFLICT (device_id) DO UPDATE SET wrong_pins = wrong_pins + 1, last_wrong_at = ?2`,
    ).run([deviceId, now]);
    const { wrong } = deviceOf(t, deviceId);
    if (wrong >= MOST_WRONG) {
      t.prepare('UPDATE unlock_devices SET locked_at = ? WHERE device_id = ?').run([now, deviceId]);
      return { state: 'locked' };
    }
    const wait = WAITS[wrong] ?? 0;
    return {
      ...{ state: 'wrong_pin', left: MOST_WRONG - wrong },
      ...(wait === 0 ? {} : { waitUntil: now + wait }),
    };
  }

  /** Another device of the owner, or the recovery key, opens it again. */
  letBack(t: Tx, deviceId: string): void {
    t.prepare(
      'UPDATE unlock_devices SET locked_at = NULL, wrong_pins = 0, last_wrong_at = NULL WHERE device_id = ?',
    ).run([deviceId]);
  }

  #hash(pin: string, salt: string): Promise<string> {
    const secret = this.#identity().derive(LABEL);
    const { promise, resolve, reject } = Promise.withResolvers<string>();
    scrypt(pin, Buffer.concat([Buffer.from(salt, 'base64url'), secret]), BYTES, COST, (e, key) => {
      if (e === null) resolve(key.toString('base64url'));
      else reject(e);
    });
    return promise;
  }
}

function rowOf(r: Reader): Hashed | null {
  const row = r.prepare('SELECT salt, hash FROM owner_pin WHERE id = 1').get();
  return row === undefined ? null : { salt: String(row['salt']), hash: String(row['hash']) };
}

function deviceOf(r: Reader, id: string): { wrong: number; lastWrongAt: number; lockedAt: number | null } {
  const row = r
    .prepare('SELECT wrong_pins, last_wrong_at, locked_at FROM unlock_devices WHERE device_id = ?')
    .get([id]);
  const at = row?.['locked_at'];
  return {
    ...{ wrong: Number(row?.['wrong_pins'] ?? 0), lastWrongAt: Number(row?.['last_wrong_at'] ?? 0) },
    lockedAt: typeof at === 'number' ? at : null,
  };
}
