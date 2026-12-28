import type { NoticeCard } from '@xinu/proto';
import type { Account } from '../connections/types.ts';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { NoticeAct } from '../gateway/ports.ts';
import type { Correspondents } from '../policy/types.ts';
import type { Clock } from '../ports.ts';
import type { Tx } from '../store/index.ts';
import { BLOCK, UNBLOCK } from '../tries/notices.ts';
import type { OwnerAttempts, Tried as Attempted } from '../tries/ports.ts';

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
  /** Nothing but a name speaks against them. */
  isByName?: true;
}

/** So long as a line stays on the page. */
const KEEPS_MS = 90 * 24 * 60 * 60_000;
const BLOCKED = 'You blocked them, so nothing was done with it.';
const KNOWN = ' You know them, so I do not say this of that account again.';

/** Feeds "Who tried" with what was found in messages and files (R-702). The page, its notice and the list of blocked are one. */
export class Tries {
  readonly #clock: Clock;
  readonly #attempts: () => OwnerAttempts;
  readonly #people: () => Pick<Correspondents, 'confirm' | 'unconfirm'>;

  constructor(o: {
    clock: Clock;
    attempts: () => OwnerAttempts;
    people: () => Pick<Correspondents, 'confirm' | 'unconfirm'>;
  }) {
    this.#clock = o.clock;
    this.#attempts = o.attempts;
    this.#people = o.people;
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
    if (x.isByName === true) this.#offerKnown(t, id);
  }

  /** Beside "Block sender" on the notice about this try, where it has one. */
  #offerKnown(t: Tx, id: string): void {
    const row = t
      .prepare(
        `SELECT id, body FROM cards WHERE kind = 'notice' AND state = 'open'
           AND json_extract(body, '$.code') = 'who_tried' AND json_extract(body, '$.opens.id') = ?`,
      )
      .get([id]);
    if (row === undefined) return;
    const body = JSON.parse(String(row['body'])) as NoticeCard;
    if (body.actions.includes('i_know_them')) return;
    const actions = body.actions.flatMap((a) => (a === 'ack' ? ['i_know_them' as const, a] : [a]));
    t.updateCard(String(row['id']), { body: { ...body, actions } });
  }

  /** The buttons of the notice about whoever tried last. Each stands there afterwards as the way back. */
  readonly act: NoticeAct = (t, card, action, c) => {
    const id = card.kind === 'notice' ? card.body.opens?.id : undefined;
    if (card.kind !== 'notice' || id === undefined)
      throw new XinuError('conflict', 'this is too old to be changed');
    const { body } = card;
    if (action === 'other') {
      const label = this.#attempts().block(t, id) ? UNBLOCK : BLOCK;
      t.updateCard(card.id, { body: { ...body, other: { label } } });
      return 'stays';
    }
    if (action !== 'i_know_them' && action !== 'undo')
      throw new XinuError('unsupported', 'this notice has no such button');
    // A bot can have a command line in its hand.
    if (c.kind === 'cli') throw new XinuError('policy_blocked', 'whom you know is said in the app');
    const isKnown = action === 'i_know_them';
    this.#setKnown(t, id, isKnown);
    const actions = body.actions.map((a) => (a === action ? (isKnown ? 'undo' : 'i_know_them') : a));
    const text = isKnown ? `${body.text}${KNOWN}` : body.text.replace(KNOWN, '');
    t.updateCard(card.id, { body: { ...body, actions, text } });
    return 'stays';
  };

  /** The account behind this try is one that the owner knows, as if they had written there. */
  #setKnown(t: Tx, id: string, isKnown: boolean): void {
    const all = t
      .prepare(
        `SELECT DISTINCT n.account_id AS account, a.address FROM noted_tries n JOIN owner_attempts a ON a.id = n.attempt_id
         WHERE a.id = ? AND a.address IS NOT NULL`,
      )
      .all([id]);
    if (all.length === 0) throw new XinuError('conflict', 'this is too old to be changed');
    for (const x of all) {
      const [account, address] = [String(x['account']), String(x['address'])];
      if (isKnown) this.#people().confirm(t, account, address);
      else this.#people().unconfirm(t, account, address);
    }
  }

  tidy(t: Tx): void {
    t.prepare('DELETE FROM noted_tries WHERE created_at < ?').run([this.#clock.now() - KEEPS_MS]);
  }
}
