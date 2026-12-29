import type { JsonObject, Labels } from '@xinu/proto';
import { pause } from '../../clock.ts';
import { type Reader, isPaused } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import type { UpRecord } from '../../host/up.ts';
import type { Clock } from '../../ports.ts';
import { type Automation, type AutomationId, isTimed } from '../../scheduler/automation.ts';
import { inForce } from '../../scheduler/holds.ts';
import type { FireLater, TriggerHost } from '../../scheduler/module.ts';
import { firstOf } from '../../scheduler/occurrences.ts';
import { type JobInput, type JobOutput, type JobParts, isByHand } from '../../scheduler/registries.ts';
import { findAutomation } from '../../scheduler/rows.ts';
import type { EngineContent, Store, Tx } from '../../store/index.ts';
import { unionLabels } from '../../store/tx.ts';
import { NONE } from '../../tools/labels.ts';
import type { Cause, Target } from '../acts.ts';
import { type Happened, houseCard, labelsOf, outcomeLine } from '../cards.ts';
import { isSafer } from '../classes.ts';
import type { House } from '../house.ts';
import { LIGHT } from '../model.ts';
import { askedIn } from '../results.ts';
import { readPart } from '../rows.ts';
import { didNot } from '../words.ts';
import { checkRule } from './check.ts';
import { textOf } from './pills.ts';
import { houseOf, momentOf, zoneOfHouse } from './place.ts';
import { proposedOf } from './proposed.ts';
import { allTargets } from './reach.ts';
import { sentence } from './sentence.ts';
import { nextSun } from './sun.ts';
import { NO_ANSWER } from './still.ts';
import { ruleIn } from './triggers.ts';
import { type HouseRule, WINDOW, isSame } from './types.ts';
import { holds } from './when.ts';
import { insideQuotes } from '../../policy/outside-name.ts';

/** An act that nobody answers is tried again, so often and this far apart (R-482, point 4). */
const TRIES = 3;
const TRY_MS = 10_000;
/** Of what tells the owner that a way into the house may be open. */
export const NOT_SAFE = 'house_not_safe';
/** What L19 knows and that R-480 names as a start of a rule. Nothing that a stranger can send is among it. */
const STARTS = ['calendar', 'tracker', 'bot'];

const keyOf = ({ part, ability }: Pick<Target, 'part' | 'ability'>): string => `${part}|${ability}`;
export const quoted = (name: string): string => `“${insideQuotes(name)}”`;
export const timeAt = (at: number, zone: string): string =>
  Temporal.Instant.fromEpochMilliseconds(at)
    .toZonedDateTimeISO(zone)
    .toPlainTime()
    .toString({ smallestUnit: 'minute' });

export interface RunParts {
  house: House;
  clock: Clock;
  store: () => Store;
  host: () => TriggerHost;
  fireLater: () => FireLater;
  up: () => Pick<UpRecord, 'known'> | null;
}

/** Does what a rule says, with no model. */
export class Runs {
  readonly #p: RunParts;

  constructor(p: RunParts) {
    this.#p = p;
  }

