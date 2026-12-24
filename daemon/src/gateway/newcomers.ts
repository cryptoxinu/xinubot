import type { CardRecord, Json, NoticeCard } from '@xinu/proto';
import { XinuError } from '../errors.ts';
import { noticeThread } from '../engine/health.ts';
import type { Host } from '../host.ts';
import type { CallContext } from '../ports.ts';
import type { SqlDriver, Tx } from '../store/index.ts';
import type { Device, Devices } from './devices.ts';
import { readMeta, writeMeta } from './meta.ts';

type Reader = Pick<SqlDriver, 'prepare'>;
/** A notice of this module: it always names its device. */
type Notice = NoticeCard & Required<Pick<NoticeCard, 'device'>>;

export const ENROLLED = 'device_enrolled';
/** What was taken back when the owner said "This was not me". */
export const ENDED = 'device_ended';
/** As much of a name as a sentence on a card can take. */
const NAME_LENGTH = 60;
/** What a device says of itself stands on one line, and cannot end the quotation it stands in. */
const quoted = (name: string): string =>
  `“${Array.from(name.replace(/[\s\p{C}]+/gu, ' ').replace(/[“”]/gu, '"'))
    .slice(0, NAME_LENGTH)
    .join('')
    .trim()}”`;

/**
 * Shows each new device to the owner: a notice for the devices that were there before it, with "This was not me" (R-333).
 * The notice names them, and nobody else gets it or answers it, least of all the new device about itself.
 */
export class Newcomers {
  readonly #h: () => Host;
  readonly #devices: Devices;

  constructor(o: { host: () => Host; devices: Devices }) {
    this.#h = o.host;
    this.#devices = o.devices;
  }

  /** In the transaction that lets the device in. `by`: the device that signed for it, or `host`. */
  arrived(t: Tx, { id, by, isNew }: { id: string; by: string; isNew: boolean }): void {
    const d = this.#devices.find(t, id);
    // An open question about this device stands, with those it was put to. A device that is let in once more by a
    // stranger's own helper would otherwise choose who is asked.
    if (d === null || this.#asked(t).some((n) => n.code === ENROLLED && n.device.id === id)) return;
    const others = t
      .prepare("SELECT id, kind FROM devices WHERE state = 'enrolled' AND id <> ? ORDER BY created_at, id")
      .all([id]);
    // Only an app shows a card.
    if (!others.some((o) => o['kind'] === 'phone' || o['kind'] === 'mac')) return;
    this.#ask(t, {
      ...{ code: ENROLLED, text: wordsOf(d, this.#devices.find(t, by), isNew), actions: ['ack', 'not_me'] },
      device: { id, shownTo: others.map((o) => String(o['id'])) },
    });
  }

  /** In the transaction that ends a device: nobody is asked about it any more, nor asks where nobody is left to ask. */
  left(t: Tx): void {
    const isIn = (id: string): boolean => this.#devices.find(t, id)?.revoked === false;
    const stands = (n: Notice): boolean =>
      (n.code !== ENROLLED || isIn(n.device.id)) && n.device.shownTo.some(isIn);
    for (const { id, notice } of openNotices(t))
      if (!stands(notice)) t.updateCard(id, { state: 'superseded' });
    const owed = this.#owed(t);
    if (!owed.every(stands)) this.#owe(t, owed.filter(stands));
  }

  /**
   * "This was not me": in the transaction of the tap the device ends, with every one that came in through it since. A
   * stranger could else let in a second device before the owner looks, and stay. What they began ends with them, and a
   * card says what that was.
   */
  notMe(t: Tx, card: CardRecord, c: Pick<CallContext, 'deviceId'>): 'stays' {
    const device = card.kind === 'notice' ? card.body.device : undefined;
    if (device === undefined) throw new XinuError('invalid_argument', 'the card is about no device');
    // First, so that the card says who answered it, and not only that its device is gone.
    t.updateCard(card.id, { state: 'resolved', resolvedBy: c.deviceId });
    const strangers = t
      .prepare(
        `WITH RECURSIVE strangers (id) AS (
           SELECT ?1 UNION
           SELECT d.id FROM devices d JOIN strangers s ON d.let_in_by = s.id
           WHERE d.id NOT IN (SELECT value FROM json_each(?2)))
         SELECT id FROM strangers`,
      )
      .all([device.id, JSON.stringify(device.shownTo)])
      .map((s) => String(s['id']));
    const name = this.#devices.find(t, device.id)?.name ?? '';
    const taken = this.#devices.disownIn(t, strangers, c.deviceId);
    const others =
      strangers.length === 1
        ? ''
        : ` So ${strangers.length === 2 ? 'is one device' : `are ${strangers.length - 1} devices`} that came in through it.`;
    const shownTo = device.shownTo.filter((id) => this.#devices.find(t, id)?.revoked === false);
    if (taken.length > 0 && shownTo.length > 0)
      this.#ask(t, {
        ...{ code: ENDED, text: [`${quoted(name)} is out.${others}`, ...taken].join('\n'), actions: ['ack'] },
        device: { id: device.id, shownTo },
      });
    return 'stays';
  }

  /** While the daemon serves: what could not be shown before there was a thread is shown in the first one. */
  open(): () => void {
    const { store, log } = this.#h();
    const show = (): void => {
      try {
        if (store.readTx((r) => this.#owed(r).length > 0)) store.tx((t) => this.#show(t));
      } catch (e) {
        log.error('gateway.newcomers', e);
      }
    };
    show();
    return store.onCommit((events) => {
      if (events.some((e) => e.type === 'thread.created')) show();
    });
  }

  #ask(t: Tx, body: Notice): void {
    if (!put(t, body)) this.#owe(t, [...this.#owed(t), body]);
  }

  #show(t: Tx): void {
    this.#owe(
      t,
      this.#owed(t).filter((n) => !put(t, n)),
    );
  }

  /** What is on a card that waits for its answer, and what is still to be put on one. */
  #asked(r: Reader): Notice[] {
    return [...openNotices(r).map((c) => c.notice), ...this.#owed(r)];
  }

  #owed(r: Reader): Notice[] {
    return readMeta<Json[]>(r, 'device_notices', []) as unknown as Notice[];
  }
  #owe(t: Tx, notices: Notice[]): void {
    writeMeta(t, 'device_notices', notices as unknown as Json, this.#h().clock.now());
  }
}

function wordsOf(d: Device, by: Device | null, isNew: boolean): string {
  const what = isNew ? 'can now use Xinu Bot' : 'was let in once more, with new keys';
  const where = by === null ? 'It was paired at Xinu Host.' : `${quoted(by.name)} let it in.`;
  return `${quoted(d.name)} ${what}. ${where} If that was not you, say so here, and it is out at once.`;
}

/** False when there is no thread that every device sees. */
function put(t: Tx, body: Notice): boolean {
  const threadId = noticeThread(t);
  if (threadId === null) return false;
  const labels = { spaces: [], private: false, untrusted: false, privateSources: [] };
  t.putCard({ kind: 'notice', threadId, createdBy: 'engine', labels, body });
  return true;
}

const openNotices = (r: Reader): { id: string; notice: Notice }[] =>
  r
    .prepare(
      `SELECT id, body FROM cards WHERE state = 'open' AND kind = 'notice' AND json_extract(body, '$.code') = ?
       ORDER BY id`,
    )
    .all([ENROLLED])
    .map((row) => ({ id: String(row['id']), notice: JSON.parse(String(row['body'])) as Notice }));
