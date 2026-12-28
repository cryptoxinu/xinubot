import type { Account } from '../connections/types.ts';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { NoticeAct } from '../gateway/ports.ts';
import type { Clock } from '../ports.ts';
import type { Tx } from '../store/index.ts';
import { BLOCK, UNBLOCK } from '../unlock/notices.ts';
import type { OwnerAttempts, Tried as Attempted } from '../unlock/ports.ts';

/** The services by which somebody else can write to the owner. */
export type Way = 'mail' | 'slack' | 'telegram';

/** One thing that somebody tried who is not the owner. */
export interface Tried {
  way: Way;
  kind: Extract<Attempted['kind'], 'imitator' | 'look_alike' | 'harmful'>;
  /** As they call themselves, and the address or number that the service gives. */
  who: string;
  address?: string | undefined;
  asked: string;
  done: string;
  /** Which message or file it was. The same one is counted once. */
  ref: string;
  account: Pick<Account, 'id'>;
  /** The one plain sentence for the owner. Without it the try only stands on the page. */
  line?: string;
}

/** So long as a line stays on the page. */
const KEEPS_MS = 90 * 24 * 60 * 60_000;
const BLOCKED = 'You blocked them, so nothing was done with it.';

/** Feeds "Who tried" with what was found in messages and files (R-702). The page, its notice and the list of blocked are one. */
export class Tries {
  readonly #clock: Clock;
  readonly #attempts: () => OwnerAttempts;

  constructor(o: { clock: Clock; attempts: () => OwnerAttempts }) {
    this.#clock = o.clock;
    this.#attempts = o.attempts;
  }

  isBlocked(r: Reader, way: Way, address: string): boolean {
    return this.#attempts().isBlocked(r, way, address);
  }

  note(t: Tx, x: Tried): void {
    const { way, who, address, asked, line } = x;
    const ref = `${way}:${x.account.id}:${x.ref}`;
    if (t.prepare('SELECT 1 AS n FROM noted_tries WHERE ref = ?').get([ref]) !== undefined) return;
    const isBlocked = address !== undefined && this.isBlocked(t, way, address);
    const id = this.#attempts().note(t, {
      ...{ way, who, asked },
      ...(address === undefined ? {} : { address }),
      ...(isBlocked ? { kind: 'blocked', done: BLOCKED } : { kind: x.kind, done: x.done }),
      ...(line === undefined ? { isQuiet: true as const } : { line }),
    });
    t.prepare('INSERT INTO noted_tries (ref, account_id, attempt_id, created_at) VALUES (?, ?, ?, ?)').run([
      ref,
      x.account.id,
      id,
      this.#clock.now(),
    ]);
  }

  /** The button of the notice: it blocks whoever tried last, and then stands there as the way back. */
  readonly act: NoticeAct = (t, card, action) => {
    if (action !== 'other') throw new XinuError('unsupported', 'this notice has no such button');
    const id = card.kind === 'notice' ? card.body.opens?.id : undefined;
    if (card.kind !== 'notice' || id === undefined)
      throw new XinuError('conflict', 'this is too old to be changed');
    const isBlocked = this.#attempts().block(t, id);
    t.updateCard(card.id, { body: { ...card.body, other: { label: isBlocked ? UNBLOCK : BLOCK } } });
    return 'stays';
  };

  tidy(t: Tx): void {
    t.prepare('DELETE FROM noted_tries WHERE created_at < ?').run([this.#clock.now() - KEEPS_MS]);
  }
}
