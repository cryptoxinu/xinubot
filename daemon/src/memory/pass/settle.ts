import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { JsonObject } from '@xinu/proto';
import { type Day, withIsoDays } from '../dates.ts';
import { spoken } from '../predicates.ts';
import { UNSPACED } from '../tombstones.ts';
import type { Fact } from '../types.ts';
import {
  type AskParts,
  type Asked,
  MOST_WORDS,
  asSent,
  isRecord,
  marked,
  parsed,
  request,
  weekday,
} from './ask.ts';
import type { Decision, Statement, Turn } from './decide.ts';
import { bears, placeIn } from './evidence.ts';
import { isMoney, isTheirs } from './matter.ts';
import { NEXT_WORD, clausesOf, sentencesOf } from './own-words.ts';
import type { Place } from './phrases.ts';

const ANSWERS = ['settled', 'later', 'part', 'other', 'not_said'] as const;
type Answer = (typeof ANSWERS)[number];
/** What the model says of one row. */
interface Verdict {
  answer: Answer;
  from: string;
  quote: string;
}
/** A row that something new may change, as it is shown to the model. */
export interface Note {
  row: Fact;
  day: Day;
  /** The sentence of the owner, where this bot may be shown it. */
  words?: string | undefined;
}

const OUTPUT: JsonObject = {
  type: 'object',
  properties: {
    rows: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          ...{ n: { type: 'integer' }, answer: { type: 'string', enum: [...ANSWERS] } },
          ...{ from: { type: ['string', 'null'] }, quote: { type: 'string' } },
        },
        required: ['n', 'answer', 'from', 'quote'],
        additionalProperties: false,
      },
    },
  },
  required: ['rows'],
  additionalProperties: false,
};
const SYSTEM = readFileSync(join(import.meta.dirname, 'settle.md'), 'utf8').trim();
const MOST_ROWS = 12;

/** A statement of the owner that may change rows. A guess changes none, and nor does what was so once. */
const mayChange = (d: Decision): d is Statement & Decision =>
  d.do === 'keep' && !d.past && !d.unsure && !d.byBot;
/**
 * The rows to ask about: those that the reading was shown, as no others are for this model. Of health, and of anything
 * protected whose kind nobody knows, the owner alone says it. Of money too, and there only the day counts from which
 * something holds.
 */
export function toSettle(decisions: readonly Decision[], shown: readonly Fact[]): Fact[] {
  const named = decisions.filter(mayChange).flatMap((d) => d.of.map((f) => f.id));
  return shown.filter((f) => named.includes(f.id) && !isTheirs(f)).slice(0, MOST_ROWS);
}

/**
 * The one narrow question about rows that something new was said of: whether the owner's words themselves say that this
 * very row is over now. All rows of a reading go in one request. Null when no model answered as it should.
 */
export async function askWhatEnds(
  p: AskParts,
  q: Omit<Asked, 'shown' | 'previous'> & { notes: readonly Note[] },
  signal: AbortSignal,
): Promise<ReadonlyMap<string, Verdict> | null> {
  const lines = q.notes.map(({ row, day, words }, n) => {
    const said = words === undefined ? '' : `, in the words: ${words}`;
    return `${n + 1}. ${row.subject} | ${spoken(row.predicate)} | ${row.value} | said on ${day}${said}`;
  });
  const body = [
    marked('stored_notes', lines.join('\n')),
    `Today is ${weekday(q.today)}, ${q.today}.`,
    marked('new_words', asSent(q.words).slice(0, MOST_WORDS)),
  ].join('\n\n');
  const read = await request(
    p,
    q,
    { system: [{ text: SYSTEM, cacheMark: true }], body, output: OUTPUT },
    signal,
  );
  if ('why' in read) return null;
  const whole = parsed(read.said.slice(read.said.indexOf('{'), read.said.lastIndexOf('}') + 1));
  if (!isRecord(whole) || !Array.isArray(whole['rows'])) return null;
  const found = whole['rows'].filter(isRecord).flatMap((x): [string, Verdict][] => {
    const row = q.notes[Number(x['n']) - 1]?.row;
    const answer = ANSWERS.find((a) => a === x['answer']);
    if (row === undefined || answer === undefined) return [];
    return [[row.id, { answer, from: written(x['from']), quote: written(x['quote']).trim() }]];
  });
  // Two answers for one row are none.
  return new Map(found.filter(([id]) => found.filter(([x]) => x === id).length === 1));
}

