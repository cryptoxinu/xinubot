import type { CardRecord, JsonObject, Labels } from '@xinu/proto';
import { pause } from '../../clock.ts';
import { type Reader, isPaused } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import type { UpRecord } from '../../host/up.ts';
import type { CallContext, Clock } from '../../ports.ts';
import { type Automation, type AutomationId, isTimed } from '../../scheduler/automation.ts';
import { inForce } from '../../scheduler/holds.ts';
import type { FireLater, TriggerHost } from '../../scheduler/module.ts';
import { firstOf } from '../../scheduler/occurrences.ts';
import {
  type JobInput,
  type JobOutput,
  type JobParts,
  type Lack,
  isByHand,
} from '../../scheduler/registries.ts';
import { findAutomation } from '../../scheduler/rows.ts';
import type { EngineContent, Store, Tx } from '../../store/index.ts';
import { unionLabels } from '../../store/tx.ts';
import { labelsAround } from '../../policy/labels.ts';
import type { LabelStore } from '../../policy/types.ts';
import { NONE } from '../../tools/labels.ts';
import type { Cause, Target } from '../acts.ts';
import { besideWords, hasAskedUnnamed, noteUnnamed } from '../beside.ts';
import { type Happened, houseCard, labelsOf, outcomeLine } from '../cards.ts';
import { classOf, hasChoice, needsItsWord } from '../classes.ts';
import type { House } from '../house.ts';
import { type Ability, LIGHT, type Value } from '../model.ts';
import { type Order, orderOf } from '../orders.ts';
import { askedIn } from '../results.ts';
import { readPart } from '../rows.ts';
import type { HouseTalk } from '../talk.ts';
import { opensOnArrival } from '../local/rule-sheet.ts';
import {
  ASKED_ONCE,
  didNot,
  isNeverOpened,
  isOpenedBy,
  notAsked,
  notNamed,
  notSure,
  partName,
  waitsForSignature,
} from '../words.ts';
import { checkRule } from './check.ts';
import { textOf } from './pills.ts';
import { houseOf, momentOf, zoneOfHouse } from './place.ts';
import { proposedOf } from './proposed.ts';
import { isArrival } from './presence.ts';
import { allTargets, openedBy, openings } from './reach.ts';
import { sentence } from './sentence.ts';
import { keepSigned, signedFor } from './signed.ts';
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
/** Of what tells the owner that a rule of theirs has opened something, with the button that closes it again. */
export const OPENED = 'house_opened';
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
  /** What each talk has read. */
  labels: () => Pick<LabelStore, 'read'>;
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
    // What a rule opens is signed with it (R-478, point 4). All else that it does takes a tap.
    effectOf: (params) =>
      this.#p.store().readTx((r) => openedBy(params as unknown as HouseRule, houseOf(this.#p.house, r)))
        .length > 0
        ? 'asks'
        : 'tap',
    signed: (t, id, params, by) => {
      const isOpening = openings(params as unknown as HouseRule, houseOf(this.#p.house, t)).length > 0;
      if (isOpening) keepSigned(t, id, by, this.#p.clock.now());
    },
    lacks: (r, id, params) => {
      const kept = signedFor(r, id);
      const found = openings(params as unknown as HouseRule, houseOf(this.#p.house, r)).flatMap(
        (x): Lack[] => {
          const part = readPart(r, x.part);
          if (part === null || !hasChoice(part) || part.choice === 'always') return [];
          if (part.choice === 'never') return [{ line: isNeverOpened(part.name), signs: false }];
          if (kept !== null && opensOnArrival(kept.sheet, x)) return [];
          return [{ line: waitsForSignature(part, x), signs: true }];
        },
      );
      if (found.length === 0) return null;
      return {
        line: [...new Set(found.map((f) => f.line))].join(' '),
        signs: found.some((f) => f.signs),
      };
    },
    // The owner takes and changes what lies before them. A bot puts a rule there that opens something only on their order.
    mayPropose: (params, { by, labels, runId }, r) => {
      if (by === 'owner' || !labels.untrusted) return;
      const orders = this.#orders(r, params, runId);
      if (orders.includes('not')) throw new XinuError('house_refused', notAsked());
      if (runId !== undefined && orders.includes('unnamed') && hasAskedUnnamed(r, runId))
        throw new XinuError('house_refused', ASKED_ONCE);
    },
    proposed: (t, params, { by, labels, runId }) => {
      if (by === 'owner' || !labels.untrusted || runId === undefined) return null;
      if (!this.#orders(t, params, runId).includes('unnamed')) return null;
      noteUnnamed(t, runId, this.#p.clock.now());
      return notNamed(besideWords(t, runId, labelsAround(t, this.#p.labels(), runId).sources));
    },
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
    hasBegun: (r, o) => idsOf(r, [`rule:${o.id}`]) !== null,
    cutOff: (r, o) => {
      const its = { bot: o.bot, automation: o.slug, occurrenceId: o.id };
      const rule = ruleIn(inForce(this.#p.host().p, r, o));
      const left = [...this.#unsaid(r, o.id).filter(isWatched), ...this.#cutSkips(r, o.id, o.key, rule)];
      const told = this.#told(r, its, left);
      return told.result === 'nothing' ? null : told;
    },
    ruleOf: (r, a, at) => proposedOf(r, a, at, { ...this.#p, p: this.#p.host().p }),
  };

  /** Of each opening of a rule, whether the owner has ordered it beside a text from outside. */
  #orders(r: Reader, params: JsonObject, runId: string | undefined): Order[] {
    const { house } = this.#p;
    return openings(params as unknown as HouseRule, houseOf(house, r)).map((target) =>
      runId === undefined ? 'not' : orderOf(r, { house, runId, isMarked: true }, target),
    );
  }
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
    const asked = first === null && isByHand(i.key);
    // One that a restart cut off goes on, as what it did already was right to do. After its window nobody wants the rest.
    const hasBegun = store().readTx((r) => idsOf(r, [cause]) !== null);
    const isLate = i.now - i.dueAt > (rule.window ?? WINDOW) * 1000;
    if (hasBegun && isLate) return store().readTx((r) => this.#told(r, i, this.#unsaid(r, i.occurrenceId)));
    if (!hasBegun && !asked) {
      if (isLate) return this.#missed(i);
      const isFit = store().readTx((r) => {
        const now = momentOf(houseOf(house, r), r, i.now);
        return first !== null || (rule.onlyIf ?? []).every((c) => holds(c, now));
      });
      if (!isFit) return { result: 'nothing' };
    }

    const start = clock.now();
    const failed: Happened[] = hasBegun
      ? store().readTx((r) => this.#cutSkips(r, i.occurrenceId, i.key, rule))
      : [];
    // Done, and with something that the owner hears: a room beside it was silent or was turned down.
    const noted: Happened[] = [];
    let skips: string[] = [];
    if (hasBegun)
      failed.push(
        ...store()
          .readTx((r) => this.#unsaid(r, i.occurrenceId))
          .filter(
            (h) =>
              h.part.home !== undefined &&
              h.outcome?.result === 'no_answer' &&
              !failed.some((f) => f.part.id === h.part.id && f.ability === h.ability),
          ),
      );
    let silent: Happened[] = [];
    let again: ReadonlySet<string> | null = null;
    for (let n = 1; ; n++) {
      signal.throwIfAborted();
      const only: ReadonlySet<string> | null = again;
      const started = store().tx((t) => {
        if (!this.#stands(t, i, params)) return null;
        const all = this.#targets(t, i.key, rule);
        const mine = all.filter((x) => only === null || only.has(keyOf(x)));
        skips = all.filter(isNext).map((x) => x.part);
        const open = this.#open(t, mine, { cause, first, skips });
        const unsure = open.filter(
          (x) => isOpening(t, x) && !isArrival(t, { ...x, key: i.key, cause, now: clock.now() }),
        );
        failed.push(...unsure.flatMap((x) => this.#unsure(t, i, x)));
        const going = open.filter((x) => !unsure.includes(x)).map((x) => this.#carried(t, i, x));
        const s = house.start(t, going, cause);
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
          if (part === null || end === null) return [];
          const result =
            end.result === 'away' && end.words !== undefined
              ? { ...end, words: `Held ${partName(part)}. ${end.words}` }
              : end;
          return [{ part, ability: target.ability, value: target.value, outcome: result }];
        }),
        isSkipped: hasSkipped(r, cause, skips),
      }));
      const isSilent = ({ outcome }: Happened): boolean =>
        outcome?.result === 'no_answer' || outcome?.result === 'away';
      const isFailed = ({ outcome }: Happened): boolean =>
        outcome?.result === 'refused' || outcome?.result === 'failed';
      const isLeft = (h: Happened): boolean =>
        (isNext(h) && isSkipped) || (h.part.home !== undefined && h.outcome?.result === 'no_answer');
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
    return store().readTx((r) => this.#told(r, i, failed, noted));
  };

  /** A confirmed opening may predate a restart, even when the rest of this rule can no longer run. */
  #told(
    r: Reader,
    i: Named & Pick<JobInput, 'occurrenceId'>,
    failed: readonly Happened[],
    noted: readonly Happened[] = [],
  ): JobOutput {
    const opened = this.#opened(r, i.occurrenceId).flatMap((h) => this.#openedNotice(r, i, h));
    if (failed.length + noted.length + opened.length === 0) return { result: 'nothing' };
    return {
      ...report([
        ...opened,
        ...(failed.length + noted.length === 0 ? [] : this.#toldOf(r, i, failed, noted)),
      ]),
      ...(opened.length > 0 || failed.some(isWatched) ? { toldIfStopped: true as const } : {}),
    };
  }

  /** What this start has asked of things, as far as nobody knows that it is so. Their own later word says it. */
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
        if (acts.hasSaid(part, { ability, value }, Number(row['at']))) return [];
        const { kind, limits } = part;
        const words = didNot({
          ...{ name: partName(part), kind, ability, value },
          isWatched: needsItsWord(kind, ability, value, limits),
        });
        const outcome = acts.outcomeOf(Number(row['id']), r) ?? {
          ...{ part: part.id, result: 'no_answer' as const, at: Number(row['at']) },
          ...(words === null ? {} : { words }),
        };
        return [{ part, ability, value, outcome }];
      });
  }

  #targets(r: Reader, key: string, rule: HouseRule): Target[] {
    const acts = firstOf(key) === null ? rule.do : (rule.then?.do ?? []);
    return allTargets(acts, rule.except ?? [], houseOf(this.#p.house, r));
  }

  /** The log holds the expected playback state. Only the rule says whether it asked for the next title. */
  #cutSkips(r: Reader, occurrence: string, key: string, rule: HouseRule | null): Happened[] {
    if (rule === null) return [];
    const rooms = this.#targets(r, key, rule)
      .filter(isNext)
      .map((x) => x.part);
    if (rooms.length === 0 || !hasSkipped(r, `rule:${occurrence}`, rooms)) return [];
    return this.#unsaid(r, occurrence).filter((h) => h.ability === 'media' && rooms.includes(h.part.id));
  }

  /** What this start has opened, by the word of the thing itself. */
  #opened(r: Reader, occurrence: string): Target[] {
    return r
      .prepare(
        `SELECT * FROM house_log WHERE id IN (SELECT max(id) FROM house_log WHERE cause = ? GROUP BY part_id, ability)
           AND result = 'confirmed' ORDER BY id`,
      )
      .all([`rule:${occurrence}`])
      .map((row) => {
        const { ability, asked: value } = askedIn(row);
        return { part: String(row['part_id']), ability, value };
      })
      .filter((x) => isOpening(r, x));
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
      `SELECT 1 AS n FROM house_log WHERE cause = ? AND part_id = ? AND ability = ?
       AND (result = 'confirmed' OR (? = 1 AND result IN ('sent', 'no_answer')))`,
    );
    const isSkipped = hasSkipped(t, cause, skips);
    const since = t.prepare(
      `SELECT 1 AS n FROM house_log WHERE part_id = ?1 AND id > ?2 AND result IN ('told', 'confirmed', 'sent')
         AND ability IN (SELECT value FROM json_each(?3)) AND cause NOT IN (SELECT value FROM json_each(?4)) LIMIT 1`,
    );
    return targets.filter(({ part, ability, value }) => {
      if (isNext({ value }) && isSkipped) return false;
      if (done.get([cause, part, ability, readPart(t, part)?.home === undefined ? 0 : 1]) !== undefined)
        return false;
      const from = idsOf(t, own, part);
      if (from === null) return true;
      const alike = LIGHT.includes(ability) ? LIGHT : [ability];
      return since.get([part, from, JSON.stringify(alike), JSON.stringify(own)]) === undefined;
    });
  }

  /** What a rule opens goes with the signature on that rule, unless the thing stands on "Never" or on "Always" itself. */
  #carried(r: Reader, i: JobInput, x: Target): Target {
    const signed = isOpening(r, x) && readPart(r, x.part)?.choice === 'ask' ? signedFor(r, idIn(i)) : null;
    return signed === null ? x : { ...x, ...signed };
  }
  /** It was to open something, and nobody can say that the owner is there. */
  #unsure(r: Reader, i: JobInput, { part: id, ability, value }: Target): Happened[] {
    const part = readPart(r, id);
    const words = notSure(this.#nameIn(r, i));
    const at = this.#p.clock.now();
    return part === null
      ? []
      : [{ part, ability, value, outcome: { part: id, result: 'refused', at, words } }];
  }
  /** The owner hears at once that their rule has opened something, and one tap closes it again (rule 60). */
  #openedNotice(r: Reader, i: Named, { part: id, ability, value }: Target): Told[] {
    const part = readPart(r, id);
    if (part === null) return [];
    const back = closing(ability);
    const body = {
      ...{ code: OPENED, text: isOpenedBy(part, { ability, value }, this.#nameIn(r, i)) },
      actions: [...(back === null ? [] : ['other' as const]), 'ack' as const],
      ...(back === null ? {} : { other: { label: back.label, about: id } }),
    };
    return [{ content: { kind: 'notice', body }, labels: labelsOf([part]) }];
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
    const name = this.#nameIn(r, i);
    const isUnsure = (h: Happened): boolean => h.outcome?.words === notSure(name);
    const watched = failed.filter(isWatched);
    const others = [...noted, ...failed.filter((h) => !isWatched(h) && !isUnsure(h))];
    const unsure = failed.filter(isUnsure);
    return [
      ...(unsure.length === 0
        ? []
        : [
            this.#card(
              r,
              i,
              notSure(name),
              unsure.map((h) => h.part.id),
            ),
          ]),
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

/** What closes a way into the house or shuts a thing off, and what opens one: nobody may take it for done. */
const isWatched = ({ part, ability, value, outcome }: Happened): boolean =>
  needsItsWord(part.kind, ability, value, part.limits) &&
  !(outcome?.result === 'refused' && isOpened({ part, ability, value }));
const isOpened = ({ part, ability, value }: Omit<Happened, 'outcome'>): boolean =>
  classOf(part.kind, ability, value, part.limits) === 'guarded';
const isOpening = (r: Reader, { part: id, ability, value }: Target): boolean => {
  const part = readPart(r, id);
  return part !== null && isOpened({ part, ability, value });
};
/** What takes an opening back, in the word of its button. Of an alarm nobody can say how it was armed. */
function closing(ability: Ability): { label: string; set: { ability: Ability; value: Value } } | null {
  if (ability === 'lock') return { label: 'Lock', set: { ability, value: 'locked' } };
  if (ability === 'cover') return { label: 'Close', set: { ability, value: 0 } };
  return ability === 'power' ? { label: 'Turn off', set: { ability, value: 'off' } } : null;
}
/** "Lock", under the notice that a rule has unlocked. It takes no signature, and its card says what came of it. */
export function closeAgain(
  talk: HouseTalk,
  t: Tx,
  card: CardRecord,
  action: string,
  { deviceId }: Pick<CallContext, 'deviceId'>,
): 'final' {
  const about = card.kind === 'notice' && action === 'other' ? card.body.other?.about : undefined;
  const part = about === undefined ? null : readPart(t, about);
  if (part === null) throw new XinuError('not_found', 'no such part in the house');
  const ability = (['lock', 'cover', 'power'] as const).find((a) => part.abilities.includes(a));
  const back = ability === undefined ? null : closing(ability);
  if (back === null) throw new XinuError('unsupported', 'nothing here can take this back');
  talk.do(t, { threadId: card.threadId }, [{ part: part.id, ...back.set }], `you:${deviceId}`);
  return 'final';
}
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
