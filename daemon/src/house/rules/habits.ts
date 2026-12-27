import type { HousePart, JsonObject } from '@xinu/proto';
import { noticeThread } from '../../engine/health.ts';
import type { Reader } from '../../engine/rows.ts';
import { dayOf, dayStart, ownerZone } from '../../engine/zone.ts';
import type { Logger } from '../../log.ts';
import type { Clock } from '../../ports.ts';
import { nameOf } from '../../scheduler/automation.ts';
import { automationsWhere } from '../../scheduler/rows.ts';
import type { Automations } from '../../scheduler/versions.ts';
import type { Tx } from '../../store/index.ts';
import { NONE } from '../../tools/labels.ts';
import type { Cause } from '../acts.ts';
import { classOf } from '../classes.ts';
import type { House } from '../house.ts';
import type { Ability, Value } from '../model.ts';
import { askHabit, saying } from '../words.ts';
import type { RuleMaker } from './maker.ts';
import { houseOf } from './place.ts';
import { allTargets, can, partIn } from './reach.ts';
import { ruleIn } from './triggers.ts';
import type { RuleHouse } from './types.ts';
import type { News } from './when.ts';

// `house_repeat` (R-484): the same act of the owner's own hand, on the same thing at the same time of day, on three days of
// the same kind in a row, is offered as a routine once. Code counts it out of the log, and no model looks.

const DAY = 86_400_000;
const DAYS_IN_A_ROW = 3;
/** Within so many minutes it is the same time of day. */
const SAME_TIME = 15;
/** The time of the routine is a round one. */
const ROUND = 5;
const LAST = 23 * 60 + 55;
const ONE_IN_MS = 7 * DAY;
/** One that had no answer is offered once more after this. "Do not offer again" has no end. */
const AGAIN_MS = 30 * DAY;

type Act = 'on' | 'off' | 'open' | 'closed' | 'warmth';
/** One thing that he does by hand, as a rule would ask for it. */
interface Deed {
  part: string;
  ability: Ability;
  value: Value;
  act: Act;
}

/**
 * What a rule would ask for, to bring about what is told here. Null: it is no such thing. A brightness, a colour or a
 * volume is turned back and forth, and a blind that stands half open is on its way as often as not.
 */
export function wishIn(ability: Ability, told: Value | undefined): Value | null {
  if (ability === 'power') return told === 'on' || told === 'off' ? told : null;
  if (ability === 'target') return typeof told === 'number' ? told : null;
  if (ability !== 'cover') return null;
  const { position, moving }: JsonObject =
    typeof told === 'object' && told !== null ? (told as JsonObject) : { position: told ?? null };
  return moving !== true && (position === 0 || position === 100) ? position : null;
}
const actOf = (ability: Ability, wish: Value): Act =>
  ability === 'target' ? 'warmth' : ability === 'cover' ? (wish === 0 ? 'closed' : 'open') : (wish as Act);
/** That it was something else before is known, so somebody has moved it. */
const isTurn = (ability: Ability, before: Value | undefined, wish: Value): boolean =>
  before !== undefined && before !== null && wishIn(ability, before) !== wish;

const isByHand = (cause: Cause): boolean => cause === 'switch' || cause === 'you' || cause.startsWith('you:');
const BY_HAND = "(cause = 'switch' OR cause = 'you' OR cause GLOB 'you:*')";

const local = (at: number, zone: string): Temporal.ZonedDateTime =>
  Temporal.Instant.fromEpochMilliseconds(at).toZonedDateTimeISO(zone);
const minuteOf = (at: number, zone: string): number => {
  const { hour, minute } = local(at, zone);
  return hour * 60 + minute;
};
const isWeekend = (at: number, zone: string): boolean => local(at, zone).dayOfWeek > 5;
const clockWords = (minute: number): string =>
  [Math.floor(minute / 60), minute % 60].map((n) => String(n).padStart(2, '0')).join(':');

/** When he does it, by the clock: the middle of the three times. Null: not on three such days in a row. */
function habitAt(r: Reader, n: News, wish: Value, zone: string): number | null {
  const today = dayOf(n.at, zone);
  const weekend = isWeekend(n.at, zone);
  const before: { from: number; to: number }[] = [];
  for (let back = 1; before.length < DAYS_IN_A_ROW - 1; back++) {
    const from = dayStart(n.at, zone, -back);
    if (isWeekend(from, zone) === weekend) before.push(dayOf(from, zone));
  }
  const rows = r
    .prepare(
      `SELECT at, value_from, value_to FROM house_log WHERE part_id = ? AND ability = ? AND at >= ? AND at < ?
         AND result IN ('told', 'confirmed') AND ${BY_HAND}`,
    )
    .all([n.part, n.ability, before.at(-1)?.from ?? today.from, today.from])
    .map((x) => ({
      at: Number(x['at']),
      from: JSON.parse(String(x['value_from'] ?? 'null')) as Value,
      to: JSON.parse(String(x['value_to'])) as Value,
    }))
    .filter((x) => wishIn(n.ability, x.to) === wish && isTurn(n.ability, x.from, wish));
  const now = minuteOf(n.at, zone);
  const days = [
    [now],
    ...before.map((d) => rows.filter((x) => x.at >= d.from && x.at < d.to).map((x) => minuteOf(x.at, zone))),
  ];
  const isIn = (start: number) => (m: number) => m >= start && m - start <= SAME_TIME;
  const start = days.flat().find((s) => days.every((day) => day.some(isIn(s))));
  if (start === undefined) return null;
  const middle = days.map((day) => day.find(isIn(start)) ?? now).sort((a, b) => a - b)[1] ?? now;
  return Math.min(Math.round(middle / ROUND) * ROUND, LAST);
}

