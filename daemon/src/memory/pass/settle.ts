import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { JsonObject } from '@xinu/proto';
import type { Day } from '../dates.ts';
import { spoken } from '../predicates.ts';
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
import { placeIn } from './evidence.ts';
import { isCared, isMoney } from './matter.ts';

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
 * The rows to ask about: those that the reading was shown, as no others are for this model. Of a medicine or an illness
 * the owner alone says it. Of money too, and there only the day counts from which something holds.
 */
export function toSettle(decisions: readonly Decision[], shown: readonly Fact[]): Fact[] {
  const named = decisions.filter(mayChange).flatMap((d) => d.of.map((f) => f.id));
  return shown.filter((f) => named.includes(f.id) && !isCared(f.predicate)).slice(0, MOST_ROWS);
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
 * The statements with what was answered. Code believes only what it can see: the quoted words stand in the very message
 * of the owner, and a day is one that is still to come. Everything else leaves both sides as they are.
 */
export function settledBy(
  decisions: readonly Decision[],
  verdicts: ReadonlyMap<string, Verdict>,
  turn: Pick<Turn, 'words' | 'parts' | 'today'>,
): Decision[] {
  const stands = (quote: string, message: string | undefined): boolean => {
    const part = turn.parts?.find((x) => x.id === message);
    const words = part === undefined ? turn.words : turn.words.slice(part.start, part.end);
    return /\p{L}{2}/u.test(quote) && placeIn(words, quote) !== null;
  };
  return decisions.map((d) => {
    if (!mayChange(d)) return d;
    const today = turn.parts?.find((x) => x.id === d.from?.message)?.day ?? turn.today;
    const said = d.of.flatMap((row) => {
      const verdict = verdicts.get(row.id);
      return verdict === undefined || !stands(verdict.quote, d.from?.message) ? [] : [{ row, ...verdict }];
    });
    const settled = said.filter(
      (x) => x.answer === 'settled' && !isMoney(x.row.predicate) && !isCared(x.row.predicate),
    );
    const starts = said.find((x) => x.answer === 'later' && isDay(x.from) && x.from > today)?.from;
    return {
      ...d,
      ...(settled.length === 0 ? {} : { settled: settled.map((x) => x.row.id) }),
      ...(starts === undefined ? {} : { starts }),
    };
  });
}
const written = (v: unknown): string => (typeof v === 'string' ? v : '');
const isDay = (text: string): boolean => /^\d{4}-\d{2}-\d{2}$/.test(text) && !Number.isNaN(Date.parse(text));
