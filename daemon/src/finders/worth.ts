import { wordOf } from '../attention/said.ts';
import type { Reader } from '../engine/rows.ts';
import type { Find, NoticedKind, Stage } from './types.ts';

// What a find is worth, by its kind and by how near it is (R-438), and what was learned from what the owner did with those
// alike (R-440). It is counted here, and no model has a say in it.

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
/** From these on it is a card, and a card that makes itself heard. Below the first it is a row of Today. */
export const CARD = 30;
export const NOTIFY = 60;

/** The worth at each stage. */
const WORTH: Readonly<Record<NoticedKind, readonly [found: number, soon: number, due: number]>> = {
  promise: [25, 50, 70],
  waits_for_you: [55, 65, 70],
  no_answer: [40, 40, 45],
  bill: [30, 65, 80],
  renewal: [35, 35, 60],
  delivery: [20, 20, 35],
  birthday: [25, 25, 30],
  expiry: [50, 70, 80],
  conflict: [45, 70, 85],
  // The sheet lies there from the morning on. A quarter of an hour before, it is a card.
  meeting: [20, 45, 45],
};
const CLOSE_BIRTHDAY = 60;
const FIRST_MEETING = 60;
/** A renewal that is easy to miss, or that costs something. */
const DEAR_RENEWAL = 55;
const DEAR_MINOR = 5000;

export function worthOf(f: Pick<Find, 'kind' | 'fields'>, stage: Stage): number {
  const { kind, fields } = f;
  if (kind === 'birthday' && stage === 'due' && fields.isClose === true) return CLOSE_BIRTHDAY;
  if (kind === 'meeting' && stage !== 'found' && fields.isFirst === true) return FIRST_MEETING;
  if (
    kind === 'renewal' &&
    stage !== 'due' &&
    (fields.yearly === true || (fields.amount?.minor ?? 0) >= DEAR_MINOR)
  )
    return DEAR_RENEWAL;
  return WORTH[kind][{ found: 0, soon: 1, due: 2 }[stage]] ?? 0;
}

/** How long before its clock a stage begins; for those that only wait, how long after they were first shown. */
export function stageOf(f: Pick<Find, 'kind' | 'clock' | 'showsAt'>, now: number): Stage {
  const { kind, clock, showsAt } = f;
  if (kind === 'waits_for_you' || kind === 'no_answer')
    return now >= showsAt + 3 * DAY ? 'due' : now >= showsAt + DAY ? 'soon' : 'found';
  if (clock === null) return 'found';
  const [soon, due] = {
    ...{ promise: [DAY, 0], bill: [3 * DAY, 0], renewal: [DAY, DAY], delivery: [0, 0], birthday: [0, 0] },
    ...{ expiry: [7 * DAY, 0], conflict: [DAY, 2 * HOUR], meeting: [HOUR / 4, 0] },
  }[kind] as [number, number];
  return now >= clock - due ? 'due' : now >= clock - soon ? 'soon' : 'found';
}

const COUNTED = 90 * DAY;
const LEAST_TOLD = 3;
const NOT_RIGHT_IN = 30 * DAY;
const MOST_NOT_RIGHT = 2;

/** What the owner did with those alike in the last 90 days, as a factor between a half and one and a half. */
export function learned(
  r: Reader,
  f: Pick<Find, 'space' | 'class'>,
  now: number,
): { factor: number; isRowsOnly: boolean } {
  const counts = r
    .prepare(
      `SELECT count(*) FILTER (WHERE f.told_at IS NOT NULL AND f.over_at IS NOT NULL AND NOT EXISTS (
           SELECT 1 FROM find_history h WHERE h.find_id = f.id AND h.by = 'code' AND h.state = 'closed')) AS told,
         count(*) FILTER (WHERE EXISTS (SELECT 1 FROM find_history h WHERE h.find_id = f.id AND h.by = 'owner'
           AND h.state IN ('yes', 'closed'))) AS acted,
         count(*) FILTER (WHERE f.state = 'not_right' AND f.over_at >= ?3) AS wrong
       FROM finds f WHERE f.space = ?1 AND f.class = ?2 AND f.created_at >= ?4`,
    )
    .get([f.space, f.class, now - NOT_RIGHT_IN, now - COUNTED]);
  const [told, acted, wrong] = ['told', 'acted', 'wrong'].map((n) => Number(counts?.[n] ?? 0)) as [
    number,
    number,
    number,
  ];
  // Told often and never acted on, it sinks to a half; acted on each time, it rises by a half. One or two say nothing, and
  // neither does one that is still open or that was done before the owner had to do anything.
  const factor = told < LEAST_TOLD ? 1 : Math.min(1.5, Math.max(0.5, 0.5 + (acted + 2) / (told + 4)));
  return { factor, isRowsOnly: wrong >= MOST_NOT_RIGHT };
}