/**
 * The statements with what was answered. Code believes only what it can see: the quoted words are a whole clause of the
 * very message of the owner, and that clause says the new thing; a day is one that the owner named and that is still to
 * come. Everything else leaves both sides as they are.
 */
export function settledBy(
  decisions: readonly Decision[],
  verdicts: ReadonlyMap<string, Verdict>,
  turn: Pick<Turn, 'words' | 'parts' | 'today'>,
): Decision[] {
  return decisions.map((d) => {
    if (!mayChange(d)) return d;
    const part = turn.parts?.find((x) => x.id === d.from?.message);
    const today = part?.day ?? turn.today;
    const message = { start: part?.start ?? 0, end: part?.end ?? turn.words.length };
    const named = withIsoDays(turn.words.slice(message.start, message.end), today);
    const said = d.of.flatMap((row) => {
      const verdict = verdicts.get(row.id);
      return verdict === undefined || !saysIt(turn.words, message, verdict.quote, d, today)
        ? []
        : [{ row, ...verdict }];
    });
    const settled = said.filter(
      (x) => x.answer === 'settled' && !isMoney(x.row.predicate) && !isTheirs(x.row),
    );
    const starts = said.find(
      (x) => x.answer === 'later' && isDay(x.from) && x.from > today && named.includes(x.from),
    )?.from;
    return {
      ...d,
      ...(settled.length === 0 ? {} : { settled: settled.map((x) => x.row.id) }),
      ...(starts === undefined ? {} : { starts }),
    };
  });
}
/** Fewer words stand in a sentence by chance: "in Leeds", "to", "my". */
const LEAST_WORDS = 3;
/** The same in a script without spaces. */
const LEAST_SIGNS = 4;
/** Whether quoted words are at least a whole clause of a message, and say what a statement says. */
function saysIt(words: string, message: Place, quote: string, d: Statement & Decision, today: Day): boolean {
  // A short clause counts with the whole of its sentence: "It's York, booked."
  const clauses = sentencesOf(words)
    .flatMap((s) => [
      s,
      ...clausesOf(s.text).map((c) => ({ start: s.start + c.start, end: s.start + c.end })),
    ])
    .map((c) => bareOf(words, c))
    .filter((c) => isEnough(words.slice(c.start, c.end)));
  const own = d.from?.place ?? null;
  // A full stop that the model has put at the end is none of the owner's.
  const part = quote.replace(/[^\p{L}\p{N}]+$/u, '');
  const isIn = (text: string): boolean =>
    d.isEnd !== true &&
    (bears(text, d.value) || bears(withIsoDays(text, today), withIsoDays(d.value, today)));
  for (let at = placeIn(words, part, message.start); at !== null; at = placeIn(words, part, at.start + 1)) {
    const { start, end } = at;
    if (end > message.end) return false;
    const whole = clauses.filter((c) => start <= c.start && c.end <= end);
    if (whole.some((c) => own !== null && c.start < own.end && own.start < c.end)) return true;
    if (whole.some((c) => isIn(words.slice(c.start, c.end)))) return true;
  }
  return false;
}
const isEnough = (text: string): boolean =>
  UNSPACED.test(text)
    ? (text.match(/[\p{L}\p{N}]/gu)?.length ?? 0) >= LEAST_SIGNS
    : (text.match(/[\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)*/gu)?.length ?? 0) >= LEAST_WORDS;
/** A clause without the signs at its ends and the word that joins it to the one before. */
function bareOf(words: string, { start, end }: Place): Place {
  const text = words.slice(start, end);
  const left = NEXT_WORD.exec(text)?.[0].length ?? 0;
  const right = /[^\p{L}\p{N}]*$/u.exec(text)?.[0].length ?? 0;
  return { start: start + left, end: end - right };
}
const written = (v: unknown): string => (typeof v === 'string' ? v : '');
const isDay = (text: string): boolean => /^\d{4}-\d{2}-\d{2}$/.test(text) && !Number.isNaN(Date.parse(text));
