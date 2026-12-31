import type { HouseAsk, HouseKind, Json } from '@xinu/proto';
import type { Reader } from '../../engine/rows.ts';
import type { Logger } from '../../log.ts';
import type { Clock } from '../../ports.ts';
import type { Store, Tx } from '../../store/index.ts';
import type { Acts, Cause, Target } from '../acts.ts';
import { outcomeLine } from '../cards.ts';
import { classOf, hasChoice } from '../classes.ts';
import { type Ability, type Limits, type Value, LIGHT, isAct } from '../model.ts';
import { readPart } from '../rows.ts';
import { ONCE_OVER_NEVER, signFor, wouldDo } from '../words.ts';
import { isBack, quoted, willDo } from './words.ts';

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
  state: 'waiting' | 'sent' | 'ended';
  dispatch: number | null;
  needsSignature: boolean;
  id: number;
  home: string;
  target: Target;
  cause: Cause;
  logId: number;
  until: number;
}
const rowOf = (x: Record<string, unknown>): Row => ({
  ...{ id: Number(x['id']), home: String(x['home']), cause: String(x['cause']) as Cause },
  state: x['state'] as Row['state'],
  needsSignature: x['needs_signature'] === 1,
  dispatch: x['dispatch'] as number | null,
  target: {
    ...(x['quiet'] === 1 ? { quiet: true as const } : {}),
    ...(x['require_group'] === null
      ? {}
      : { requireGroup: JSON.parse(x['require_group'] as string) as string | null }),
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
  notice: (t: Tx, line: string, parts: string[], ask?: HouseAsk) => string | null;
  allowed: (r: Reader, home: string) => boolean;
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

  /** Stop and immediate commands supersede a queued command too. A dispatch still owes its result. */
  replace(t: Tx, target: Target): void {
    for (const row of waitingFor(t, target.part)) {
      if (supersedes(target, row.target)) t.prepare('DELETE FROM house_waiting WHERE id = ?').run([row.id]);
    }
  }

  put(t: Tx, home: string, target: Target, cause: Cause): string | null {
    const part = readPart(t, target.part);
    if (part === null || !cause.startsWith('you:') || !this.#o.allowed(t, home)) return null;
    const { ability, value, quiet, requireGroup } = target;
    const sign = classOf(part.kind, ability, value, part.limits) === 'guarded';
    const ms = sign ? LONG_MS : waitsFor(part, ability, value);
    if (ms === null) return null;
    const now = this.#o.clock.now();
    // Never keep or reuse an approval. A guarded order only authorizes a request for a fresh signature.
    t.prepare(
      `INSERT INTO house_waiting (home, part_id, ability, value, needs_signature, quiet, require_group, cause, log_id, until, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, (SELECT ifnull(max(id), 0) FROM house_log), ?, ?)`,
    ).run([
      home,
      target.part,
      ability,
      JSON.stringify(value),
      sign ? 1 : 0,
      quiet ? 1 : 0,
      requireGroup === undefined ? null : JSON.stringify(requireGroup),
      cause,
      now + ms,
      now,
    ]);
    return willDo(this.#o.nameOf(t, home), ms, wouldDo(quoted(part.name), ability, value), sign);
  }

  check(t: Tx, home: string): void {
    if (!this.#o.allowed(t, home))
      t.prepare("UPDATE house_waiting SET state='ended' WHERE state='waiting' AND home=?").run([home]);
    const now = this.#o.clock.now();
    for (const row of this.#rows(t, home)) {
      if (row.state === 'waiting' && row.until < now)
        this.#finish(t, row, 'The time for this order ran out. Nothing was sent.');
      if (row.state === 'sent' && (row.dispatch === null || !this.#o.acts.isUnderWay(row.dispatch)))
        this.#tell(t, row);
      if (row.state === 'ended')
        this.#finish(t, row, 'Permission to use this Mac ended. I cancelled the waiting order.');
    }
  }

  forget(t: Tx, device: string): void {
    t.prepare('DELETE FROM house_waiting WHERE cause = ?').run([`you:${device}`]);
    if (this.#rows(t, device).length > 0)
      this.#o.notice(t, 'I cancelled the waiting orders for the Mac you removed.', []);
  }

  sweep(t: Tx): void {
    for (const { home } of t.prepare('SELECT DISTINCT home FROM house_waiting').all([]))
      this.check(t, String(home));
  }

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
    const sent = store().tx((t) => {
      this.check(t, home);
      const pending: number[] = [];
      for (const row of this.#rows(t, home)) {
        if (row.state !== 'waiting' || !isReady(t, row)) continue;
        const { target, cause, id } = row;
        const { part: idOfPart, ability, value } = target;
        const part = readPart(t, idOfPart);
        if (
          part === null ||
          part.home !== home ||
          row.until < clock.now() ||
          wasAskedSince(t, row) ||
          !part.abilities.includes(ability) ||
          !isAct(ability, value, part.limits)
        ) {
          this.#finish(t, row, 'This order no longer applies. Nothing was sent.');
          continue;
        }
        if (row.needsSignature || classOf(part.kind, ability, value, part.limits) === 'guarded') {
          const never = hasChoice(part) && part.choice === 'never' ? ` ${ONCE_OVER_NEVER}` : '';
          this.#finish(t, row, isBack(this.#o.nameOf(t, home), `${signFor(part, target)}${never}`), {
            kind: 'sign',
            parts: [part.id],
            set: [{ ability, value }],
          });
          continue;
        }
        // Acts sends after commit. This transaction commits both its log entry and our dispatch marker.
        const [step] = acts.start(t, [target], { cause, reach: 'here' }).steps;
        if (step?.outcome?.result === 'away') continue;
        if (step === undefined || step.row === null) {
          this.#finish(t, row, step?.outcome?.words ?? 'Nothing was sent.');
          continue;
        }
        t.prepare("UPDATE house_waiting SET state='sent',dispatch=? WHERE id=?").run([step.row, id]);
        pending.push(step.row);
      }
      return pending;
    });
    for (const dispatch of sent)
      void acts
        .ended(dispatch)
        .then(() =>
          store().tx((t) => {
            const rows = t
              .prepare("SELECT * FROM house_waiting WHERE state='sent' AND dispatch=?")
              .all([dispatch]);
            for (const row of rows) this.#tell(t, rowOf(row));
          }),
        )
        .catch((e: unknown) => log().error('house.waited', e));
  }

  #tell(t: Tx, row: Row): void {
    const { target, dispatch, home } = row;
    const part = readPart(t, target.part);
    const outcome = dispatch === null ? null : this.#o.acts.outcomeOf(dispatch, t);
    const line =
      part === null || outcome === null || outcome.result === 'no_answer'
        ? 'I do not know if it arrived. I did not send it again.'
        : outcomeLine([{ part, ability: target.ability, value: target.value, outcome }]);
    this.#finish(t, row, isBack(this.#o.nameOf(t, home), line));
  }

  /** A committed notice is the receipt. With no destination, keep the row for the next pass. */
  #finish(t: Tx, row: Row, line: string, ask?: HouseAsk): void {
    if (this.#o.notice(t, line, [row.target.part], ask) !== null)
      t.prepare('DELETE FROM house_waiting WHERE id=?').run([row.id]);
  }
}

/** A scene can set colour, brightness and power together. Off contradicts those settings, and white replaces colour. */
function supersedes(next: Target, old: Target): boolean {
  if (next.ability === old.ability) return true;
  if (!LIGHT.includes(next.ability) || !LIGHT.includes(old.ability)) return false;
  if (next.ability === 'power') return next.value === 'off';
  if (old.ability === 'power') return old.value === 'off' && !next.quiet;
  return next.ability !== 'level' && old.ability !== 'level';
}

const waitingFor = (r: Reader, part: string): Row[] =>
  r.prepare("SELECT * FROM house_waiting WHERE part_id = ? AND state = 'waiting'").all([part]).map(rowOf);

/** A restart before the send marker leaves the original deadline and the need for a signature intact. */
export function takeBack(t: Tx, dispatch: number, part: string, ability: Ability, cause: string): boolean {
  const found = t
    .prepare(
      `SELECT * FROM house_waiting WHERE state = 'sent' AND dispatch = ? AND part_id = ? AND ability = ? AND cause = ?`,
    )
    .get([dispatch, part, ability, cause]);
  if (found === undefined) return false;
  const row = rowOf(found);
  if (waitingFor(t, part).some((next) => next.id > row.id && supersedes(next.target, row.target)))
    t.prepare('DELETE FROM house_waiting WHERE id = ?').run([row.id]);
  else
    t.prepare(
      "UPDATE house_waiting SET state = 'waiting', log_id = dispatch, dispatch = NULL WHERE id = ?",
    ).run([row.id]);
  return true;
}

/** A later instruction counts, but not a reading, nor a compatible setting of the same scene. */
function wasAskedSince(r: Reader, { target, logId }: Row): boolean {
  const rows = r
    .prepare(
      `SELECT ability, value_to FROM house_log WHERE part_id = ? AND id > ? AND cause NOT IN ('switch', 'maker')`,
    )
    .all([target.part, logId]);
  return rows.some((row) =>
    supersedes(
      {
        part: target.part,
        ability: row['ability'] as Ability,
        value: JSON.parse(String(row['value_to'])) as Value,
      },
      target,
    ),
  );
}
