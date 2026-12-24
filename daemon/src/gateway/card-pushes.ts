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

type Sent = CardNotifyAnswer['sent'];
type Op = { deviceId: string; clientOpId: string };
type Delivery = {
  id: string;
  /** When it went out; when it was first asked for, as long as nobody knows. */
  at: number;
  /** Null until its result is known. */
  sent: { [K in keyof Sent[number]]: Sent[number][K] }[] | null;
  /** The operations that asked for it and have no stored answer yet. */
  ops: string[];
};

const keyOf = (cardId: string): `card_notify:${string}` => `card_notify:${cardId}`;
const nameOf = (op: Op): string => `${op.deviceId} ${op.clientOpId}`;
const isRecent = (d: Delivery, now: number): boolean => now < d.at + AGAIN_MS;

/**
 * Pushes of a card that the owner asks for. Each is written to the store before it goes out. An operation keeps its
 * delivery until it is settled, however long that takes, so nothing it repeats is sent twice; another one joins a
 * delivery of the last half minute.
 */
export class CardPushes {
  readonly #h: () => Host;
  readonly #going = new Map<string, Promise<Sent>>();

  constructor(host: () => Host) {
    this.#h = host;
  }

  /** `check` runs in the transaction of the claim and throws when the card is no longer to be pushed. */
  async send(port: NotifyPort, cardId: string, op: Op, check: (t: Tx) => void): Promise<Sent> {
    const claim = this.#h().store.tx((t) => {
      check(t);
      return this.#claim(t, cardId, nameOf(op));
    });
    if (claim.sent !== null) return claim.sent;
    let run = this.#going.get(claim.id);
    if (run === undefined) {
      run = this.#push(port, cardId, claim.id).finally(() => this.#going.delete(claim.id));
      this.#going.set(claim.id, run);
    }
    return run;
  }

  /** In the transaction that stores the answer of the operation. */
  settle(t: Tx, cardId: string, op: Op): void {
    const list = this.#read(t, cardId);
    const name = nameOf(op);
    this.#write(
      t,
      cardId,
      list.map((d) => ({ ...d, ops: d.ops.filter((o) => o !== name) })),
    );
  }

  #claim(t: Tx, cardId: string, op: string): Delivery {
    // A card that has its answer is not pushed again, so nothing of it is needed.
    t.prepare(
      `DELETE FROM meta WHERE key GLOB 'card_notify:*'
         AND substr(key, length('card_notify:') + 1) NOT IN (SELECT id FROM cards WHERE state = 'open')`,
    ).run();
    const now = this.#h().clock.now();
    const list = this.#read(t, cardId);
    const own = list.find((d) => d.ops.includes(op));
    if (own !== undefined) return own;
    const recent = list.findLast((d) => isRecent(d, now));
    const d = recent ?? { id: randomUUID(), at: now, sent: null, ops: [] };
    if (recent === undefined) list.push(d);
    d.ops.push(op);
    this.#write(t, cardId, list);
    return d;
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
      if (sent.length > 0) d.at = Math.min(clock.now(), ...sent.map((s) => s.at));
      this.#write(t, cardId, list);
    });
    return sent;
  }

  #read(t: Tx, cardId: string): Delivery[] {
    return readMeta<Delivery[]>(t, keyOf(cardId), []);
  }

  /** What no operation waits for goes with its half minute. */
  #write(t: Tx, cardId: string, list: Delivery[]): void {
    const now = this.#h().clock.now();
    const kept = list.filter((d) => d.ops.length > 0 || isRecent(d, now));
    writeMeta(t, keyOf(cardId), kept, now);
  }
}
