import type { JsonObject } from '@xinu/proto';
import { type Reader, isBlanked, readAction } from '../engine/rows.ts';
import { type Action, type ActionStates, type Receipt, openEnd } from '../engine/types.ts';
import type { Logger } from '../log.ts';
import type { Clock } from '../ports.ts';
import type { Tx } from '../store/index.ts';
import type { Started } from './acts.ts';

/** Rows of the log that receipts wait for. A device that never says anything stays among them until newer ones come. */
const MOST = 1_000;

/**
 * What a bot's act comes to by the log: how many of its things have said that they are what was asked, and in `awaits` the
 * rows of those that have said nothing and still may. With what was refused, was out of reach or gave way to a later wish the
 * act is done in part.
 */
export function receiptOf(r: Reader, { outcomes, rows }: Started, at: number): Receipt {
  const sent = [...new Set(rows.map((x) => x.id))];
  return counted({ confirmed: 0, of: outcomes.length + sent.length }, sent, r, at);
}
function counted(
  ...[was, sent, r, at]: [{ confirmed: number; of: number }, readonly number[], Reader, number]
): Receipt {
  const result = r.prepare('SELECT result FROM house_log WHERE id = ?');
  const ends = sent.map((id) => ({ id, is: result.get([id])?.['result'] }));
  // A jammed lock or a stuck vacuum can still reach the requested state and correct this same log row.
  const awaits = ends
    .filter(({ is }) => is === 'sent' || is === 'no_answer' || is === 'failed')
    .map(({ id }) => id);
  const confirmed = was.confirmed + ends.filter(({ is }) => is === 'confirmed').length;
  const isAll = confirmed === was.of;
  const ref: JsonObject = {
    ...{ confirmed, of: was.of },
    ...(awaits.length > 0 ? { awaits } : isAll ? {} : { part: true }),
  };
  return { level: isAll ? 'read_back' : 'submitted', ref, at };
}

interface LateParts {
  states: () => Pick<ActionStates, 'correct'>;
  clock: Clock;
  log: () => Logger;
}
/** Corrects the receipt of a bot's act when a thing says after it what came of it. */
export class LateReceipts {
  readonly #p: LateParts;
  /** The actions that wait for a row of the log. After a start nobody knows any more whose act a word of a thing answers. */
  readonly #waiting = new Map<number, Set<string>>();

  constructor(p: LateParts) {
    this.#p = p;
  }

  /** In the transaction of the receipt. A thing may have spoken between the answer of the tool and this. */
  noted(t: Tx, a: Action): void {
    const awaits = awaitedIn(a);
    if (awaits.length === 0 || this.#correct(t, a)) return;
    for (const row of awaits) {
      this.#waiting.set(row, (this.#waiting.get(row) ?? new Set<string>()).add(a.id));
      if (this.#waiting.size > MOST) this.#waiting.delete(this.#waiting.keys().next().value as number);
    }
  }
  /** In the transaction of an end. That a receipt cannot be written keeps no lamp from being shown as it is. */
  ended(t: Tx, row: number): void {
    for (const id of this.#waiting.get(row) ?? [])
      try {
        t.savepoint(() => this.#correct(t, readAction(t, id)));
      } catch (e) {
        this.#p.log().error('house.receipt', e, { action: id });
      }
  }
  /** Whether more of it is known than the receipt says. */
  #correct(t: Tx, a: Action): boolean {
    const awaits = awaitedIn(a);
    const { receipt } = a;
    if (awaits.length === 0 || receipt === undefined) return false;
    const was = { confirmed: Number(receipt.ref['confirmed']), of: Number(receipt.ref['of']) };
    const now = counted(was, awaits, t, this.#p.clock.now());
    if (openEnd(now) !== null && (now.ref['awaits'] as number[]).length === awaits.length) return false;
    this.#p.states().correct(t, a.id, now);
    return true;
  }
}

const awaitedIn = (a: Action): number[] => {
  const { awaits } = a.receipt?.ref ?? {};
  if (a.state !== 'confirmed' || isBlanked(a) || openEnd(a.receipt) !== 'awaited') return [];
  return (awaits as number[]).map(Number);
};
