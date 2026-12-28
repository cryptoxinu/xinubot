import type { HeldBackRow } from '@xinu/proto';
import { putNotice } from '../engine/health.ts';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { NoticeAct } from '../gateway/ports.ts';
import { Visibility } from '../gateway/private.ts';
import type { Clock } from '../ports.ts';
import { core, isWhole } from '../reminders/meaning.ts';
import { EN, tokensOf } from '../reminders/words.ts';
import type { FirstMessage, HandlerAnswer, HandlerContext } from '../runtime/turn-handlers.ts';
import type { Tx } from '../store/index.ts';
import { type ItemClass, classOf } from './classes.ts';
import { heldBack, heldNotes, heldWords } from './held.ts';
import { type Word, setWord, wordOf } from './less.ts';

export const LESS = 'attention_less';
export const HELD = 'attention_held';
/** The stream of `cursors` that says what the button of a line gives back. */
const ACCOUNT = 'attention';

const SAID: Readonly<Record<Word, string>> = {
  less: 'From now on things like this come without a notification.',
  never: 'You will never get a notification about things like this again.',
  more: 'From now on you get a notification about things like this again.',
};

/** "What did you hold back?" and "less like this", answered by code (R-440, R-441). */
export class AttentionTalk {
  readonly #clock: Clock;

  constructor(clock: Clock) {
    this.#clock = clock;
  }

  answer = (m: FirstMessage, ctx: HandlerContext): HandlerAnswer => {
    const all = core(tokensOf(m.words));
    const isHeld = isWhole(all, EN.held);
    const word = (['less', 'never', 'more'] as const).find((w) => isWhole(all, EN.attention[w]));
    if (!isHeld && word === undefined) return 'pass';
    return ctx.read((r): HandlerAnswer => {
      const deviceId = String(
        r.prepare('SELECT device_id FROM messages WHERE id = ?').get([m.id])?.['device_id'],
      );
      const { threadId, runId } = m;
      if (word === undefined) {
        const rows = this.held(r, deviceId, { space: m.space });
        const words = heldWords(rows, heldNotes(r, this.#clock.now()));
        return done((t) => putNotice(t, { code: HELD, text: words, threadId, runId }));
      }
      const item = resultAbove(r, threadId);
      const c = item === null ? null : classOf(r, item);
      return c === null ? 'pass' : done((t) => this.say(t, c, word, { threadId, runId }));
    });
  };
  held = (r: Reader, deviceId: string, o: { space?: string; days?: number } = {}): HeldBackRow[] =>
    heldBack(r, { ...o, now: this.#clock.now(), seen: new Visibility(r, deviceId) });

  /** Sets it, and shows one line with Undo. */
  say(t: Tx, c: ItemClass, word: Word, where: { threadId: string; runId?: string }): void {
    const before = wordOf(t, c) ?? 'more';
    setWord(t, c, word, this.#clock.now());
    const card = putNotice(t, { code: LESS, text: SAID[word], actions: ['undo', 'ack'], ...where });
    if (card === null) return;
    t.prepare('INSERT INTO cursors (account_id, stream, position, created_at) VALUES (?, ?, ?, ?)').run([
      ...[ACCOUNT, `card:${card}`, JSON.stringify({ c, before, word }), this.#clock.now()],
    ]);
  }
  onUndo: NoticeAct = (t, card, action) => {
    if (action !== 'undo') throw new XinuError('unsupported', 'this notice has no such button');
    const row = t
      .prepare('SELECT position FROM cursors WHERE account_id = ? AND stream = ?')
      .get([ACCOUNT, `card:${card.id}`]);
    if (row === undefined) throw new XinuError('conflict', 'this is too old to be taken back');
    const { c, before, word } = JSON.parse(String(row['position'])) as {
      c: ItemClass;
      before: Word;
      word: Word;
    };
    if ((wordOf(t, c) ?? 'more') !== word)
      throw new XinuError('conflict', 'this was changed again since then');
    setWord(t, c, before, this.#clock.now());
  };
}

const done = (write: (t: Tx) => unknown): HandlerAnswer => ({
  handled: (t) => {
    write(t);
    return undefined;
  },
});

/** What stands last in the talk before the owner's words, when work that began by itself has put it there. */
function resultAbove(r: Reader, threadId: string): string | null {
  const row = r
    .prepare(
      `SELECT ifnull(c.id, m.run_id) AS id FROM events e
         LEFT JOIN cards c ON e.type = 'card.created' AND c.id = e.payload ->> '$.card.id'
         LEFT JOIN messages m ON e.type = 'message.created' AND m.id = e.payload ->> '$.message.id'
       WHERE e.thread_id = ? AND e.type IN ('card.created', 'message.created')
         AND (c.id IS NOT NULL OR (m.role = 'bot' AND m.run_id IS NOT NULL))
       ORDER BY e.seq DESC LIMIT 1`,
    )
    .get([threadId]);
  return row === undefined ? null : String(row['id']);
}
