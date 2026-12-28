import type { Labels } from '@xinu/proto';
import { noticeThread, putNotice } from '../engine/health.ts';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { NoticeAct } from '../gateway/ports.ts';
import type { Clock } from '../ports.ts';
import type { Tx } from '../store/index.ts';

export type Way = 'mail' | 'slack' | 'telegram' | 'text' | 'file' | 'pairing' | 'call';
export type TryKind = 'as_owner' | 'look_alike' | 'new_address' | 'false_link' | 'file' | 'pairing';

/** One thing that somebody tried who is not the owner. */
export interface Tried {
  way: Way;
  kind: TryKind;
  who: string;
  asked: string;
  done: string;
  /** Which message or file it was. The same one is counted once. */
  ref: string;
  /** Null: it came to the daemon itself, and not to an account. */
  from: { space: string; account: string } | null;
  /** The one plain line for the owner. Without it the try only stands in the list. */
  line?: string;
}
/** As a page of them shows it, the newest first. */
export interface TryRow extends Omit<Tried, 'ref' | 'line' | 'from'> {
  id: number;
  space: string | null;
  times: number;
  firstAt: number;
  lastAt: number;
  isBlocked: boolean;
}

export const TRIED = 'somebody_tried';
const BLOCK = 'Block sender';
const UNBLOCK = 'Unblock';
/** So long a try stays in the list. */
const KEEPS_MS = 180 * 24 * 60 * 60_000;
/** So many lines a day at most. What is beyond them stands in the list. */
const MOST_LINES = 5;
const DAY = 24 * 60 * 60_000;
const MOST_ROWS = 200;
/** A sender on these ways has an address that can be told apart from others. */
const CAN_BLOCK: ReadonlySet<Way> = new Set(['mail', 'slack', 'telegram', 'text']);

export const isBlocked = (r: Pick<Reader, 'prepare'>, way: Way, who: string): boolean =>
  r.prepare('SELECT 1 AS n FROM blocked_senders WHERE way = ? AND who = ?').get([way, who]) !== undefined;

export class Tries {
  readonly #clock: Clock;

  constructor(clock: Clock) {
    this.#clock = clock;
  }

  /** Writes it down, and tells the owner the first time that this sender tries this. */
  note(t: Tx, x: Tried): void {
    const now = this.#clock.now();
    const space = x.from?.space ?? null;
    const there = t
      .prepare(
        "SELECT id, last_ref FROM tries WHERE way = ? AND kind = ? AND who = ? AND ifnull(space, '') = ?",
      )
      .get([x.way, x.kind, x.who, space ?? '']);
    if (there !== undefined) {
      if (there['last_ref'] === x.ref) return;
      t.prepare(
        'UPDATE tries SET times = times + 1, last_at = ?, last_ref = ?, asked = ?, done = ? WHERE id = ?',
      ).run([now, x.ref, x.asked, x.done, Number(there['id'])]);
      return;
    }
    const cardId = this.#tell(t, x, now);
    t.prepare(
      `INSERT INTO tries (way, kind, space, account_id, who, asked, done, first_at, last_at, last_ref, card_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run([
      ...[x.way, x.kind, space, x.from?.account ?? null, x.who, x.asked, x.done],
      ...[now, now, x.ref, cardId, now],
    ]);
  }

  #tell(t: Tx, x: Tried, now: number): string | null {
    if (x.line === undefined || isBlocked(t, x.way, x.who)) return null;
    const told = t
      .prepare('SELECT count(*) AS n FROM tries WHERE card_id IS NOT NULL AND first_at > ?')
      .get([now - DAY]);
    if (Number(told?.['n']) >= MOST_LINES) return null;
    const threadId = noticeThread(t, x.from === null ? undefined : [x.from.space]);
    if (threadId === null) return null;
    const labels: Labels = {
      ...{ spaces: x.from === null ? [] : [x.from.space], private: true, untrusted: true },
      privateSources: x.from === null ? [] : [x.from.account],
    };
    const canBlock = CAN_BLOCK.has(x.way);
    return putNotice(t, {
      ...{ code: TRIED, text: x.line, labels, threadId },
      ...(canBlock ? { actions: ['other', 'ack'], other: { label: BLOCK } } : {}),
    });
  }

  /** The button of the line: it blocks whoever tried, and then stands there as the way back. */
  readonly act: NoticeAct = (t, card, action) => {
    if (action !== 'other') throw new XinuError('unsupported', 'this notice has no such button');
    const row = t.prepare('SELECT way, who FROM tries WHERE card_id = ?').get([card.id]);
    if (row === undefined || card.kind !== 'notice')
      throw new XinuError('conflict', 'this is too old to be changed');
    const [way, who] = [String(row['way']) as Way, String(row['who'])];
    const isOn = !isBlocked(t, way, who);
    this.block(t, way, who, isOn);
    const text = isOn
      ? `Blocked: ${who}. Nothing that comes from there starts work or is told to you.`
      : `No longer blocked: ${who}.`;
    t.updateCard(card.id, { body: { ...card.body, text, other: { label: isOn ? UNBLOCK : BLOCK } } });
    return 'stays';
  };

  block(t: Tx, way: Way, who: string, isOn: boolean): void {
    if (isOn)
      t.prepare('INSERT OR IGNORE INTO blocked_senders (way, who, created_at) VALUES (?, ?, ?)').run([
        ...[way, who, this.#clock.now()],
      ]);
    else t.prepare('DELETE FROM blocked_senders WHERE way = ? AND who = ?').run([way, who]);
  }

  /** `sees`: the spaces whose tries may be shown to whoever asks. */
  list(r: Pick<Reader, 'prepare'>, sees: (space: string) => boolean = () => true): TryRow[] {
    return r
      .prepare(
        `SELECT t.*, b.who IS NOT NULL AS blocked FROM tries t
         LEFT JOIN blocked_senders b ON b.way = t.way AND b.who = t.who
         ORDER BY t.last_at DESC, t.id DESC LIMIT ${MOST_ROWS}`,
      )
      .all()
      .map((x) => ({
        ...{ id: Number(x['id']), way: String(x['way']) as Way, kind: String(x['kind']) as TryKind },
        ...{ who: String(x['who']), asked: String(x['asked']), done: String(x['done']) },
        ...{ space: x['space'] === null ? null : String(x['space']), times: Number(x['times']) },
        ...{ firstAt: Number(x['first_at']), lastAt: Number(x['last_at']), isBlocked: x['blocked'] === 1 },
      }))
      .filter((x) => x.space === null || sees(x.space));
  }

  tidy(t: Tx): void {
    t.prepare('DELETE FROM tries WHERE last_at < ?').run([this.#clock.now() - KEEPS_MS]);
  }
}
