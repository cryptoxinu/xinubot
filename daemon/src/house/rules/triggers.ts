import type { Json } from '@xinu/proto';
import { type Reader, isPaused } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import type { Logger } from '../../log.ts';
import type { Clock } from '../../ports.ts';
import { type Automation, type Trigger, nameOf } from '../../scheduler/automation.ts';
import { LOOP, inForce } from '../../scheduler/holds.ts';
import type { Fire, TriggerHost } from '../../scheduler/module.ts';
import { firstOf, move, skipWaiting } from '../../scheduler/occurrences.ts';
import { OVER, type Stored, findAutomation, occurrencesWhere } from '../../scheduler/rows.ts';
import type { TriggerSource, Watch } from '../../scheduler/triggers/port.ts';
import {
  type Watched,
  patchState,
  patchWatched,
  watchedBy,
  watchedOfOne,
} from '../../scheduler/triggers/rows.ts';
import type { Store, Tx } from '../../store/index.ts';
import { NONE } from '../../tools/labels.ts';
import type { Cause, SameReading } from '../acts.ts';
import type { House } from '../house.ts';
import { isOfNow, stateOf } from '../model.ts';
import { readPart } from '../rows.ts';
import { startWords } from './overlap.ts';
import { houseOf, placeOf } from './place.ts';
import { type Phones, type PresenceRow, isSomebodyHome, meansOf } from './presence.ts';
import { partIn } from './reach.ts';
import { type SunTime, nextSun } from './sun.ts';
import { type HouseRule, type HouseWhen, type WhenSun, WINDOW, isSame, isYes } from './types.ts';
import {
  type News,
  crossed,
  isDanger,
  isSo,
  isStartedBy,
  standsNow,
  watchedBy as watchedIn,
} from './when.ts';

/** What cannot tell by itself is asked this often while a rule waits for it (rule 40 of L92). */
export const ASK_MS = 5 * 60_000;
/** One rule starts at most this often in a minute, and rules start each other at most so far (R-482, point 2). */
const MOST = 6;
const MINUTE = 60_000;
const DEEPEST = 3;
const PRESENCE = 'presence';

export type HouseTrigger = Extract<Trigger, { kind: 'house' }>;
/** What stands in the row of a watch. */
interface State {
  /** What it hears of: a value of a part, a scene, or who is home. Null: the sun, which only the clock tells. */
  on: string | null;
  /** Of a line that is crossed: whether it can cross it now. */
  armed?: boolean;
  next?: SunTime;
  /** The place for which `next` was worked out. */
  place?: string;
  /** The part cannot tell by itself. */
  asks?: true;
  /** Of what goes on, a danger or "for ten minutes": the start that it has had since it began. */
  begun?: string;
}
const asJson = (s: State): Json => s as unknown as Json;
const whenOf = (t: Trigger): HouseWhen | null =>
  t.kind === 'house' ? (t.when as unknown as HouseWhen) : null;
export const ruleIn = (a: Pick<Automation, 'job'> | null): HouseRule | null =>
  a?.job?.runner === 'house' ? (a.job.params as unknown as HouseRule) : null;

const windowOf = (a: Automation): number => (ruleIn(a)?.window ?? WINDOW) * 1000;

function heardBy(when: HouseWhen): string | null {
  if ('presence' in when) return PRESENCE;
  if ('scene' in when) return `scene|${when.scene}`;
  const seen = watchedIn(when);
  return seen === null ? null : `${seen.part}|${seen.ability}`;
}
const keyOfSun = ({ sun, offset }: WhenSun, { day }: SunTime): string =>
  `h:sun:${sun}:${day}${offset === 0 ? '' : `:${offset}`}`;

interface Waiting {
  row: Watched;
  s: Stored;
  a: Automation;
  when: HouseWhen;
  state: State;
}
interface Event {
  /** What makes it another one than the event before it. */
  key: string;
  at: number;
  cause: Cause | null;
  /** So long after it the rule starts. */
  after?: number;
  /** It is over before it began: nobody was there in time, or nobody can say when it was. */
  over?: 'missed' | 'unseen';
}