/** What a card of it is worth, with what was learned where that makes it louder. What may be done already is never heard. */
export function toldWorth(
  r: Reader,
  f: Pick<Find, 'space' | 'class' | 'fields'>,
  worth: number,
  now: number,
): number {
  const most = f.fields.perhaps === true ? NOTIFY - 1 : Infinity;
  return Math.min(most, Math.round(Math.max(worth, worth * learned(r, f, now).factor)));
}

export interface Weighed {
  stage: Stage;
  /** Before anything that was learned. */
  worth: number;
  /** What it may ask for now. */
  channel: 'row' | 'card' | 'notify';
}
/** What it may ask for, before the one place that decides whether anything speaks has its say. */
export function weigh(r: Reader, f: Find, now: number): Weighed {
  const stage = stageOf(f, now);
  const worth = worthOf(f, stage);
  const { factor, isRowsOnly } = learned(r, f, now);
  const isTold = f.fields.isStranger !== true || acted(r, f);
  const isNever = wordOf(r, { space: f.space, kind: 'find', class: f.class }) === 'never';
  const isDoubted = f.fields.perhaps === true;
  const weight = isDoubted ? Math.min(NOTIFY - 1, worth * factor) : worth * factor;
  if (isRowsOnly || !isTold || isNever || weight < CARD) return { stage, worth, channel: 'row' };
  return { stage, worth, channel: !isDoubted && Math.max(worth, weight) >= NOTIFY ? 'notify' : 'card' };
}
/** The owner has acted on one of those alike, so whoever it is of is no stranger any more. */
const acted = (r: Reader, f: Pick<Find, 'space' | 'class'>): boolean =>
  r
    .prepare(
      `SELECT 1 AS n FROM finds f JOIN find_history h ON h.find_id = f.id AND h.by = 'owner' AND h.state IN ('yes', 'closed')
       WHERE f.space = ? AND f.class = ? LIMIT 1`,
    )
    .get([f.space, f.class]) !== undefined;

const FIRST_DAYS = 7 * DAY;
const MOST_FIRST = 3;
/**
 * Why a card that would be heard is not: those alike were hardly ever of use, or these are the first days, in which no more
 * than three a day are told and only what is over tomorrow (R-439). Null: nothing here holds it.
 */
export function whyQuiet(r: Reader, f: Find, now: number): 'learned' | 'first' | null {
  if (worthOf(f, f.stage) * learned(r, f, now).factor < NOTIFY) return 'learned';
  const first = r
    .prepare(
      "SELECT min(created_at) AS at FROM accounts WHERE kind IN ('mail', 'calendar') AND state <> 'removing'",
    )
    .get([])?.['at'];
  if (typeof first !== 'number' || now - first >= FIRST_DAYS) return null;
  const told = Number(
    r
      .prepare(
        `SELECT count(*) AS n FROM attention_log l JOIN finds f ON f.card_id = l.item_id
         WHERE l.channel = 'notify' AND l.created_at >= ?`,
      )
      .get([now - DAY])?.['n'] ?? 0,
  );
  return f.clock === null || f.clock - now > DAY || told >= MOST_FIRST ? 'first' : null;
}