export interface HabitParts {
  house: House;
  clock: Clock;
  log: () => Logger;
  maker: RuleMaker;
  automations: () => Automations;
}

export class Habits {
  readonly #p: HabitParts;

  constructor(p: HabitParts) {
    this.#p = p;
  }

  /** In the transaction that writes what a thing is now. Whatever goes wrong here, that is written. */
  heard(t: Tx, n: News): void {
    // Nobody saw when it turned if it was silent until now.
    if (n.press !== undefined || n.since !== undefined || !isByHand(n.cause)) return;
    const wish = wishIn(n.ability, n.value);
    if (wish === null || !isTurn(n.ability, n.before, wish)) return;
    try {
      const minute = habitAt(t, n, wish, ownerZone(t));
      if (minute === null) return;
      const deed = { part: n.part, ability: n.ability, value: wish, act: actOf(n.ability, wish) };
      t.savepoint(() => this.#offer(t, deed, minute, isWeekend(n.at, ownerZone(t))));
    } catch (e) {
      this.#p.log().error('house.habit', e);
    }
  }

  /** "Do not offer again": this act of this thing, at any hour and for good. */
  readonly refused = (t: Tx, about: string): void => {
    const [part = '', act = ''] = about.split(':');
    t.prepare('UPDATE house_habits SET refused_at = ? WHERE part_id = ? AND act = ?').run([
      ...[this.#p.clock.now(), part, act],
    ]);
  };

  #offer(t: Tx, deed: Deed, minute: number, weekend: boolean): void {
    const { house, clock, maker } = this.#p;
    const now = clock.now();
    const h = houseOf(house, t);
    const part = partIn(h, deed.part);
    if (part === undefined || !isOffered(part, deed) || !this.#isTime(t, deed, now)) return;
    const automations = this.#p.automations();
    const open = automations.offers(t).filter((o) => o.offer.about !== undefined);
    if (this.#isSetAlready(t, deed, h, new Set(open.map((o) => nameOf(o.id))))) return;
    const threadId = noticeThread(t, ['personal']);
    const bot = t.prepare('SELECT bot FROM threads WHERE id = ?').get([threadId])?.['bot'];
    if (threadId === null || typeof bot !== 'string') return;

    const time = clockWords(minute);
    const line = askHabit(part.name, deed.ability, deed.value, time);
    // Bots read the name of an automation, so a name that only the device has said is not in it.
    const known = part.nameBy === 'owner' ? part.name : `${part.kind[0]?.toUpperCase()}${part.kind.slice(1)}`;
    const name = `${known} ${saying(deed.ability, deed.value)} at ${time}`;
    const made = maker.make(
      t,
      {
        ...{ name, isNew: true },
        rule: { when: null, do: [{ part: part.id, ability: deed.ability, value: deed.value }] },
        trigger: {
          kind: 'cron',
          expr: `${minute % 60} ${Math.floor(minute / 60)} * * ${weekend ? '0,6' : '1-5'}`,
          tz: 'owner',
        },
      },
      {
        ...{ bot, space: 'personal', threadId, labels: NONE, provenance: 'bot' },
        offer: { title: name, why: line, line, about: `${part.id}:${deed.act}` },
      },
    );
    if ('faults' in made) return;
    // One question of these waits at a time, the newest.
    for (const o of open) automations.withdraw(t, o.proposalId);
    t.prepare(
      `INSERT INTO house_habits (part_id, act, offered_at, created_at) VALUES (?1, ?2, ?3, ?3)
       ON CONFLICT (part_id, act) DO UPDATE SET offered_at = excluded.offered_at`,
    ).run([part.id, deed.act, now]);
  }

  /** At most one a week, and the same one not before a month is over. */
  #isTime(r: Reader, { part, act }: Deed, now: number): boolean {
    const last = r.prepare('SELECT max(offered_at) AS at FROM house_habits').get([])?.['at'];
    if (typeof last === 'number' && now - last < ONE_IN_MS) return false;
    const own = r
      .prepare('SELECT offered_at, refused_at FROM house_habits WHERE part_id = ? AND act = ?')
      .get([part, act]);
    return own === undefined || (own['refused_at'] === null && now - Number(own['offered_at']) >= AGAIN_MS);
  }
  /** A rule does it already, or did until he switched it off, or waits for his answer. */
  #isSetAlready(r: Reader, deed: Deed, h: RuleHouse, offered: ReadonlySet<string>): boolean {
    return automationsWhere(r, 'true').some((s) => {
      if (offered.has(nameOf(s))) return false;
      const rule = ruleIn(this.#p.automations().latest(r, s, () => true)?.a ?? null);
      if (rule === null) return false;
      const { except = [] } = rule;
      return [...allTargets(rule.do, except, h), ...allTargets(rule.then?.do ?? [], except, h)].some(
        (x) =>
          x.part === deed.part && x.ability === deed.ability && wishIn(x.ability, x.value) === deed.value,
      );
    });
  }
}

/** Never what guards, locks or heats, nor what closes a way: only what is open to everybody (R-476). */
const isOffered = (p: HousePart, { ability, value }: Deed): boolean =>
  !p.leaveAlone &&
  p.untried !== true &&
  can(p, ability, value) &&
  classOf(p.kind, ability, value, p.limits) === 'open';