  readonly parts: JobParts = {
    // The owner chose its moment, so nothing else makes it wait.
    onTime: true,
    effectOf: () => 'tap',
    check: (params, at) => {
      // Whether a rule fits is a question of what starts it, too, so there is no answer without its automation.
      if (at?.a === undefined) throw new Error('a rule for the home is checked with its automation');
      this.#check(params, at.r, at.a);
    },
    describe: (params, r) =>
      r === undefined
        ? [{ text: 'It sets things at home.' }]
        : [
            { text: 'At home: ' },
            { name: textOf(sentence(params as unknown as HouseRule, houseOf(this.#p.house, r))) },
          ],
    cutOff: (r, o) => {
      const left = this.#unsaid(r, o.id).filter(isWatched);
      return left.length === 0 ? null : report(this.#toldOf(r, { bot: o.bot, automation: o.slug }, left));
    },
    ruleOf: (r, a, at) => proposedOf(r, a, at, { ...this.#p, p: this.#p.host().p }),
  };

  #check(params: JsonObject, r: Reader, a: Automation): void {
    const [fault] = checkRule(params, houseOf(this.#p.house, r));
    if (fault !== undefined)
      throw new XinuError('invalid_argument', fault.what, { field: `job.params.${fault.field}` });
    const isHouse = a.trigger.kind === 'house';
    const isOne = isHouse || isTimed(a.trigger) || STARTS.includes(a.trigger.kind);
    if (!isOne || (ruleIn(a)?.when === null) === isHouse)
      throw new XinuError(
        'invalid_argument',
        'a rule for the home starts by its own when, or with when null by a time, a calendar, a tracker or a bot',
        { field: 'trigger' },
      );
  }

  readonly run = async (i: JobInput, params: JsonObject, signal: AbortSignal): Promise<JobOutput> => {
    const { store, house, clock } = this.#p;
    const rule = params as unknown as HouseRule;
    const cause: Cause = `rule:${i.occurrenceId}`;
    const first = firstOf(i.key);
    const acts = first === null ? rule.do : (rule.then?.do ?? []);
    const asked = first === null && isByHand(i.key);
    // One that a restart cut off goes on. What it did already was right to do.
    const hasBegun = store().readTx((r) => idsOf(r, [cause]) !== null);
    if (!hasBegun && !asked) {
      if (i.now - i.dueAt > (rule.window ?? WINDOW) * 1000) return this.#missed(i);
      const isFit = store().readTx((r) => {
        const now = momentOf(houseOf(house, r), r, i.now);
        return first !== null || (rule.onlyIf ?? []).every((c) => holds(c, now));
      });
      if (!isFit) return { result: 'nothing' };
    }

    const start = clock.now();
    const failed: Happened[] = [];
    // Done, and with something that the owner hears: a room beside it was silent or was turned down.
    const noted: Happened[] = [];
    let skips: string[] = [];
    let silent: Happened[] = [];
    let again: ReadonlySet<string> | null = null;
    for (let n = 1; ; n++) {
      signal.throwIfAborted();
      const only: ReadonlySet<string> | null = again;
      const started = store().tx((t) => {
        if (!this.#stands(t, i, params)) return null;
        const all = allTargets(acts, rule.except ?? [], houseOf(house, t));
        const mine = all.filter((x) => only === null || only.has(keyOf(x)));
        skips = all.filter(isNext).map((x) => x.part);
        const targets = this.#open(t, mine, { cause, first, skips });
        const s = house.start(t, targets, cause);
        if (n === 1 && !hasBegun) this.#beside(t, i, rule, { cause, isFirst: first === null });
        return s;
      });
      if (started === null) {
        // What was asked already and has not answered is told all the same: a door may be open.
        failed.push(...silent);
        break;
      }
      await house.ended(started);
      const { ended, isSkipped } = store().readTx((r) => ({
        ended: started.steps.flatMap(({ target, outcome, row }): Happened[] => {
          const part = readPart(r, target.part);
          const end = outcome ?? (row === null ? null : house.acts.outcomeOf(row, r));
          return part === null || end === null
            ? []
            : [{ part, ability: target.ability, value: target.value, outcome: end }];
        }),
        isSkipped: hasSkipped(r, cause, skips),
      }));
      const isSilent = ({ outcome }: Happened): boolean =>
        outcome?.result === 'no_answer' || outcome?.result === 'away';
      const isFailed = ({ outcome }: Happened): boolean =>
        outcome?.result === 'refused' || outcome?.result === 'failed';
      const isLeft = (h: Happened): boolean => isNext(h) && isSkipped;
      silent = ended.filter((h) => isSilent(h) && !isLeft(h));
      failed.push(...ended.filter((h) => isFailed(h) || (isSilent(h) && isLeft(h))));
      noted.push(...ended.filter((h) => h.outcome?.result === 'confirmed' && h.outcome.words !== undefined));
      const left = start + n * TRY_MS - clock.now();
      const isOver = n === TRIES || clock.now() - start >= TRIES * TRY_MS;
      if (silent.length === 0 || isOver) {
        failed.push(...silent);
        break;
      }
      again = new Set(silent.map((h) => keyOf({ part: h.part.id, ability: h.ability })));
      if (left > 0) await pause(clock, left, signal);
    }
    if (failed.length + noted.length === 0) return { result: 'nothing' };
    return {
      ...report(store().readTx((r) => this.#toldOf(r, i, failed, noted))),
      ...(failed.some(isWatched) ? { toldIfStopped: true as const } : {}),
    };
  };

  /** What this start has asked of things, as far as nobody knows that it is so. */
  #unsaid(r: Reader, occurrence: string): Happened[] {
    const { acts } = this.#p.house;
    return r
      .prepare(
        `SELECT * FROM house_log WHERE id IN (SELECT max(id) FROM house_log WHERE cause = ? GROUP BY part_id, ability)
           AND result IN ('sent', 'no_answer', 'refused', 'failed') ORDER BY id`,
      )
      .all([`rule:${occurrence}`])
      .flatMap((row): Happened[] => {
        const part = readPart(r, String(row['part_id']));
        if (part === null) return [];
        const { ability, asked: value } = askedIn(row);
        const { name, kind, limits } = part;
        const words = didNot({ name, kind, ability, value, isSafer: isSafer(kind, ability, value, limits) });
        const outcome = acts.outcomeOf(Number(row['id']), r) ?? {
          ...{ part: part.id, result: 'no_answer' as const, at: Number(row['at']) },
          ...(words === null ? {} : { words }),
        };
        return [{ part, ability, value, outcome }];
      });
  }

  /** Whether this rule may still do something: it is on, nobody holds it, and it says what it said when this began. */
  #stands(r: Reader, i: JobInput, params: JsonObject): boolean {
    const s = findAutomation(r, idIn(i));
    if (s?.enabled !== true || isPaused(r)) return false;
    // That nobody answers is what the further tries are for.
    if (s.holds.some((h) => h.cause !== NO_ANSWER)) return false;
    const now = inForce(this.#p.host().p, r, s)?.job;
    return now?.runner === 'house' && isSame(now.params, params);
  }

  /**
   * What is still to be done: not what this start has done already, and nothing that somebody has set since, for his hand
   * counts more than a step that comes later (R-482, point 5). `skips`: all that it asks for the next title.
   */
  #open(
    t: Tx,
    targets: readonly Target[],
    { cause, first, skips }: { cause: Cause; first: string | null; skips: readonly string[] },
  ): Target[] {
    const own = [cause, ...(first === null ? [] : [`rule:${first}`])];
    this.#p.house.acts.noteTurns(
      t,
      targets.map((x) => x.part),
    );
    const done = t.prepare(
      `SELECT 1 AS n FROM house_log
       WHERE cause = ? AND part_id = ? AND ability = ? AND result = 'confirmed'`,
    );
    const isSkipped = hasSkipped(t, cause, skips);
    const since = t.prepare(
      `SELECT 1 AS n FROM house_log WHERE part_id = ?1 AND id > ?2 AND result IN ('told', 'confirmed', 'sent')
         AND ability IN (SELECT value FROM json_each(?3)) AND cause NOT IN (SELECT value FROM json_each(?4)) LIMIT 1`,
    );
    return targets.filter(({ part, ability, value }) => {
      if (isNext({ value }) ? isSkipped : done.get([cause, part, ability]) !== undefined) return false;
      const from = idsOf(t, own, part);
      if (from === null) return true;
      const alike = LIGHT.includes(ability) ? LIGHT : [ability];
      return since.get([part, from, JSON.stringify(alike), JSON.stringify(own)]) === undefined;
    });
  }

  /** With the first of its acts, in one transaction: the scenes that it sets, and its later step. */
  #beside(t: Tx, i: JobInput, rule: HouseRule, { cause, isFirst }: { cause: Cause; isFirst: boolean }): void {
    const { then } = rule;
    for (const { scene } of isFirst ? rule.do : (then?.do ?? []))
      if (scene !== undefined) this.#p.house.sceneRan(t, scene, cause);
    if (!isFirst || then === undefined) return;
    const now = this.#p.clock.now();
    const { place } = houseOf(this.#p.house, t);
    const sun = then.at === 'sunrise' ? 'rise' : 'set';
    const at =
      then.after !== undefined
        ? now + then.after * 1000
        : (place && nextSun({ sun, offset: 0 }, place, now))?.at;
    if (at !== undefined) this.#p.fireLater()(t, idIn(i), { of: i.occurrenceId, dueAt: at, labels: NONE });
  }

  /** "Missed: the server was down from 02:10 to 02:31." */
  #missed(i: JobInput): JobOutput {
    const away = this.#p.up()?.known?.away ?? null;
    return this.#p.store().readTx((r) => {
      const zone = zoneOfHouse(r);
      const wasDown = away !== null && away.from <= i.dueAt && i.dueAt <= away.until;
      const why = wasDown
        ? `Missed: the server was down from ${timeAt(away.from, zone)} to ${timeAt(away.until, zone)}.`
        : 'Missed: I could not run it in time.';
      const line = `${this.#nameIn(r, i)} was due at ${timeAt(i.dueAt, zone)}. ${why}`;
      return { ...report([this.#card(r, i, line)]), over: 'missed' };
    });
  }

  /** What closes a way into the house or shuts a thing off rings, and all else that did not do it is one quiet line. */
  #toldOf(r: Reader, i: Named, failed: readonly Happened[], noted: readonly Happened[] = []): Told[] {
    const rows = failed.map((h) => ({ h, part: readPart(r, h.part.id) }));
    const watched = failed.filter(isWatched);
    const others = [...noted, ...failed.filter((h) => !isWatched(h))];
    const name = this.#nameIn(r, i);
    return [
      ...(watched.length === 0
        ? []
        : [
            {
              content: {
                kind: 'notice' as const,
                body: {
                  code: NOT_SAFE,
                  text: `${[...new Set(watched.flatMap((h) => h.outcome?.words ?? []))].join(' ')} ${name} asked for it.`,
                  actions: ['open' as const, 'ack' as const],
                },
              },
              labels: labelsOf(
                rows.flatMap(({ h, part }) => (part === null || !watched.includes(h) ? [] : [part])),
              ),
            },
          ]),
      ...(others.length === 0
        ? []
        : [
            this.#card(
              r,
              i,
              `${name} ran. ${outcomeLine(others)}`,
              others.map((h) => h.part.id),
            ),
          ]),
    ];
  }
  #card(r: Reader, i: Named, line: string, parts: string[] = []): Told {
    const space = findAutomation(r, idIn(i))?.space ?? 'personal';
    const { labels, ...card } = houseCard(r, { line, parts: [...new Set(parts)], space });
    return { content: { kind: 'house', ...card }, labels };
  }
  readonly #nameIn = (r: Reader, i: Named): string =>
    quoted(this.#p.host().holds.nameOf(r, idIn(i)) ?? i.automation);
}

/**
 * It is asked for once: a title that was skipped without a word would be two. So once a request for it has gone out its
 * silence is told like a refusal, and after a restart what was asked counts as done.
 */
const isNext = ({ value }: Pick<Happened, 'value'>): boolean => value === 'next';
/** One of these rooms was asked for it by this start. For all of them then: they may play the same. */
const hasSkipped = (r: Reader, cause: Cause, rooms: readonly string[]): boolean =>
  r
    .prepare(
      `SELECT 1 AS n FROM house_log WHERE cause = ? AND ability = 'media' AND t_out IS NOT NULL
         AND part_id IN (SELECT value FROM json_each(?)) LIMIT 1`,
    )
    .get([cause, JSON.stringify(rooms)]) !== undefined;

/** What closes a way into the house or shuts a thing off. */
const isWatched = ({ part, ability, value }: Happened): boolean =>
  isSafer(part.kind, ability, value, part.limits);
/** A card, and of what it tells. */
interface Told {
  content: EngineContent;
  labels: Labels;
}
/** The labels go with the start of the rule, so that all that its automation has from elsewhere counts for the card too. */
const report = (told: readonly Told[]): JobOutput => ({
  result: 'report',
  cards: told.map((x) => x.content),
  labels: told.map((x) => x.labels).reduce(unionLabels, NONE),
});

type Named = Pick<JobInput, 'bot' | 'automation'>;
const idIn = (i: Named): AutomationId => ({ bot: i.bot, slug: i.automation });
/** The first row of the log with one of these causes. Null: there is none. */
function idsOf(r: Reader, causes: readonly string[], part?: string): number | null {
  const id = r
    .prepare(
      `SELECT min(id) AS id FROM house_log
       WHERE cause IN (SELECT value FROM json_each(?1)) AND (?2 IS NULL OR part_id = ?2)`,
    )
    .get([JSON.stringify(causes), part ?? null])?.['id'];
  return typeof id === 'number' ? id : null;
}
