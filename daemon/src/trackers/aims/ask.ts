import type { Json, JsonObject } from '@xinu/proto';
import { currenciesOf } from '../../capture/numbers.ts';
import { type Figure, figureOf, measuredBy } from '../../capture/series.ts';
import { measureOf } from '../../capture/tables.ts';
import { tokensOf } from '../../capture/tokens.ts';
import type { Reader } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import type { Keepers } from '../keeper.ts';
import { query } from '../query.ts';
import { refuse } from '../refuse.ts';
import { askedBy, saidOn } from '../said.ts';
import { conditionsOf } from '../schema.ts';
import { type Collection, type FieldDef, textOf } from '../types.ts';
import { digitsOf } from '../values.ts';
import { levelOf } from './course.ts';
import { namesRecurrence, partsOf, periodOf, saysNumber, spanOn, timeOf } from './days.ts';
import { EVERY, type Every, type What } from './types.ts';

export interface Heard {
  /** The message of the owner in which they stand. */
  id: string;
  number: string;
  time: string;
}
const flat = (s: string): string => s.normalize('NFKC').toLowerCase().replaceAll(/\s+/g, ' ').trim();

/** Quotes may start or end beside punctuation, but never inside a word or a figure such as 20 or 2,000. */
function quotes(text: string, ...phrases: string[]): boolean {
  const inside = new Uint8Array(text.length + 1);
  for (const { from, to } of partsOf(text)) inside.fill(1, from + 1, to);
  return phrases.every((phrase) => {
    if (phrase === '') return true;
    for (let i = text.indexOf(phrase); i >= 0; i = text.indexOf(phrase, i + 1))
      if (inside[i] === 0 && inside[i + phrase.length] === 0) return true;
    return false;
  });
}

/** The words of the owner on which an aim stands. They have to be in what they said now, letter for letter. */
export function heardIn(r: Reader, w: { runId: string; space: string }, quoted: Json | undefined): Heard {
  const { number, time } = (quoted ?? {}) as JsonObject;
  const [n, at] = [flat(textOf(number)), flat(textOf(time))];
  const own = askedBy(r, w.runId).filter((m) => m.isTheirs && saidOn(r, m.id, w.space) !== null);
  const found = own.findLast((m) => quotes(flat(m.words), n, at));
  if (found === undefined)
    throw new XinuError(
      'policy_blocked',
      'an aim is what the owner says, and these words do not stand in their message. Quote them as they are',
      { reason: 'not_said' },
    );
  return { id: found.id, number: n, time: at };
}

/** `more`, `less`: so much on top of where it stands now, or below that. */
export const COUNTS = ['entries', 'sum', 'now', 'more', 'less'] as const;
type Asked = (typeof COUNTS)[number];

const figureField = (c: Collection, name: string | undefined): FieldDef => {
  const by = measuredBy(c, name);
  const those = c.schema.fields.filter((f) => f.type === 'number' || f.type === 'money').map((f) => f.name);
  if (by === null || (name === undefined && those.length > 1))
    return refuse(
      'field',
      those.length === 0 ? 'has to be a number, and this tracker has none' : `is one of ${those.join(', ')}`,
    );
  return by.field;
};

/** The currency that the words name. Of several, as of a dollar, and of none, the one that the rows have. */
function currencyFor(
  r: Reader,
  c: Collection,
  field: FieldDef,
  what: Pick<What, 'where'>,
  words: string,
): string {
  const said = new Set(tokensOf(words).flatMap((t) => currenciesOf(t.word)));
  const by = measuredBy(c, field.name);
  const rows = by === null ? [] : query(r, c, { where: what.where, sort: [], limit: 1 }).every();
  const there = new Set(rows.flatMap((x) => (by === null ? [] : (figureOf(x, by)?.currency ?? []))));
  const both = said.size === 0 ? [...there] : [...there].filter((x) => said.has(x));
  const [one, ...others] = both.length > 0 ? both : [...said];
  return one === undefined || others.length > 0
    ? refuse('goal', 'needs a currency: ask the owner in which one')
    : one;
}

/** The number of the owner in what the field is kept in. They say it, the model reads it, and code reckons with it. */
function goalOf(
  r: Reader,
  c: Collection,
  a: JsonObject,
  what: Pick<What, 'where'>,
  words: string,
): Figure & { field?: string } {
  const n = Number(a['goal']);
  if (!(n > 0) || !saysNumber(words, n)) refuse('goal', 'is the number that the owner says');
  const unit = textOf(a['unit']);
  if (a['counts'] === 'entries') return Number.isInteger(n) ? { n } : refuse('goal', 'is a whole number');
  const field = figureField(c, a['field'] === undefined ? undefined : textOf(a['field']));
  if (field.type === 'money') {
    const currency = currencyFor(r, c, field, what, words);
    const minor = Math.round(n * 10 ** digitsOf(currency));
    return { n: minor, currency, field: field.name };
  }
  const own = measuredBy(c, field.name)?.unit;
  if (unit !== '') {
    if (!quotes(flat(words), flat(unit))) refuse('unit', 'is a word that the owner says');
    const [is, wanted] = [measureOf(own ?? ''), measureOf(unit)];
    if (own === undefined || is.kind !== wanted.kind)
      return refuse(
        'unit',
        `is not what ${field.name} is kept in${own === undefined ? '' : `, which is ${own}`}`,
      );
    // "5 hours" of a tracker in minutes.
    const [a10, b10] = [wanted.times, is.times];
    const times = (Number(a10[0]) / Number(b10[0])) * 10 ** (a10[1] - b10[1]);
    return { n: Math.round(n * times * 1e6) / 1e6, field: field.name };
  }
  return { n, field: field.name };
}

