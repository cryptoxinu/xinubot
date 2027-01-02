import type { OwnerSigned, PairingOffer } from '@xinu/proto';
import { canonicalJson } from '@xinu/proto/signing';
import type { Json } from '@xinu/proto';
import { withDeadline } from '../clock.ts';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { Logger } from '../log.ts';
import type { Clock } from '../ports.ts';
import type { Store } from '../store/index.ts';
import type { KeyProof, TrustChange, TrustFeed } from './types.ts';

const ANSWER_MS = 10_000;

interface Receiver {
  id: string;
  send: (c: TrustChange) => Promise<void>;
  /** What it has answered, so that a change goes to it once while it stays attached. */
  told: Map<string, TrustChange>;
  tail: Promise<void>;
}

/**
 * Tells the helper and each node of keys, devices and grants (rule 29). The list is worked out from the rows each time,
 * so that nothing is lost between a commit and its sending, and a purge of the audit log does not thin it.
 */
export class StoredTrustFeed implements TrustFeed {
  readonly #store: () => Store;
  readonly #clock: Clock;
  readonly #log: Logger;
  /** A receiver has heard of a key that may count from now on. */
  readonly #onKeys: () => void;
  readonly #receivers = new Map<string, Receiver>();

  constructor(o: { store: () => Store; clock: Clock; log: Logger; onKeys?: () => void }) {
    this.#onKeys = o.onKeys ?? (() => undefined);
    this.#store = o.store;
    this.#clock = o.clock;
    this.#log = o.log;
  }

  enrolled(p: KeyProof): void {
    this.#store().tx((t) => {
      t.prepare(
        `UPDATE approval_keys SET owner = ?, offer = ?
         WHERE key_id = ? AND device_id = ? AND (owner IS NULL OR offer IS NULL)`,
      ).run([JSON.stringify(p.owner), JSON.stringify(p.offer), p.keyId, p.deviceId]);
    });
    this.changed();
  }

  attach(id: string, send: (c: TrustChange) => Promise<void>): Promise<void> {
    // A second connection of the same receiver starts from nothing, and the first gets no more.
    const r: Receiver = { id, send, told: new Map(), tail: Promise.resolve() };
    this.#receivers.set(id, r);
    return this.#tell(r);
  }

  isAttached(id: string): boolean {
    return this.#receivers.has(id);
  }

  /** After a commit that may have changed the list. */
  changed(): void {
    for (const r of this.#receivers.values())
      this.#tell(r).catch((e: unknown) => this.#log.error('policy.trust', e, { receiver: r.id }));
  }

  close(): void {
    this.#receivers.clear();
  }

  /** One at a time and in order. The first failure detaches the receiver, which gets the whole list the next time. */
  #tell(r: Receiver): Promise<void> {
    r.tail = r.tail.then(async () => {
      try {
        await this.#deliver(r);
      } catch (e) {
        if (this.#receivers.get(r.id) === r) this.#receivers.delete(r.id);
        throw e;
      }
    });
    return r.tail;
  }

  async #deliver(r: Receiver): Promise<void> {
    let hasKeys = false;
    for (;;) {
      const fresh = this.#store()
        .readTx(trustList)
        .filter((c) => !r.told.has(keyOf(c)));
      if (fresh.length === 0) {
        if (hasKeys) this.#onKeys();
        return;
      }
      for (const c of fresh) {
        if (this.#receivers.get(r.id) !== r) throw new XinuError('tool_failed', 'the receiver is gone');
        // While the one before it was on its way, the owner can have been asked about the device once more.
        if (
          c.kind === 'device_vouched' &&
          !this.#store()
            .readTx(vouched)
            .some((v) => keyOf(v) === keyOf(c))
        )
          continue;
        const late = (): Error => new XinuError('timeout', 'the receiver did not answer');
        await withDeadline(this.#clock, ANSWER_MS, r.send(c), late);
        r.told.set(keyOf(c), c);
        if (c.kind === 'device_enrol') sayAgain(r, c.deviceId);
        hasKeys ||=
          ['device_enrol', 'device_vouched'].includes(c.kind) ||
          (c.kind === 'key_retired' && c.activates !== undefined);
      }
    }
  }
}

/** For a node an enrolment is the first that it hears of a device, so whose that is has to be said after it. */
function sayAgain(r: Receiver, deviceId: string): void {
  for (const [key, c] of r.told)
    if (c.kind === 'device_vouched' && c.deviceId === deviceId) r.told.delete(key);
}

const keyOf = (c: TrustChange): string => canonicalJson(c as unknown as Json);

/** First whatever takes trust away, then the keys that another key enrolled, oldest first, and whose they are. */
export function trustList(r: Reader): TrustChange[] {
  const retired = r
    .prepare(
      `SELECT key_id, (SELECT n.key_id FROM approval_keys n WHERE n.replaces = k.key_id AND n.state = 'active') AS next
       FROM approval_keys k WHERE state = 'retired' ORDER BY retired_at, key_id`,
    )
    .all()
    .map((k): TrustChange => {
      const { key_id: keyId, next } = k;
      return {
        kind: 'key_retired',
        keyId: String(keyId),
        ...(next === null ? {} : { activates: String(next) }),
      };
    });
  const devices = r
    .prepare("SELECT id FROM devices WHERE state = 'revoked' ORDER BY revoked_at, id")
    .all()
    .map(({ id }): TrustChange => {
      const keys = r
        .prepare('SELECT key_id FROM approval_keys WHERE device_id = ? ORDER BY key_id')
        .all([id ?? null]);
      return { kind: 'device_revoked', deviceId: String(id), keyIds: keys.map((k) => String(k['key_id'])) };
    });
  const grants = r
    .prepare("SELECT id FROM grants WHERE state <> 'in_force' ORDER BY id")
    .all()
    .map(({ id }): TrustChange => ({ kind: 'grant_revoked', grantId: String(id) }));
  const enrolled = r
    .prepare(
      `SELECT k.key_id, k.device_id, k.owner, k.offer FROM approval_keys k JOIN devices d ON d.id = k.device_id
       WHERE k.state = 'active' AND d.state = 'enrolled' AND k.owner IS NOT NULL AND k.offer IS NOT NULL
       ORDER BY k.activated_at, k.created_at, k.key_id`,
    )
    .all()
    .map((k): TrustChange => ({
      ...{ kind: 'device_enrol', keyId: String(k['key_id']), deviceId: String(k['device_id']) },
      owner: JSON.parse(String(k['owner'])) as OwnerSigned,
      offer: JSON.parse(String(k['offer'])) as PairingOffer,
    }));
  return [...retired, ...devices, ...grants, ...enrolled, ...vouched(r)];
}

/**
 * After its keys: at Xinu Host each enrolment through another device begins with the question whose it is, also of one
 * that was paired there or before anybody noted who let it in. So this is said of all that count here (R-541). Of one that
 * is being let in once more it waits: Xinu Host can have the new key, and ask, before it stands here.
 */
const vouched = (r: Reader): TrustChange[] =>
  r
    .prepare(
      `SELECT id, ifnull(vouched_at, 0) AS at FROM devices WHERE state = 'enrolled' AND is_owners = 1
         AND id NOT IN (SELECT json_extract(n.value, '$.deviceId') FROM meta m, json_each(m.value) n
           WHERE m.key = 'enrol_notes')
       ORDER BY vouched_at, id`,
    )
    .all()
    .map(({ id, at }): TrustChange => ({ kind: 'device_vouched', deviceId: String(id), at: Number(at) }));
