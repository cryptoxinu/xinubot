import type { HouseActOutcome, HouseState } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import type { Clock } from '../ports.ts';
import type { Store, Tx } from '../store/index.ts';
import { setReach } from './adopting.ts';
import { needsItsWord } from './classes.ts';
import { takeBack } from './far/waiting.ts';
import type { Ability, Kind, Limits, Value } from './model.ts';
import { stateOf } from './model.ts';
import { readPart } from './rows.ts';
import { dropState, writeState } from './values.ts';
import { didNot, partName } from './words.ts';

/** How an act ended, as the log keeps it. `sent` and `away` are no end. */
export type End = 'confirmed' | 'no_answer' | 'refused' | 'replaced' | 'failed';
const ENDS: ReadonlySet<unknown> = new Set(['confirmed', 'no_answer', 'refused', 'replaced', 'failed']);
/** Kept for who asks a moment later, and not for ever. */
const MOST = 1_000;

/** What became of each act, and who waits to hear it. */
export class Results {
  readonly #o: { clock: Clock; store: () => Store };
  readonly #ends = new Map<number, HouseActOutcome>();
  readonly #waiting = new Map<number, (() => void)[]>();
  #onEnd: (t: Tx, row: number) => void = () => undefined;

  constructor(o: { clock: Clock; store: () => Store }) {
    this.#o = o;
  }

  /** Called in the transaction of each end, also of one that comes late. */
  onEnd(fn: (t: Tx, row: number) => void): void {
    this.#onEnd = fn;
  }

  /** Ends a row of the log, once or, when the device answers late, once more. */
  put(t: Tx, row: number, end: HouseActOutcome & { result: End }): void {
    t.prepare('UPDATE house_log SET result = ?, t_ack = ? WHERE id = ?').run([
      ...[end.result, end.result === 'confirmed' ? end.at : null, row],
    ]);
    this.#ends.delete(row);
    this.#ends.set(row, end);
    if (this.#ends.size > MOST) this.#ends.delete(this.#ends.keys().next().value as number);
    for (const fn of this.#waiting.get(row) ?? []) fn();
    this.#waiting.delete(row);
    this.#onEnd(t, row);
  }

  /** Null while it is under way, and when its part has gone and the row with it. */
  of(row: number, r?: Reader): HouseActOutcome | null {
    return (
      this.#ends.get(row) ??
      (r === undefined ? this.#o.store().readTx((x) => outcomeIn(x, row)) : outcomeIn(r, row))
    );
  }

  /** Resolves when the act has ended, or after `ms`. */
  wait(row: number, ms?: number): Promise<void> {
    return new Promise((resolve) => {
      const timer = ms === undefined ? null : this.#o.clock.setTimer(ms, resolve);
      const ended = (): void => {
        timer?.cancel();
        resolve();
      };
      this.#waiting.set(row, [...(this.#waiting.get(row) ?? []), ended]);
    });
  }
}

function outcomeIn(r: Reader, id: number): HouseActOutcome | null {
  const row = r
    .prepare(
      `SELECT l.*, p.name, p.name_by, p.kind, p.limits FROM house_log l JOIN house_parts p ON p.id = l.part_id WHERE l.id = ?`,
    )
    .get([id]);
  if (row === undefined || !ENDS.has(row['result'])) return null;
  const result = row['result'] as End;
  const { ability, asked } = askedIn(row);
  // As the sentence said it at the time: a name that a device gave itself stands in quotation marks.
  const name = partName({ name: String(row['name']), nameBy: String(row['name_by']) });
  const kind = row['kind'] as Kind;
  const limits = JSON.parse(String(row['limits'])) as Limits;
  const words = didNot(
    { name, kind, ability, value: asked, isWatched: needsItsWord(kind, ability, asked, limits) },
    result,
  );
  return {
    ...{ part: String(row['part_id']), result, at: Number(row['t_ack'] ?? row['at']) },
    ...(words === null ? {} : { words }),
  };
}
/** What a row of the log was asked, out of the form in which a device tells it. */
export function askedIn(row: Record<string, unknown>): { ability: Ability; asked: Value } {
  const to = JSON.parse(String(row['value_to'])) as Value;
  const isPosition = typeof to === 'object' && to !== null && 'position' in to;
  return { ability: row['ability'] as Ability, asked: isPosition ? (to['position'] ?? null) : to };
}

/** An act that a restart cut off, with the card that waits for it. */
export interface CutOff {
  row: number;
  card: string | null;
  at: number;
}
/** After a start: an act of before was sent or not, and nobody waits for it. The part is what it was before. */
export function recoverActs(t: Tx): CutOff[] {
  const rows = t.prepare("SELECT * FROM house_log WHERE result = 'sent' ORDER BY id DESC").all([]);
  return rows.map((row) => {
    const [part, ability] = [String(row['part_id']), row['ability'] as Ability];
    const there = readPart(t, part);
    const state = stateOf(there?.state ?? [], ability);
    if (state?.source === 'assumed') {
      const from = row['value_from'];
      const before: HouseState | undefined =
        from === null
          ? undefined
          : { ability, value: JSON.parse(String(from)) as Value, at: Number(row['at']), source: 'told' };
      putBack(t, part, ability, before);
    }
    const id = Number(row['id']);
    // The dispatcher commits t_out before it calls the device. A missing log row never proves non-delivery.
    const unsent = row['t_out'] === null && takeBack(t, id, part, ability, String(row['cause']));
    if (!unsent && there !== null && needsItsWord(there.kind, ability, askedIn(row).asked, there.limits))
      setReach(t, there.device, 'unconfirmed', Number(row['at']));
    t.prepare('UPDATE house_log SET result = ? WHERE id = ?').run([unsent ? 'replaced' : 'no_answer', id]);
    return { row: id, card: row['card_id'] === null ? null : String(row['card_id']), at: Number(row['at']) };
  });
}

export function putBack(t: Tx, part: string, ability: Ability, before: HouseState | undefined): void {
  if (before === undefined) dropState(t, part, ability);
  else writeState(t, part, before);
}
