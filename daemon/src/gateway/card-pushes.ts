import { randomUUID } from 'node:crypto';
import type { CardNotifyAnswer } from '@xinu/proto';
import { withDeadline } from '../clock.ts';
import { XinuError } from '../errors.ts';
import type { Host } from '../host.ts';
import { readMeta, writeMeta } from './meta.ts';
import type { NotifyPort } from './ports.ts';

/** A card is pushed again at most this often, whichever device asks (rule 36). */
const AGAIN_MS = 30_000;

type Sent = CardNotifyAnswer['sent'];
/** `sent` is null from before the call until its result is written. */
type Claim = {
  deliveryId: string;
  until: number;
  sent: { [K in keyof Sent[number]]: Sent[number][K] }[] | null;
};

/**
 * Pushes of a card that the owner asks for. Each is claimed in the store before it goes out, so that a restart, a
 * second device or a crash in the middle sends no other one: a try that did not end is made again under its own id.
 */
export class CardPushes {
  readonly #h: () => Host;
  readonly #going = new Map<string, Promise<Sent>>();

  constructor(host: () => Host) {
    this.#h = host;
  }

  send(port: NotifyPort, cardId: string): Promise<Sent> {
    let run = this.#going.get(cardId);
    if (run === undefined) {
      run = this.#send(port, cardId).finally(() => this.#going.delete(cardId));
      this.#going.set(cardId, run);
    }
    return run;
  }

  async #send(port: NotifyPort, cardId: string): Promise<Sent> {
    const { store, clock } = this.#h();
    const key = `card_notify:${cardId}` as const;
    const claim = store.tx((t): Claim => {
      const now = clock.now();
      t.prepare(
        "DELETE FROM meta WHERE key GLOB 'card_notify:*' AND json_extract(value, '$.until') <= ?",
      ).run([now]);
      const there = readMeta<Claim | null>(t, key, null);
      if (there !== null && there.sent !== null) return there;
      const made = { deliveryId: there?.deliveryId ?? randomUUID(), until: now + AGAIN_MS, sent: null };
      writeMeta(t, key, made, now);
      return made;
    });
    if (claim.sent !== null) return claim.sent;
    const late = (): Error => new XinuError('timeout', 'the notification did not go out in time');
    const sent = await withDeadline(clock, AGAIN_MS, port.cardAgain(cardId, claim.deliveryId), late);
    store.tx((t) => writeMeta(t, key, { ...claim, sent }, clock.now()));
    return sent;
  }
}
