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
import { type Decision, type Statement, type Turn, asEnded, timeClause } from './decide.ts';
import { bears, placeIn } from './evidence.ts';
import { type Answered, type Ends, isMoney, isTheirs } from './matter.ts';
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
/** The statement of a card that may be spared: the owner's words can say themselves what it would ask. */
const statementOf = (d: Decision): Decision =>
  d.do === 'which' || d.do === 'over'
    ? { ...d.statement, ...(d.from === undefined ? {} : { from: d.from }) }
    : d;
/**
 * The rows to ask about: those that the reading was shown, as no others are for this model. The health of others the owner
 * alone settles (`isTheirs`). Of money they do too, and there only the day counts from which something holds.
 */
export function toSettle(decisions: readonly Decision[], shown: readonly Fact[]): Fact[] {
  const named = decisions
    .map(statementOf)
    .filter(mayChange)
    .flatMap((d) => d.of.filter((f) => !isTheirs(f, d)).map((f) => f.id));
  return shown.filter((f) => named.includes(f.id)).slice(0, MOST_ROWS);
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
  return decisions.map((given) => {
    const d = statementOf(given);
    const isCard = given.do === 'which' || given.do === 'over';
    if (!mayChange(d) || (isCard && d.ends === undefined)) return given;
    const part = turn.parts?.find((x) => x.id === d.from?.message);
    const today = part?.day ?? turn.today;
    const message = { start: part?.start ?? 0, end: part?.end ?? turn.words.length };
    if (d.ends !== undefined && isCard) {
      const isSaid = (v: Verdict, row: Fact): boolean => saysIt(turn.words, message, v, row, d, today);
      const answers = new Map(d.of.map((f) => [f.id, believed(verdicts.get(f.id), (v) => isSaid(v, f))]));
      const from = d.of.map((f) => (answers.get(f.id) === 'later' ? verdicts.get(f.id)?.from : undefined));
      return ofHealth(
        given,
        d,
        d.ends((f) => answers.get(f.id) ?? null),
        from.find((x) => x !== undefined),
      );
    }
    const said = d.of.flatMap((row) => {
      const verdict = verdicts.get(row.id);
      if (verdict === undefined || isTheirs(row, d)) return [];
      return saysIt(turn.words, message, verdict, row, d, today) ? [{ row, ...verdict }] : [];
    });
    const settled = said.filter((x) => x.answer === 'settled' && !isMoney(x.row.predicate));
    const starts = said.find((x) => x.answer === 'later')?.from;
    return {
      ...d,
      ...(settled.length === 0 ? {} : { settled: settled.map((x) => x.row.id) }),
      ...(starts === undefined ? {} : { starts }),
    };
  });
}
/** What code believes of an answer about the owner's own health. */
function believed(v: Verdict | undefined, isSaid: (v: Verdict) => boolean): Answered {
  if (v === undefined) return null;
  if (v.answer === 'settled') return isSaid(v) ? 'over' : null;
  if (v.answer === 'later') return isSaid(v) ? 'later' : 'stays';
  return v.answer === 'not_said' ? 'not_said' : 'stays';
}
/** What is over holds at once, what is left open is one question, and what is new is only added. */
function ofHealth(
  given: Extract<Decision, { do: 'which' | 'over' }>,
  d: Statement & Decision,
  ends: Ends,
  starts: Day | undefined,
): Decision {
  const { over, ask, beside } = ends;
  const ids = (rows: readonly Fact[]): string[] => rows.map((f) => f.id);
  if (over.length > 0)
    return {
      ...given,
      refs: ids(over),
      statement: { ...given.statement, of: [...over, ...beside], settled: ids(over) },
    };
  if (ask.length > 0) return { ...given, refs: ids(ask), statement: { ...given.statement, of: ask } };
  return { ...d, ...asEnded(d, ends), ...(starts === undefined ? {} : { starts }) };
}
/** Fewer words stand in a sentence by chance: "in Leeds", "to", "my". */
const LEAST_WORDS = 3;
/** The same in a script without spaces. */
const LEAST_SIGNS = 4;
/** Only the sentence of the change may supply its date or a clause ending the old value. */
function saysIt(
  words: string,
  message: Place,
  verdict: Verdict,
  row: Fact,
  d: Statement & Decision,
  today: Day,
): boolean {
  const { quote, answer, from } = verdict;
  if (answer === 'later' && (!isDay(from) || from <= today)) return false;
  const own = d.from?.place ?? null;
  const about = (c: Place): boolean => {
    // When we know which mention was read, the same words elsewhere are not evidence of this change.
    if (own !== null) return c.start < own.end && own.start < c.end;
    const text = words.slice(c.start, c.end);
    return (
      d.isEnd !== true &&
      (bears(text, d.value) || bears(withIsoDays(text, today), withIsoDays(d.value, today)))
    );
  };
  // A full stop that the model has put at the end is none of the owner's.
  const part = quote.replace(/[^\p{L}\p{N}]+$/u, '');
  if (part === '') return false;
  for (const s of sentencesOf(words.slice(message.start, message.end))) {
    const start = message.start + s.start;
    const sentence = { start, end: message.start + s.end };
    if (!about(sentence)) continue;
    // A trip to the same place can have its own date in the very same sentence.
    if (answer === 'later') {
      if (own === null) continue;
      const clause = timeClause(s.text, { start: own.start - start, end: own.end - start });
      if (!withIsoDays(clause, today).includes(from)) continue;
    }
    const clauses = [
      sentence,
      ...clausesOf(s.text).map((c) => ({ start: start + c.start, end: start + c.end })),
    ]
      .map((c) => bareOf(words, c))
      .filter((c) => {
        const text = words.slice(c.start, c.end);
        return isEnough(text) && (about(c) || bears(text, row.value));
      });
    for (let at = placeIn(words, part, message.start); at !== null; at = placeIn(words, part, at.start + 1)) {
      const { start: left, end } = at;
      if (end > message.end) break;
      if (clauses.some((c) => left <= c.start && c.end <= end)) return true;
    }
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
