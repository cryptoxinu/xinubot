import type { HouseActOutcome, HouseState, PartId } from '@xinu/proto';
import type { Requests, State } from '@xinu/proto/house';
import { XinuError } from '../errors.ts';
import type { Logger } from '../log.ts';
import type { Clock } from '../ports.ts';
import type { Store, Tx } from '../store/index.ts';
import { setReach } from './adopting.ts';
import { classOf } from './classes.ts';
import { type Ability, type Value, asTold, isAct, isWhatWasAsked, stateOf } from './model.ts';
import { type PartRow, readPart } from './rows.ts';
import { changedPart, dropState, isNews, isUsable, writeLog, writeState } from './values.ts';
import { NOT_HOME, RECONNECTING, TOO_MANY, didNot, refusal } from './words.ts';

/** A tile waits this long for the device, and then goes back (rule 19). */
export const CONFIRM_MS = 3_000;
/** What the program gets of it: its answer has to be here before the tile gives up. */
const DEVICE_MS = 2_700;
/** What one act moves besides comes within this: a lamp that is switched on tells its level too. */
const FOLLOWS_MS = 3_000;
const STEADY: readonly Ability[] = ['power', 'lock', 'mode'];
const MINUTE = 60_000;
/** For bots and rules (R-478, point 6). The owner's own finger is not counted. */
const MOST = { part: 30, house: 120 } as const;

/** Who did it: `you:<device>`, `bot:<run>`, `rule:<occurrence>`; told by a device, `switch` or `maker`. */
export type Cause = `you:${string}` | `bot:${string}` | `rule:${string}` | 'you' | 'switch' | 'maker';

export interface Target {
  part: string;
  ability: Ability;
  value: Value;
}
export interface Started {
  /** What is known at once, by part. */
  outcomes: HouseActOutcome[];
  /** The rows of the log whose end is still to come. */
  rows: { id: number; part: string }[];
  /** The values before, for "Undo". */
  before: { part: PartId; ability: Ability; value: Value }[];
}
interface Pending extends Target {
  id: number;
  /** What the part was before the first of the acts that overlap. */
  before: HouseState | undefined;
  name: string;
  kind: PartRow['kind'];
  cause: Cause;
  timer: { cancel(): void };
}
type Answer = Requests['act']['result'];

/** What the house says when it cannot do a thing now. It is no fault of ours, so no log speaks of it. */
const EXPECTED: ReadonlySet<string> = new Set(['house_no_answer', 'house_away', 'house_refused']);

const key = (part: string, ability: string): string => `${part}|${ability}`;

export interface ActsOptions {
  clock: Clock;
  log: () => Logger;
  store: () => Store;
  /** Rejects when the program is not there. */
  send: (m: Requests['act']['params']) => Promise<Answer>;
}

/** Switches things, and keeps what they are: each value with its age, who said it, and who made it so. */
export class Acts {
  readonly #o: ActsOptions;
  /** The newest act on each value. Only that one settles it. */
  readonly #pending = new Map<string, Pending>();
  /** Written and not yet sent: the change that wrote them has only just committed. */
  readonly #unsent = new Set<number>();
  readonly #ends = new Map<number, HouseActOutcome>();
  readonly #waiting = new Map<number, ((o: HouseActOutcome | null) => void)[]>();
  readonly #recent = new Map<string, Pick<Pending, 'cause' | 'ability' | 'value'> & { at: number }>();
  #counted: { part: string; at: number }[] = [];

  constructor(o: ActsOptions) {
    this.#o = o;
  }

