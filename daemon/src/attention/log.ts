import type { Reader } from '../engine/rows.ts';
import type { Period } from '../engine/zone.ts';
import type { AttentionChannel, AttentionItem } from '../gateway/push/types.ts';
import type { Logger } from '../log.ts';
import type { Store, Tx } from '../store/index.ts';

const KEEP_MS = 30 * 24 * 60 * 60_000;

/**
 * `last`: the last of its day that speaks before the cap. The push says so. `less`: the owner has said so (L91a). `learned`:
 * those alike were hardly ever of use. `first`: the first days, in which little is told (L91b).
 * `gathered`: one notice speaks for it and for the others like it.
 */
type Reason =
  'exempt' | 'ceiling' | 'brief' | 'quiet' | 'cap' | 'last' | 'less' | 'learned' | 'first' | 'gathered';
export interface Decision {
  item: AttentionItem;
  asked: AttentionChannel;
  channel: AttentionChannel;
  at: number;
  until: number | null;
  reason: Reason | null;
}
export interface Kept {
  channel: AttentionChannel;
  reason: Reason | null;
}
/** What counts towards the cap: it spoke, and nobody waited for it. What the night kept back for its end was waited for. */
const SPOKE = "channel IN ('notify', 'urgent') AND ifnull(reason, '') NOT IN ('exempt', 'quiet')";

/**
 * Every decision, one row each, with ids and codes and no word of what it is about. Whoever asks stands in a transaction
 * of its own, so the row follows right after it, and until then it is remembered here.
 */
export class Decisions {
  readonly #o: { store: () => Store; log: () => Pick<Logger, 'error'> };
  readonly #waiting: Decision[] = [];

  constructor(o: { store: () => Store; log: () => Pick<Logger, 'error'> }) {
    this.#o = o;
  }

  add(d: Decision): void {
    this.#waiting.push(d);
    if (this.#waiting.length === 1) queueMicrotask(() => this.#write());
  }
  #write(): void {
    try {
      this.#o.store().tx((t) => {
        for (const d of this.#waiting) insert(t, d);
      });
    } catch (e) {
      // It has spoken or not by now. Only the page that says why has a gap.
      this.#o.log().error('attention.log', e);
    }
    this.#waiting.length = 0;
  }

  last(r: Reader, itemId: string): Kept | null {
    const here = this.#waiting.findLast((d) => d.item.id === itemId);
    if (here !== undefined) return { channel: here.channel, reason: here.reason };
    const row = r
      .prepare('SELECT channel, reason FROM attention_log WHERE item_id = ? ORDER BY id DESC LIMIT 1')
      .get([itemId]);
    if (row === undefined) return null;
    return { channel: row['channel'] as AttentionChannel, reason: row['reason'] as Reason | null };
  }
  /** How many of that day have spoken that count towards its cap. */
  spoken(r: Reader, day: Period): number {
    const row = r
      .prepare(
        `SELECT count(*) AS n FROM attention_log WHERE created_at >= ? AND created_at < ? AND ${SPOKE}`,
      )
      .get([day.from, day.to]);
    const here = this.#waiting.filter(
      (d) =>
        (d.channel === 'notify' || d.channel === 'urgent') && d.reason !== 'exempt' && d.reason !== 'quiet',
    );
    return Number(row?.['n']) + here.length;
  }
}

function insert(t: Tx, { item, ...d }: Decision): void {
  t.prepare(
    `INSERT INTO attention_log (item_id, bot, space, kind, asked, channel, until, reason, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run([
    ...[item.id, item.bot, item.space, item.class ?? item.kind, d.asked, d.channel],
    ...[d.until, d.reason, d.at],
  ]);
}
export const forgetOld = (t: Tx, now: number): void =>
  void t.prepare('DELETE FROM attention_log WHERE created_at < ?').run([now - KEEP_MS]);
