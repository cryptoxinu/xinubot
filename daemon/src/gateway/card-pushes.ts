import { randomUUID } from 'node:crypto';
import type { CardNotifyAnswer } from '@xinu/proto';
import { withDeadline } from '../clock.ts';
import { XinuError } from '../errors.ts';
import type { Host } from '../host.ts';
import type { Tx } from '../store/index.ts';
import { readMeta, writeMeta } from './meta.ts';
import type { NotifyPort } from './ports.ts';

/** A card is pushed again at most this often, whichever device asks (rule 36). */
const AGAIN_MS = 30_000;
/** How far the time of day and the time that passed may differ before the clock counts as set. */
const SLACK_MS = 1000;

type Sent = CardNotifyAnswer['sent'];
type Op = { deviceId: string; clientOpId: string };
type Delivery = {
  id: string;
  /** When it went out; when it was first asked for, as long as nobody knows. */
  at: number;
  /** Null until its result is known. */
  sent: { [K in keyof Sent[number]]: Sent[number][K] }[] | null;
};
/** What an operation has asked for that has no stored answer yet. */
type Reserved = { delivery: string; digest: string };

const listKey = (cardId: string): `card_notify:${string}` => `card_notify:${cardId}`;
const opKey = (op: Op): `card_notify_op:${string}` => `card_notify_op:${op.deviceId}:${op.clientOpId}`;

/**
 * Pushes of a card that the owner asks for. Each is written to the store before it goes out. An operation reserves its
 * delivery for the whole installation until its answer is stored, however long that takes, so nothing it repeats is
 * sent twice and nothing else goes out under it. Another one joins a delivery of the last half minute.
 */
export class CardPushes {
  readonly #h: () => Host;
  readonly #going = new Map<string, Promise<Sent>>();
  /** For each card, when its deliveries went out as this process counts time. */
  readonly #since = new Map<string, Map<string, number>>();

  constructor(host: () => Host) {
    this.#h = host;
  }

  /**
   * `digest` is that of the request. `check` runs in the transaction of the claim and throws when the card is no longer
   * to be pushed.
   */
  async send(
    port: NotifyPort,
    cardId: string,
    op: Op & { digest: string },
    check: (t: Tx) => void,
  ): Promise<Sent> {
    const claim = this.#h().store.tx((t) => {
      check(t);
      return this.#claim(t, cardId, op);
    });
    if (claim.sent !== null) return claim.sent;
    let run = this.#going.get(claim.id);
    if (run === undefined) {
      run = this.#push(port, cardId, claim.id).finally(() => this.#going.delete(claim.id));
      this.#going.set(claim.id, run);
    }
    return run;
  }

  /** In the transaction that stores the answer of the operation, which from then on speaks for it. */
  settle(t: Tx, cardId: string, op: Op): void {
    t.prepare('DELETE FROM meta WHERE key = ?').run([opKey(op)]);
    this.#write(t, cardId, this.#read(t, cardId));
  }

  #claim(t: Tx, cardId: string, op: Op & { digest: string }): Delivery {
    this.#forget(t);
    const own = readMeta<Reserved | null>(t, opKey(op), null);
    if (own !== null && own.digest !== op.digest)
      throw new XinuError('conflict', 'this operation id was used for another request');
    const now = this.#h().clock.now();
    const list = this.#read(t, cardId);
    let d = list.find((x) => (own === null ? this.#isRecent(cardId, x) : x.id === own.delivery));
    if (d === undefined) {
      d = { id: own?.delivery ?? randomUUID(), at: now, sent: null };
      list.push(d);
    }
    if (own === null) writeMeta(t, opKey(op), { delivery: d.id, digest: op.digest }, now);
    this.#write(t, cardId, list);
    return d;
  }

  /**
   * The deliveries of a card that has its answer, as it is not pushed again. The reservations stay, so that none of
   * them sends for another card; only a device that is revoked repeats nothing.
   */
  #forget(t: Tx): void {
    const settled = t
      .prepare(
        `DELETE FROM meta WHERE key GLOB 'card_notify:*'
           AND substr(key, length('card_notify:') + 1) NOT IN (SELECT id FROM cards WHERE state = 'open')
         RETURNING substr(key, length('card_notify:') + 1) AS id`,
      )
      .all();
    for (const { id } of settled) this.#since.delete(String(id));
    t.prepare(
      `DELETE FROM meta WHERE key GLOB 'card_notify_op:*'
         AND substr(key, length('card_notify_op:') + 1, 30) IN (SELECT id FROM devices WHERE state = 'revoked')`,
    ).run();
  }

  async #push(port: NotifyPort, cardId: string, id: string): Promise<Sent> {
    const { store, clock } = this.#h();
    const late = (): Error => new XinuError('timeout', 'the notification did not go out in time');
    const sent = await withDeadline(clock, AGAIN_MS, port.cardAgain(cardId, id), late);
    store.tx((t) => {
      const list = this.#read(t, cardId);
      const d = list.find((x) => x.id === id);
      if (d === undefined) return;
      d.sent = sent;
      if (sent.length > 0) {
        const claimed = this.#ageOf(cardId, d);
        d.at = Math.min(clock.now(), ...sent.map((s) => s.at));
        const age = clock.now() - d.at;
        // It cannot be older than its claim, unless the clock was set meanwhile. Then it counts from now.
        this.#count(cardId, id, age > claimed + SLACK_MS ? 0 : age);
      }
      this.#write(t, cardId, list);
    });
    return sent;
  }

  /** How long ago it went out. The time of day decides only for one that this process has not seen before. */
  #ageOf(cardId: string, d: Delivery): number {
    const { clock } = this.#h();
    const since = this.#since.get(cardId)?.get(d.id);
    if (since !== undefined) return clock.elapsed() - since;
    // One that lies in the future is from before the clock was set: it counts as just now.
    return this.#count(cardId, d.id, Math.max(0, clock.now() - d.at));
  }

  #count(cardId: string, id: string, age: number): number {
    const times = this.#since.get(cardId) ?? new Map<string, number>();
    this.#since.set(cardId, times.set(id, this.#h().clock.elapsed() - age));
    return age;
  }

  #isRecent(cardId: string, d: Delivery): boolean {
    return this.#ageOf(cardId, d) < AGAIN_MS;
  }

  #read(t: Tx, cardId: string): Delivery[] {
    return readMeta<Delivery[]>(t, listKey(cardId), []);
  }

  /** What no operation waits for goes with its half minute. */
  #write(t: Tx, cardId: string, list: Delivery[]): void {
    const asked = t.prepare(
      "SELECT 1 FROM meta WHERE key GLOB 'card_notify_op:*' AND json_extract(value, '$.delivery') = ?",
    );
    const kept = list.filter((d) => this.#isRecent(cardId, d) || asked.get([d.id]) !== undefined);
    const ids = new Set(kept.map((d) => d.id));
    const times = this.#since.get(cardId);
    for (const id of [...(times?.keys() ?? [])]) if (!ids.has(id)) times?.delete(id);
    writeMeta(t, listKey(cardId), kept, this.#h().clock.now());
  }
}