function everyOf(v: Json | undefined, words: string): Every | undefined {
  if (v === undefined) return undefined;
  const every = EVERY.find((e) => e === v) ?? refuse('every', `is one of ${EVERY.join(', ')}`);
  if (!namesRecurrence(words, every)) refuse('every', 'has to match the time the owner says');
  return every;
}

/** An aim as the model has read it in the words of the owner, with each figure and each day of it found by code. */
export function whatOf(
  r: Reader,
  c: Collection,
  keepers: Pick<Keepers, 'ifThere'>,
  a: JsonObject,
  w: { heard: Heard; today: string },
): What {
  const { heard, today } = w;
  const counts: Asked =
    COUNTS.find((x) => x === a['counts']) ?? refuse('counts', `is one of ${COUNTS.join(', ')}`);
  const where = conditionsOf(a['where'], c.schema.fields);
  const { field, ...given } = goalOf(r, c, a, { where }, heard.number);
  const every = everyOf(a['every'], heard.time);
  const until = a['until'] === undefined ? undefined : textOf(a['until']);
  if ((every !== undefined || until !== undefined) && heard.time === '')
    refuse('words', 'need the time as the owner says it');
  const time = until === undefined ? { since: today, from: today } : timeOf(until, heard.time, today);
  const isLevel = counts === 'now' || counts === 'more' || counts === 'less';
  if (isLevel && every !== undefined) refuse('every', 'is for what is counted or added up');
  if (every !== undefined && time.within !== undefined) refuse('until', 'is said already by every');
  const days = every === undefined ? time : { ...time, since: periodOf(every, today).from };
  const base: Omit<What, 'start'> = {
    counts: counts === 'more' || counts === 'less' ? 'now' : counts,
    ...{ where, ...(field === undefined ? {} : { field }) },
    ...{ goal: given, ...days, ...(every === undefined ? {} : { every }) },
  };
  const now = levelOf(r, c, keepers, base, { since: base.since, to: today });
  if (isLevel && now.day === null)
    refuse('counts', 'is held against the figure that is there, and there is none yet. Write it down first');
  const goal =
    counts === 'more'
      ? { ...given, n: now.n + given.n }
      : counts === 'less'
        ? { ...given, n: now.n - given.n }
        : given;
  if (counts === 'less' && goal.n < 0 && now.n >= 0) refuse('goal', 'is more than there is');
  if (isLevel ? goal.n === now.n : now.n >= goal.n)
    refuse('goal', 'is reached already, so there is nothing to look after. Tell the owner where it stands');
  return { ...base, goal, start: now.n };
}

/**
 * The aim with what the owner says of it now. Its way stays the one that began when it was set, so a new number moves no
 * day and a new day no number. Other days from which it counts are a new way.
 */
export function changedWhat(
  r: Reader,
  c: Collection,
  keepers: Pick<Keepers, 'ifThere'>,
  was: What,
  a: JsonObject,
  w: { heard: Heard; today: string },
): What {
  const { heard, today } = w;
  const odd = ['field', 'where'].find((k) => a[k] !== undefined);
  if (odd !== undefined) refuse(odd, 'stays as it is: drop the aim and set another one');
  const isLevel = was.counts === 'now';
  const by = a['counts'] === 'more' || a['counts'] === 'less' ? a['counts'] : null;
  if (a['counts'] !== undefined && a['counts'] !== was.counts && !(isLevel && by !== null))
    refuse('counts', 'stays as it is: drop the aim and set another one');
  let next: What = was;
  if (a['until'] !== undefined || a['every'] !== undefined) {
    if (heard.time === '') refuse('words', 'need the time as the owner says it');
    const every = everyOf(a['every'], heard.time) ?? was.every;
    if (isLevel && every !== undefined) refuse('every', 'is for what is counted or added up');
    const time = a['until'] === undefined ? null : timeOf(textOf(a['until']), heard.time, today);
    const { within: _within, ...rest } = was;
    void _within;
    next = {
      ...rest,
      ...(time?.until === undefined ? {} : { until: time.until }),
      ...(every === undefined ? {} : { every }),
      ...(time?.within === undefined || every !== undefined ? {} : { within: time.within }),
    };
    let since: string | undefined;
    if (every !== undefined && every !== was.every) since = periodOf(every, today).from;
    // A deadline before a future period (next month changed to Friday) starts a new course today.
    else if (
      every === undefined &&
      time?.until !== undefined &&
      (time.within !== undefined || time.until < was.from)
    )
      since = time.since;
    if (since !== undefined && since !== was.since)
      next = {
        ...{ ...next, since, from: every === undefined ? (time?.from ?? today) : today },
        start: levelOf(r, c, keepers, was, { since, to: today }).n,
      };
  }
  const { since } = spanOn(next, today);
  const now = levelOf(r, c, keepers, next, { since, to: today }).n;
  if (a['goal'] !== undefined) {
    const asked = { ...a, counts: was.counts, ...(was.field === undefined ? {} : { field: was.field }) };
    const { field: _field, ...given } = goalOf(r, c, asked, next, heard.number);
    void _field;
    const n = by === 'more' ? now + given.n : by === 'less' ? now - given.n : given.n;
    next = { ...next, goal: { ...given, n } };
  }
  if (JSON.stringify(next) === JSON.stringify(was)) refuse('aim', 'is that already');
  // The way can turn round with another number: then it begins where it stands.
  if (isLevel && next.goal.n > next.start !== next.goal.n > now) next = { ...next, start: now, from: today };
  if (isLevel ? next.goal.n === now : now >= next.goal.n)
    refuse('goal', 'is reached already, so there is nothing to look after. Tell the owner where it stands');
  return next;
}