export interface StartParts {
  house: House;
  clock: Clock;
  log: () => Logger;
  store: () => Store;
  host: () => TriggerHost;
  fire: () => Fire;
}

/** What starts the rules of the house: the sun by the clock, and all else in the transaction that writes it (rule 36). */
export class Starts {
  readonly #p: StartParts;
  #scenes = 0;

  constructor(p: StartParts) {
    this.#p = p;
  }

  // For L19: where a rule waits, and what the clock brings.

  readonly source: TriggerSource<HouseTrigger> = {
    everyMinutes: () => null,
    check(_, { a, trigger }) {
      const rule = ruleIn(a);
      if (rule === null || a.trigger.kind !== 'house' || !isSame(rule.when as unknown as Json, trigger.when))
        throw new XinuError('invalid_argument', 'what happens at home starts a rule for the home alone', {
          field: 'trigger',
        });
    },
    begin: (r, w) => asJson(this.#begin(r, w.trigger.when as unknown as HouseWhen)),
    nextAt: (_, state) => {
      const { next, asks } = state as unknown as State;
      return next?.at ?? (asks === true ? this.#p.clock.now() + ASK_MS : null);
    },
    poll: (w, state) => this.#poll(w, state as unknown as State | null),
    recheck: (r, w, keys, when) => ({ keys: when === 'start' && !this.#stillSo(r, w) ? [] : keys }),
    describe: (r, trigger) => startWords(trigger.when as unknown as HouseWhen, houseOf(this.#p.house, r)),
  };

  #begin(r: Reader, when: HouseWhen): State {
    if ('sun' in when) return this.#sun(r, when);
    const seen = watchedIn(when);
    const part = seen === null ? null : readPart(r, seen.part);
    const state: State = { on: heardBy(when), ...(part?.tells === false ? { asks: true } : {}) };
    if (part === null || seen === null || !('sensor' in when) || isYes(when.what)) return state;
    const value = stateOf(part.state, seen.ability)?.value;
    return value === undefined ? state : { ...state, armed: crossed(when, value, undefined).armed };
  }
  #sun(r: Reader, when: WhenSun): State {
    const place = placeOf(r);
    if (place === null) return { on: null };
    const next = nextSun(when, place, this.#p.clock.now());
    return { on: null, place: JSON.stringify(place), ...(next === null ? {} : { next }) };
  }

  async #poll(w: Watch<HouseTrigger>, was: State | null) {
    const { clock, store, house } = this.#p;
    const when = w.trigger.when as unknown as HouseWhen;
    const state = was ?? store().readTx((r) => this.#begin(r, when));
    if ('sun' in when) {
      const place = store().readTx(placeOf);
      if (place === null || state.place !== JSON.stringify(place) || state.next === undefined)
        return { firings: [], state: asJson(store().readTx((r) => this.#sun(r, when))) };
      const due: SunTime[] = [];
      let next: SunTime | null = state.next;
      for (; next !== null && next.at <= clock.now(); next = nextSun(when, place, next.at)) due.push(next);
      return {
        // Of several that nobody was there for only the last one can still count.
        firings: due.map((d, i) => ({
          ...{ key: keyOfSun(when, d), dueAt: d.at, labels: NONE },
          ...(i < due.length - 1 ? { over: 'missed' } : {}),
        })),
        state: asJson({ on: null, place: state.place, ...(next === null ? {} : { next }) }),
      };
    }
    const part = watchedIn(when)?.part;
    // What it answers is news like any other, and starts the rule in the transaction that writes it.
    if (state.asks === true && part !== undefined)
      await house.read(part).catch((e: unknown) => {
        if (!(e instanceof XinuError)) this.#p.log().error('house.rules.read', e);
      });
    return { firings: [], state: asJson(state) };
  }

  /** "On for 10 minutes": it has to be so still when they are over, and by a word of now. */
  #stillSo(r: Reader, w: Watch<HouseTrigger>): boolean {
    const when = w.trigger.when as unknown as HouseWhen;
    if (!('state' in when) || when.for === undefined) return true;
    if (this.#p.house.acts.awaitsReading(when.state, when.ability)) return false;
    const part = partIn(houseOf(this.#p.house, r), when.state);
    return part !== undefined && isOfNow(part.reach) && isSo(when, stateOf(part.state, when.ability)?.value);
  }

  // What the house tells.

  /** A gap ends an unfinished wait immediately. Completed starts and danger warnings stand. */
  silent(t: Tx, parts: readonly string[]): void {
    if (parts.length === 0) return;
    const lost = new Set(parts);
    this.#safely(t, () => {
      for (const { when, s } of this.#watched(t, watchedBy(t, 'house'))) {
        if ('state' in when && when.for !== undefined && lost.has(when.state))
          endWait(this.#p.host().p, t, s, 'changed');
      }
    });
  }

  /** A part is another than it was, or was pressed. */
  heard(t: Tx, n: News): void {
    this.#safely(t, () => {
      for (const w of this.#waiting(t, `${n.part}|${n.ability}`)) this.#heardOne(t, w, n);
    });
  }
  #heardOne(t: Tx, w: Waiting, n: News): void {
    const { when, state, row, a } = w;
    const word = typeof n.value === 'object' ? (n.press ?? '') : String(n.value);
    // It may have turned as long ago as nobody had heard of it, and what is older than its window starts nothing.
    const isOld = n.since !== undefined && this.#p.clock.now() - n.since > windowOf(a);
    const event: Event = {
      ...{ at: n.at, cause: n.cause, ...(isOld ? { over: 'unseen' as const } : {}) },
      key: `t${n.at}:${n.row === null ? word : String(n.row)}`,
    };
    if (n.press === undefined && standsNow(when, n.value) !== undefined) return this.#goesOn(t, w, n, event);
    if ('sensor' in when && !isYes(when.what)) {
      const was = state.armed === undefined ? n.before : undefined;
      const from =
        state.armed !== undefined
          ? { armed: state.armed }
          : was === undefined
            ? undefined
            : { armed: crossed(when, was, undefined).armed };
      const { armed, fires } = crossed(when, n.value, from);
      if (armed !== state.armed) {
        const nextAt = state.asks === true ? this.#p.clock.now() + ASK_MS : row.nextAt;
        patchWatched(t, row, { state: asJson({ ...state, armed }), nextAt, failures: row.failures });
      }
      if (fires) this.#fire(t, w, event);
      return;
    }
    if (isStartedBy(when, n)) this.#fire(t, w, event);
  }
  /**
   * What goes on by itself, a danger or "for ten minutes", is so now, whenever it began. So the first word after any silence
   * starts the rule, or its wait, from now, also when it was so before: unless that has had its start already.
   */
  #goesOn(t: Tx, w: Waiting, n: News, event: Event): void {
    const { when, s, state } = w;
    const is = standsNow(when, n.value);
    if (is === false) {
      if ('state' in when) endWait(this.#p.host().p, t, s, 'changed');
      if (state.begun !== undefined) this.#note(t, w, undefined);
      return;
    }
    if (is !== true) return;
    const isNew =
      isStartedBy(when, n) ||
      (isDanger(when) && n.before !== undefined && standsNow(when, n.before) !== true);
    const resumed = n.since !== undefined || ('state' in when && n.resumed === true);
    if (!isNew && !resumed) return;
    // A silence breaks the evidence for a continuous wait, even if the old deadline is still ahead.
    if ('state' in when && resumed) endWait(this.#p.host().p, t, s, 'changed');
    if (this.#hasBegun(t, w)) return;
    const at = resumed ? this.#p.clock.now() : event.at;
    const key = resumed ? `t${at}:back` : event.key;
    this.#starts(t, w, { at, key, cause: event.cause });
  }
  #starts(t: Tx, w: Waiting, event: Event): void {
    const lasts = 'state' in w.when ? w.when.for : undefined;
    const key = this.#fire(t, w, { ...event, ...(lasts === undefined ? {} : { after: lasts }) });
    if (key !== null) this.#note(t, w, key);
  }
  #note(t: Tx, { row, state }: Waiting, begun: string | undefined): void {
    const next = { ...state };
    if (begun === undefined) delete next.begun;
    else next.begun = begun;
    patchState(t, row, asJson(next));
  }
  /** One that was left out, for the server was down or the thing silent when its time came, was none. */
  #hasBegun(r: Reader, { s, a, state }: Waiting): boolean {
    if (state.begun === undefined) return false;
    const own = [s.bot, s.slug, state.begun];
    const [o] = occurrencesWhere(r, 'bot = ? AND automation = ? AND trigger_key = ?', own);
    if (o === undefined || ['skipped', 'gated_out'].includes(o.state)) return false;
    // Too late, and nothing done: it will be left out as soon as somebody looks at it.
    const isLate = !OVER.includes(o.state) && this.#p.clock.now() - o.dueAt > windowOf(a);
    return (
      !isLate || r.prepare('SELECT 1 AS n FROM house_log WHERE cause = ?').get([`rule:${o.id}`]) !== undefined
    );
  }

  /** The first word of a thing after a silence says that it is as it was. */
  asBefore(t: Tx, n: SameReading): void {
    this.heard(t, { ...n, before: n.value, cause: 'switch', row: null });
  }
  /** The house holds this rule no more. What began meanwhile and goes on starts it, and all else is over. */
  freed(t: Tx, id: Stored): void {
    this.#safely(t, () => {
      for (const w of this.#watched(t, watchedOfOne(t, id))) {
        const seen = watchedIn(w.when);
        const part = seen === null ? null : readPart(t, seen.part);
        if (seen === null || part === null || !isOfNow(part.reach)) continue;
        if (this.#p.house.acts.isAwaited(part.id)) continue;
        if ('state' in w.when && this.#p.house.acts.awaitsReading(part.id, seen.ability)) continue;
        if (standsNow(w.when, stateOf(part.state, seen.ability)?.value) !== true || this.#hasBegun(t, w))
          continue;
        const at = this.#p.clock.now();
        this.#starts(t, w, { key: `t${at}:free`, at, cause: null });
      }
    });
  }
  /** A phone of the owner said that it is home or away. `before`: what each phone had said until then. */
  presence(t: Tx, row: PresenceRow, before: Phones): void {
    const means = meansOf(before, row.device, row.state);
    // Of another phone nobody has heard for so long that it may be at home: nobody is the last then.
    const isDoubt =
      means.includes('i_leave') && isSomebodyHome(new Map([...before, [row.device, row.state]])) === null;
    this.#safely(t, () => {
      for (const w of this.#waiting(t, PRESENCE)) {
        const { when } = w;
        if (!('presence' in when)) continue;
        const isUnsure = isDoubt && when.presence === 'last_leaves';
        if (!isUnsure && !means.includes(when.presence)) continue;
        // A phone that was without a network says it when it is over. Nobody comes home by that.
        const isOld = this.#p.clock.now() - row.at > windowOf(w.a);
        const over = isUnsure ? { over: 'unseen' as const } : isOld ? { over: 'missed' as const } : {};
        this.#fire(t, w, { key: `${when.presence}:${row.id}`, at: row.at, cause: null, ...over });
      }
    });
  }

  sceneRan(t: Tx, group: string, cause: Cause): void {
    this.#safely(t, () => {
      const at = this.#p.clock.now();
      const key = `t${at}:${this.#scenes++}`;
      for (const w of this.#waiting(t, `scene|${group}`)) this.#fire(t, w, { key, at, cause });
    });
  }

  /** The rules that hear of this. One that is held or paused hears it too, so that it knows how things stand after that. */
  #waiting = (t: Tx, on: string): Waiting[] => this.#watched(t, watchedBy(t, 'house'), on);
  #watched(t: Tx, rows: readonly Watched[], on?: string): Waiting[] {
    const { p } = this.#p.host();
    return rows.flatMap((row): Waiting[] => {
      const state = row.state === null ? null : (JSON.parse(row.state) as State);
      if (row.source !== 'house' || state === null || (on !== undefined && state.on !== on)) return [];
      const s = findAutomation(t, row);
      const a = s?.enabled === true ? inForce(p, t, s) : null;
      const when = a === null ? null : whenOf(a.trigger);
      return s === null || a === null || when === null ? [] : [{ row, s, a, when, state }];
    });
  }

  /** Gives the key of the start. Null: there is none. */
  #fire(t: Tx, { s, state }: Waiting, { key, at, cause, after = 0, over }: Event): string | null {
    if (isPaused(t) || s.holds.length > 0) return null;
    const now = this.#p.clock.now();
    const by = cause?.startsWith('rule:') === true ? cause.slice('rule:'.length) : null;
    const chain = by === null ? [] : chainOf(t, by);
    // What a rule does never starts itself.
    if (chain[0] === nameOf(s)) return null;
    // It stands in the log of the rule as left out, with this reason, and counts as no start.
    if (over === 'unseen') this.#p.log().info('house.rules.unseen', { rule: nameOf(s) });
    else if (chain.length > DEEPEST || firedSince(t, s, now - MINUTE) >= MOST) {
      this.#stop(t, s);
      return null;
    }
    const its = `h:${state.on ?? ''}:${key}${by === null ? '' : `:by:${by}`}`;
    this.#p.fire()(t, s, {
      ...{ key: its, labels: NONE },
      // The clock of a device may be a little ahead, and nothing waits for that.
      dueAt: Math.min(at, now) + after * 1000,
      ...(over === undefined ? {} : { over }),
    });
    return over === undefined ? its : null;
  }
  /** One card says it, and only the owner starts it again. */
  #stop(t: Tx, s: Stored): void {
    const { holds, p } = this.#p.host();
    holds.add(t, s, LOOP);
    skipWaiting(p, t, s, LOOP);
  }

  /** Whatever goes wrong with a rule, what the house has heard is written. */
  #safely(t: Tx, fn: () => void): void {
    try {
      t.savepoint(fn);
    } catch (e) {
      this.#p.log().error('house.rules.start', e);
    }
  }
}