  /**
   * Writes what is wanted, in the transaction of the caller, and sends it when that has committed. Nothing is sent for a
   * change that was taken back. Throws for a part or a value that cannot be; what may not be done is an outcome.
   */
  start(
    t: Tx,
    targets: readonly Target[],
    o: { cause: Cause; reach: 'here' | 'away' | 'lost'; tTap?: number },
  ): Started {
    const now = this.#o.clock.now();
    const started: Started = { outcomes: [], rows: [], before: [] };
    const sends: Pending[] = [];
    for (const { part: id, ability, value } of targets) {
      const part = readPart(t, id);
      if (part === null) throw new XinuError('invalid_argument', 'no such part in the house');
      if (!part.abilities.includes(ability) || !isAct(ability, value, part.limits))
        throw new XinuError('invalid_argument', `${part.kind} takes no such value for ${ability}`);
      const end = (result: HouseActOutcome['result'], words?: string): void => {
        started.outcomes.push({ part: part.id, result, at: now, ...(words === undefined ? {} : { words }) });
      };
      if (classOf(part.kind, ability, value, part.limits) === 'guarded') {
        end('refused', refusal(part.kind));
        continue;
      }
      if (o.reach !== 'here') {
        end('away', o.reach === 'away' ? NOT_HOME : RECONNECTING);
        continue;
      }
      const state = stateOf(part.state, ability);
      const was = this.#pending.get(key(id, ability));
      const isSo = state !== undefined && state.source !== 'assumed' && part.tells && part.reach === 'ok';
      if (was === undefined && isSo && isWhatWasAsked(ability, value, state.value)) {
        end('confirmed');
        continue;
      }
      if (!this.#mayDo(o.cause, id, now)) {
        end('refused', TOO_MANY);
        continue;
      }
      const before = was === undefined ? state : was.before;
      const to = asTold(ability, value, before?.value);
      const times = { ...(o.tTap === undefined ? {} : { tTap: o.tTap }), tIn: now };
      const from = before?.value ?? null;
      const row = writeLog(t, {
        part: id,
        ability,
        from,
        to,
        cause: o.cause,
        result: 'sent',
        at: now,
        ...times,
      });
      writeState(t, id, { ability, value: to, at: now, source: 'assumed' });
      changedPart(t, id);
      started.rows.push({ id: row, part: id });
      if (before !== undefined && before.source !== 'assumed')
        started.before.push({ part: part.id, ability, value: before.value });
      sends.push({
        ...{ id: row, part: id, ability, value, before, name: part.name, kind: part.kind, cause: o.cause },
        timer: { cancel: () => undefined },
      });
    }
    // After the commit: the rows say then whether it was one.
    for (const p of sends) this.#unsent.add(p.id);
    if (sends.length > 0) queueMicrotask(() => this.#afterCommit(sends));
    return started;
  }

  #mayDo(cause: Cause, part: string, now: number): boolean {
    if (cause.startsWith('you')) return true;
    this.#counted = this.#counted.filter((c) => now - c.at < MINUTE);
    if (this.#counted.length >= MOST.house) return false;
    if (this.#counted.filter((c) => c.part === part).length >= MOST.part) return false;
    this.#counted.push({ part, at: now });
    return true;
  }

  #afterCommit(sends: readonly Pending[]): void {
    for (const p of sends) this.#unsent.delete(p.id);
    const there = this.#o
      .store()
      .readTx((r) =>
        sends.filter((p) => r.prepare('SELECT 1 AS n FROM house_log WHERE id = ?').get([p.id]) !== undefined),
      );
    for (const p of there) {
      const at = key(p.part, p.ability);
      const older = this.#pending.get(at);
      // The newer wish is the one that counts. The older is over, and what becomes of the part is the newer one's.
      if (older !== undefined) this.#end(older, 'confirmed');
      this.#pending.set(at, p);
      const { cause, ability, value } = p;
      this.#recent.set(p.part, { cause, ability, value, at: this.#o.clock.now() });
      p.timer = this.#o.clock.setTimer(CONFIRM_MS, () => this.#settle(p, 'no_answer'));
      void this.#send(p);
    }
  }

  async #send(p: Pending): Promise<void> {
    this.#times(p.id, 't_out');
    let result: Answer['result'];
    try {
      const { part, ability, value } = p;
      ({ result } = await this.#o.send({ part: part, ability, value, deadlineMs: DEVICE_MS }));
    } catch (e) {
      if (!(e instanceof XinuError) || !EXPECTED.has(e.code)) this.#o.log().error('house.act_failed', e);
      result = 'no_answer';
    }
    // 'sent': the device has it and has not said what it is now. Its own word settles it, or the time.
    if (result !== 'sent') this.#settle(p, result);
  }
  #times(id: number, column: 't_out' | 't_ack'): void {
    const now = this.#o.clock.now();
    this.#o.store().tx((t) => {
      t.prepare(`UPDATE house_log SET ${column} = ? WHERE id = ? AND ${column} IS NULL`).run([now, id]);
    });
  }

  #settle(p: Pending, result: 'confirmed' | 'no_answer' | 'refused'): void {
    if (this.#pending.get(key(p.part, p.ability)) !== p) return;
    this.#o.store().tx((t) => this.#settleIn(t, p, result));
  }
  #settleIn(t: Tx, p: Pending, result: 'confirmed' | 'no_answer' | 'refused'): void {
    this.#pending.delete(key(p.part, p.ability));
    const part = readPart(t, p.part);
    const state = part === null ? undefined : stateOf(part.state, p.ability);
    if (state?.source === 'assumed') {
      const at = this.#o.clock.now();
      if (result === 'confirmed') writeState(t, p.part, { ...state, at, source: 'set' });
      else back(t, p.part, p.ability, p.before);
      changedPart(t, p.part);
    }
    if (result === 'no_answer' && part !== null) setReach(t, part.device, 'no_answer', this.#o.clock.now());
    this.#endIn(t, p, result);
  }
  #end(p: Pending, result: 'confirmed' | 'no_answer' | 'refused'): void {
    this.#o.store().tx((t) => this.#endIn(t, p, result));
  }
  #endIn(t: Tx, p: Pending, result: 'confirmed' | 'no_answer' | 'refused'): void {
    p.timer.cancel();
    const at = this.#o.clock.now();
    t.prepare('UPDATE house_log SET result = ?, t_ack = ? WHERE id = ?').run([
      ...[result, result === 'confirmed' ? at : null, p.id],
    ]);
    const words = result === 'confirmed' ? undefined : didNot(p.name, p.kind, p.ability, p.value);
    const end: HouseActOutcome = {
      ...{ part: p.part, result, at },
      ...(words === undefined ? {} : { words }),
    };
    this.#ends.set(p.id, end);
    // Kept for who asks a moment later, and not for ever.
    if (this.#ends.size > 1_000) this.#ends.delete(this.#ends.keys().next().value as number);
    for (const fn of this.#waiting.get(p.id) ?? []) fn(end);
    this.#waiting.delete(p.id);
  }

  /**
   * What became of a row of the log. One that is not known any more is read from the log itself; null when it is gone from
   * there too, with the part that it was of, and nothing is under way that could end it.
   */
  ended(id: number): Promise<HouseActOutcome | null> {
    const known = this.outcomeOf(id);
    const isUnderWay = this.#unsent.has(id) || [...this.#pending.values()].some((p) => p.id === id);
    if (known !== null || !isUnderWay) return Promise.resolve(known);
    return new Promise((resolve) => this.#waiting.set(id, [...(this.#waiting.get(id) ?? []), resolve]));
  }
  outcomeOf(id: number): HouseActOutcome | null {
    return this.#ends.get(id) ?? this.#o.store().readTx((r) => outcomeIn(r, id));
  }

  /** A device told what it is (rule 20). It is written when it is news, with who made it so. */
  told(t: Tx, s: State, by?: 'switch' | 'maker'): void {
    if (!isUsable(s)) return;
    const part = readPart(t, s.part);
    if (part === null || !part.abilities.includes(s.ability)) return;
    const { ability, at } = s;
    const before = stateOf(part.state, ability);
    const value =
      isPress(s) && before !== undefined ? { ...(before.value as object), ...(s.value as object) } : s.value;
    const pending = this.#pending.get(key(s.part, ability));
    if (pending !== undefined && isWhatWasAsked(ability, pending.value, value)) {
      writeState(t, s.part, { ability, value, at, source: 'set' });
      changedPart(t, s.part);
      this.#pending.delete(key(s.part, ability));
      this.#endIn(t, pending, 'confirmed');
      return;
    }
    // While an act is under way, an older word of the device does not take back what the owner sees.
    if (pending !== undefined) {
      pending.before = { ability, value, at, source: s.source };
      return;
    }
    if (!isPress(s) && !isNews(ability, before, value, at)) return;
    const recent = this.#recent.get(s.part);
    // What is on or off, locked or not, does not move on by itself: another value than was asked is another hand's.
    const isOther =
      recent?.ability === ability &&
      STEADY.includes(ability) &&
      !isWhatWasAsked(ability, recent.value, value);
    const follows = by === undefined && recent !== undefined && !isOther && at - recent.at <= FOLLOWS_MS;
    const cause: Cause = follows && ability !== 'sensor' ? recent.cause : (by ?? 'switch');
    writeState(t, s.part, { ability, value, at, source: s.source });
    writeLog(t, { part: s.part, ability, from: before?.value ?? null, to: value, cause, result: 'told', at });
    changedPart(t, s.part);
  }

  /** The program is gone, or the house is: what waits is over now, and nothing is kept for later (rule 3). */
  dropAll(t: Tx): void {
    for (const p of [...this.#pending.values()]) this.#settleIn(t, p, 'no_answer');
  }
  forget(t: Tx, parts: readonly string[]): void {
    for (const p of [...this.#pending.values()])
      if (parts.includes(p.part)) this.#settleIn(t, p, 'no_answer');
    for (const part of parts) this.#recent.delete(part);
  }

  /** After a start: an act of before was sent or not, and nobody waits for it. The part is what it was before. */
  recover(t: Tx): void {
    const rows = t.prepare("SELECT * FROM house_log WHERE result = 'sent' ORDER BY id DESC").all([]);
    for (const row of rows) {
      const [part, ability] = [String(row['part_id']), row['ability'] as Ability];
      const state = stateOf(readPart(t, part)?.state ?? [], ability);
      if (state?.source === 'assumed') {
        const from = row['value_from'];
        const before: HouseState | undefined =
          from === null
            ? undefined
            : { ability, value: JSON.parse(String(from)) as Value, at: Number(row['at']), source: 'told' };
        back(t, part, ability, before);
      }
      t.prepare("UPDATE house_log SET result = 'no_answer' WHERE id = ?").run([Number(row['id'])]);
    }
  }
}

const isPress = (s: State): boolean =>
  s.ability === 'sensor' && typeof s.value === 'object' && s.value !== null && 'press' in s.value;

function back(t: Tx, part: string, ability: Ability, before: HouseState | undefined): void {
  if (before === undefined) dropState(t, part, ability);
  else writeState(t, part, before);
}

function outcomeIn(r: Pick<Tx, 'prepare'>, id: number): HouseActOutcome | null {
  const row = r
    .prepare(
      `SELECT l.*, p.name, p.kind FROM house_log l JOIN house_parts p ON p.id = l.part_id WHERE l.id = ?`,
    )
    .get([id]);
  const result = row?.['result'];
  if (row === undefined || (result !== 'confirmed' && result !== 'no_answer' && result !== 'refused'))
    return null;
  const [ability, to] = [row['ability'] as Ability, JSON.parse(String(row['value_to'])) as Value];
  const asked = typeof to === 'object' && to !== null && 'position' in to ? (to['position'] ?? null) : to;
  return {
    ...{ part: String(row['part_id']), result, at: Number(row['t_ack'] ?? row['at']) },
    ...(result === 'confirmed'
      ? {}
      : { words: didNot(String(row['name']), row['kind'] as PartRow['kind'], ability, asked) }),
  };
}
