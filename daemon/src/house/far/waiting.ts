import type { HouseActOutcome, HouseKind, Json } from '@xinu/proto';
import type { Reader } from '../../engine/rows.ts';
import type { Logger } from '../../log.ts';
import type { Clock } from '../../ports.ts';
import type { Store, Tx } from '../../store/index.ts';
import type { Acts, Cause, Started, Target } from '../acts.ts';
import { type Happened, outcomeLine } from '../cards.ts';
import { classOf } from '../classes.ts';
import type { Ability, Limits, Value } from '../model.ts';
import { readPart } from '../rows.ts';
import { isBack } from './words.ts';

/** An order to shut, lock or switch something off, or to heat, is still meant hours later. Any other one is not. */
const LONG_MS = 12 * 60 * 60_000;
const SHORT_MS = 10 * 60_000;
/** So long the things of a house have to say how they are once its Mac is back. Then the order goes out all the same. */
const SETTLE_MS = 20_000;
/** What the owner touches again and again, or says as a step ("louder"), means the moment in which it is said. */
const OF_THE_MOMENT: ReadonlySet<Ability> = new Set<Ability>(['media', 'vacuum']);

/** For how long an order still makes sense. Null: it is of this moment alone. */
export function waitsFor(
  of: { kind: HouseKind; limits: Limits },
  ability: Ability,
  value: Value,
): number | null {
  if (OF_THE_MOMENT.has(ability) || value === 'stop') return null;
  const isMeantLong =
    classOf(of.kind, ability, value, of.limits) === 'safer' || value === 'off' || ability === 'target';
  return isMeantLong ? LONG_MS : SHORT_MS;
}

interface Row {
  id: number;
  home: string;
  target: Target;
  cause: Cause;
  logId: number;
  until: number;
}
const rowOf = (x: Record<string, unknown>): Row => ({
  ...{ id: Number(x['id']), home: String(x['home']), cause: String(x['cause']) as Cause },
  target: {
    ...{ part: String(x['part_id']), ability: x['ability'] as Ability },
    value: JSON.parse(String(x['value'])) as Json,
  },
  ...{ logId: Number(x['log_id']), until: Number(x['until']) },
});

interface WaitingParts {
  clock: Clock;
  log: () => Logger;
  store: () => Store;
  acts: Acts;
  nameOf: (r: Reader, home: string) => string;
  notice: (t: Tx, line: string, parts: string[]) => void;
}

/**
 * Orders of the owner for a thing whose Mac is away (R-683, point 7). Each is looked at once when that Mac is back, and
 * done only when it still makes sense: in time, and with nothing newer asked of that value. A bot and a rule wait for
 * nothing here: they are told, and decide anew.
 */
export class Waiting {
  readonly #o: WaitingParts;
  readonly #late = new Map<string, { cancel(): void }>();

  constructor(o: WaitingParts) {
    this.#o = o;
  }

  /** Returns for how long it waits. Null: it does not. The newest order for a value is the only one. */
  put(t: Tx, home: string, target: Target, cause: Cause): number | null {
    const part = readPart(t, target.part);
    const ms = part === null ? null : waitsFor(part, target.ability, target.value);
    if (ms === null || !cause.startsWith('you:')) return null;
    const now = this.#o.clock.now();
    t.prepare(
      `INSERT INTO house_waiting (home, part_id, ability, value, cause, log_id, until, created_at)
       VALUES (?1, ?2, ?3, ?4, ?5, (SELECT ifnull(max(id), 0) FROM house_log), ?6, ?7)
       ON CONFLICT (part_id, ability) DO UPDATE SET value = excluded.value, cause = excluded.cause,
         log_id = excluded.log_id, until = excluded.until, created_at = excluded.created_at`,
    ).run([...[home, target.part, target.ability, JSON.stringify(target.value), cause], ...[now + ms, now]]);
    return ms;
  }
  /** Of a device that is the owner's no more nothing is carried out. */
  forget = (t: Tx, device: string): void =>
    void t.prepare('DELETE FROM house_waiting WHERE cause = ?').run([`you:${device}`]);
  sweep = (t: Tx): void =>
    void t.prepare('DELETE FROM house_waiting WHERE until < ?').run([this.#o.clock.now()]);

  #rows = (r: Reader, home: string): Row[] =>
    r.prepare('SELECT * FROM house_waiting WHERE home = ? ORDER BY id').all([home]).map(rowOf);

  /** The Mac of that house is back, and its program has said what it holds. */
  back(home: string): void {
    const { store, clock } = this.#o;
    if (store().readTx((r) => this.#rows(r, home)).length === 0) return;
    this.#late.get(home)?.cancel();
    this.#late.set(
      home,
      clock.setTimer(SETTLE_MS, () => {
        this.#late.delete(home);
        this.#go(home, () => true);
      }),
    );
    this.heard(home);
  }
  /** Something there has said how it is, so what waits for that thing need not wait longer. */
  heard(home: string): void {
    if (!this.#late.has(home)) return;
    this.#go(home, (r, { target }) => {
      const part = readPart(r, target.part);
      return part?.reach === 'ok' && !this.#o.acts.isAwaited(part.id);
    });
  }
  /** The Mac is away again. What was not done waits on, for as long as it was meant to. */
  left(home: string): void {
    this.#late.get(home)?.cancel();
    this.#late.delete(home);
  }
  end(): void {
    for (const home of [...this.#late.keys()]) this.left(home);
  }

  #go(home: string, isReady: (r: Reader, row: Row) => boolean): void {
    const { store, acts, clock, log } = this.#o;
    const started = store().tx((t): Started | null => {
      const rows = this.#rows(t, home).filter((row) => isReady(t, row));
      for (const { id } of rows) t.prepare('DELETE FROM house_waiting WHERE id = ?').run([id]);
      const still = rows.filter((row) => row.until >= clock.now() && !wasAskedSince(t, row));
      const steps = still.map((row) => acts.start(t, [row.target], { cause: row.cause, reach: 'here' }));
      return steps.length === 0
        ? null
        : {
            outcomes: steps.flatMap((s) => s.outcomes),
            rows: steps.flatMap((s) => s.rows),
            steps: steps.flatMap((s) => s.steps),
            before: [],
          };
    });
    if (started !== null)
      void this.#tell(home, started).catch((e: unknown) => log().error('house.waited', e));
  }
  /** One card for all of them, once it is known what came of each. */
  async #tell(home: string, started: Started): Promise<void> {
    const { acts, store, nameOf, notice } = this.#o;
    const ends = new Map<number, HouseActOutcome | null>(
      await Promise.all(started.rows.map(async ({ id }) => [id, await acts.ended(id)] as const)),
    );
    store().tx((t) => {
      const all = started.steps.flatMap(({ target, outcome, row }): Happened[] => {
        const part = readPart(t, target.part);
        const end = outcome ?? (row === null ? null : (ends.get(row) ?? null));
        return part === null ? [] : [{ part, ability: target.ability, value: target.value, outcome: end }];
      });
      if (all.length === 0) return;
      notice(
        t,
        isBack(nameOf(t, home), outcomeLine(all)),
        all.map((h) => h.part.id),
      );
    });
  }
}

/** Whoever asked something else of that value since has the last word. What the thing itself said is no such word. */
const wasAskedSince = (r: Reader, { target, logId }: Row): boolean =>
  r
    .prepare(
      "SELECT 1 AS n FROM house_log WHERE part_id = ? AND ability = ? AND id > ? AND cause NOT IN ('switch', 'maker') LIMIT 1",
    )
    .get([target.part, target.ability, logId]) !== undefined;