/** Only an unstarted house firing can be a wait. A later step belongs to a start that already happened. */
export function endWait(p: TriggerHost['p'], t: Tx, s: Stored, reason: 'changed' | 'held'): void {
  const waits = `bot = ? AND automation = ? AND state = 'due' AND started_at IS NULL AND trigger_key GLOB 'h:*'`;
  for (const o of occurrencesWhere(t, waits, [s.bot, s.slug])) {
    // A restart puts interrupted work back among the due rows. An act already in the log is no wait.
    if (t.prepare('SELECT 1 FROM house_log WHERE cause = ?').get([`rule:${o.id}`]) !== undefined) continue;
    move(p, t, o.id, 'skipped', { reason });
  }
}

/** The rules behind an act of a rule, the nearest first. */
export function chainOf(r: Reader, occurrence: string): string[] {
  const chain: string[] = [];
  const find = r.prepare('SELECT bot, automation AS slug, trigger_key AS key FROM occurrences WHERE id = ?');
  for (let id: string | null = occurrence; id !== null && chain.length <= DEEPEST;) {
    const row = find.get([id]);
    if (row === undefined) break;
    const key = String(row['key']);
    const first = firstOf(key);
    // The later step belongs to the start that it follows.
    if (first === null) chain.push(nameOf({ bot: String(row['bot']), slug: String(row['slug']) }));
    id = first ?? /:by:(occ_[0-9A-Z]+)$/.exec(key)?.[1] ?? null;
  }
  return chain;
}
const firedSince = (r: Reader, s: Stored, from: number): number =>
  Number(
    r
      .prepare(
        `SELECT count(*) AS n FROM occurrences WHERE bot = ? AND automation = ? AND created_at > ?
           AND trigger_key GLOB 'h:*' AND state <> 'skipped'`,
      )
      .get([s.bot, s.slug, from])?.['n'] ?? 0,
  );
