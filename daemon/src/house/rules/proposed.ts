import type { ProposedRule } from '@xinu/proto';
import { type Audience, audienceOfThreads, mayHear } from '../../engine/automation-visibility.ts';
import type { Reader } from '../../engine/rows.ts';
import { ownerZone } from '../../engine/zone.ts';
import type { Clock } from '../../ports.ts';
import { type Automation, isTimed, nameOf } from '../../scheduler/automation.ts';
import { inForce } from '../../scheduler/holds.ts';
import { nextFiring } from '../../scheduler/missed.ts';
import type { Parts } from '../../scheduler/parts.ts';
import { takesTap } from '../../scheduler/right.ts';
import { audienceOf, automationsWhere } from '../../scheduler/rows.ts';
import { whenWords } from '../../scheduler/words.ts';
import type { House } from '../house.ts';
import { readPart } from '../rows.ts';
import { type OtherRule, overlaps, touchWords } from './overlap.ts';
import { houseOf } from './place.ts';
import { isToldAtAll, readPhones } from './presence.ts';
import { pastOf, replay, replayWords } from './replay.ts';
import { sentence } from './sentence.ts';
import { ASK_MS, ruleIn } from './triggers.ts';
import { type HouseRule, REPLAY_DAYS } from './types.ts';
import { goesByPresence, watchedBy } from './when.ts';

const DAY = 86_400_000;
const MOST_OVERLAPS = 100;
/** A time that comes every minute has more of them in a week than anybody reads. */
const MOST_TIMES = 11_000;

/** The other rules that are on. Of one that is not for who reads the card only that it is there. */
function othersOf(r: Reader, p: Parts, own: string, there: Audience): OtherRule[] {
  return automationsWhere(r, 'enabled = 1').flatMap((s): OtherRule[] => {
    const a = nameOf(s) === own ? null : inForce(p, r, s);
    const rule = ruleIn(a);
    if (a === null || rule === null) return [];
    const starts = rule.when === null ? { starts: whenWords(a.trigger, ownerZone(r), r) } : {};
    const isHidden = !mayHear(there, audienceOf(r, s));
    return [
      { id: nameOf(s), name: a.name, rule, ...starts, ...(isHidden ? { isHidden: true as const } : {}) },
    ];
  });
}
/** When the clock would have started it in the days that are looked at. Undefined: something else starts it. */
function timesOf(a: Automation, r: Reader, now: number): number[] | undefined {
  const { trigger } = a;
  if (!isTimed(trigger)) return undefined;
  const times: number[] = [];
  let next = nextFiring(trigger, ownerZone(r), now - REPLAY_DAYS * DAY);
  while (next !== null && next.at <= now && times.length < MOST_TIMES) {
    times.push(next.at);
    next = nextFiring(trigger, ownerZone(r), next.at);
  }
  return times;
}

/** What it asks of a thing that cannot tell by itself (rule 40 of L92). */
function asksWords({ when }: HouseRule, r: Reader): string[] {
  const seen = when === null ? null : watchedBy(when);
  const part = seen === null ? null : readPart(r, seen.part);
  return part === null || part.tells
    ? []
    : [`I ask ${part.name} every ${ASK_MS / 60_000} minutes, as it does not tell by itself.`];
}

/** What the card of a rule shows, all of it from the typed rule and the rows of the house (R-479, R-481, R-482). */
export function proposedOf(
  r: Reader,
  a: Automation,
  {
    bot,
    version,
    threadId,
    offer,
    note,
  }: { bot: string; version: number; threadId?: string; offer?: string; note?: string },
  o: { house: House; clock: Clock; p: Parts },
): ProposedRule {
  const rule = a.job?.params as unknown as HouseRule;
  const h = houseOf(o.house, r);
  const now = o.clock.now();
  const starts = rule.when === null ? whenWords(a.trigger, ownerZone(r), r) : undefined;
  const times = rule.when === null ? timesOf(a, r, now) : undefined;
  const past = pastOf(r, { now, place: h.place, ...(times === undefined ? {} : { times }) });
  const there = audienceOfThreads(r, [threadId ?? null]);
  const others = othersOf(r, o.p, nameOf({ bot, slug: a.slug }), there);
  return {
    ...{ bot, slug: a.slug, version, name: a.name, spans: sentence(rule, h, starts) },
    tested: replayWords(replay(rule, past), h.place?.tz ?? ownerZone(r)),
    changes: [touchWords(rule, h), ...asksWords(rule, r)].join(' '),
    // What the owner has to know first stands first.
    overlaps: [...(note === undefined ? [] : [note]), ...overlaps(rule, others, h).map((x) => x.words)].slice(
      0,
      MOST_OVERLAPS,
    ),
    isTapEnough: takesTap(a, bot),
    ...(offer === undefined ? {} : { offer }),
    ...(goesByPresence(rule) ? { presence: isToldAtAll(readPhones(r, now)) ? 'told' : 'untold' } : {}),
  };
}
