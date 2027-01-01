import type { Json } from '@xinu/proto';
import type { Reader } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import { readMeta, writeMeta } from '../../gateway/meta.ts';
import type { Tx } from '../../store/index.ts';
import { type Place, type Said, answersTo, common, isTooLittle, placesOf, typedSince } from './heard.ts';
import { inLine, readAt } from './words.ts';

/** What a bot has to be known by before it is drafted (rule 23). */
export const FIELDS = ['outcome', 'space', 'people', 'tools', 'never', 'unasked'] as const;
export type Field = (typeof FIELDS)[number];
/** What holds where the owner has said nothing (rule 36). Nobody can guess what a bot is for. */
const defaultOf = (f: Exclude<Field, 'outcome'>, space: string): string =>
  ({
    space: `the space of this chat, ${space}`,
    people: 'it writes to nobody but you',
    tools: 'the fewest that the job names',
    never: 'it sends nothing without asking',
    unasked: 'it does nothing by itself',
  })[f];
/** Six is the most that the owner is asked before they see a draft (rules 23 and 36). */
export const MOST_ASKS = 6;
/** After so long without a word it is laid aside, with all that was said. */
const RESTS_MS = 7 * 86_400_000;

/**
 * The making of one bot, from the wish until that bot is made or the wish is dropped. What the owner said is held by its
 * place and not in words, so what they have forgotten is gone from here too.
 */
interface Kept {
  thread: string;
  wish: Place | null;
  /** The number of the message with the wish: what was typed before it says nothing of this bot. */
  from: number;
  said: Partial<Record<Field, Place>>;
  /** What the model makes of a field: of what was said, or as its guess. In its own words. */
  values: Partial<Record<Field, string>>;
  /** What the bot would rather ask than take as it is by default. */
  open: Field[];
  /** Its questions, one for each turn, by their cards. */
  asked: { card: string; about: Field[] }[];
  /** Fields that were said and asked about once more, whether that was meant. */
  meant: Field[];
  /** When it was worked on last. */
  at: number;
}
/** What stays of one whose bot is made: that its wish was not for another bot. */
interface Over {
  thread: string;
  wish: Place | null;
  over: true;
}
/** What a model says of one field. `words`: those of the owner, as they stand there. */
export interface Given {
  said?: { value: string; words: string };
  default?: string;
  open?: boolean;
}
export type Fields = Partial<Record<Field, Given>>;
/** Words of the owner, with what the model makes of them. */
export interface SaidWords {
  words: string;
  /** A no stands in the same clause, so the words are all of that clause. */
  hasNo?: true;
  value?: string;
  /** What they answered with it. */
  question?: string;
}
export interface Known {
  interview: string;
  wish?: string;
  said: Partial<Record<Field, SaidWords>>;
  defaults: Partial<Record<Field, string>>;
  open: Field[];
  questionsLeft: number;
  laidAside?: true;
}
interface In {
  threadId: string;
  now: number;
}

const keyOf = (id: string) => `bot_interview:${id}` as const;
const put = (t: Tx, id: string, i: Kept): void => {
  writeMeta(t, keyOf(id), i as unknown as Json, i.at);
};
const isOver = (i: Kept | Over): i is Over => 'over' in i;
/** As it is in the row. The build before kept fewer fields, and of its questions only their cards. */
type InRow = Pick<Kept, 'thread' | 'wish' | 'from' | 'at'> &
  Partial<Omit<Kept, 'thread' | 'wish' | 'from' | 'at' | 'asked'>> & {
    asked?: (string | Kept['asked'][number])[];
  };
const inFull = (i: InRow | Over): Kept | Over =>
  'over' in i
    ? i
    : {
        ...{ said: {}, values: {}, open: [], meant: [] },
        ...i,
        // What one of those was about is not known, so its answer may be about anything.
        asked: (i.asked ?? []).map((a) => (typeof a === 'string' ? { card: a, about: [...FIELDS] } : a)),
      };

const rowsOf = (r: Reader, threadId: string): [string, Kept | Over][] =>
  r
    .prepare(
      `SELECT substr(key, 15) AS id, value FROM meta WHERE key GLOB 'bot_interview:*' AND value ->> '$.thread' = ?
       ORDER BY key`,
    )
    .all([threadId])
    .map((x) => [String(x['id']), inFull(JSON.parse(String(x['value'])) as InRow | Over)]);
const keptOf = (r: Reader, threadId: string): [string, Kept][] =>
  rowsOf(r, threadId).flatMap(([id, i]) => (isOver(i) ? [] : [[id, i] as [string, Kept]]));
function requireKept(r: Reader, id: string, { threadId }: Pick<In, 'threadId'>): Kept {
  const row = readMeta<Json>(r, keyOf(id), null) as unknown as InRow | Over | null;
  if (row?.thread !== threadId)
    throw new XinuError('not_found', 'this chat has no such interview', { field: 'interview' });
  const i = inFull(row);
  if (isOver(i))
    throw new XinuError('not_found', 'the bot of this interview is made, so it is over', {
      ...{ field: 'interview', reason: 'over' },
    });
  return i;
}
const spaceOf = (r: Reader, threadId: string): string =>
  String(r.prepare('SELECT space FROM threads WHERE id = ?').get([threadId])?.['space']);

/** All words of the owner in this interview: also their answers to its own questions, and to no other. */
const heardIn = (r: Reader, i: Kept): Said[] => [
  ...answersTo(r, i.asked),
  ...typedSince(r, i.thread, i.from),
];

function saidAt(heard: readonly Said[], p: Place): Omit<SaidWords, 'value'> | undefined {
  const h = heard.find((x) => x.id === p.id);
  const read = h === undefined ? undefined : readAt(h, p);
  return read === undefined
    ? undefined
    : { ...read, ...(h?.question === undefined ? {} : { question: h.question }) };
}

function known(r: Reader, id: string, i: Kept, now: number): Known {
  const heard = heardIn(r, i);
  const space = spaceOf(r, i.thread);
  const w = i.wish;
  const h = heard.find((x) => x.id === w?.id);
  const wish = w === null || h === undefined ? '' : inLine(h.own.slice(w.start, w.end));
  const k: Known = {
    ...{ interview: id, ...(wish === '' ? {} : { wish }) },
    ...{ said: {}, defaults: {}, open: [] },
    questionsLeft: Math.max(0, MOST_ASKS - i.asked.length),
    ...(now - i.at > RESTS_MS ? { laidAside: true } : {}),
  };
  for (const f of FIELDS) {
    const place = i.said[f];
    const said = place === undefined ? undefined : saidAt(heard, place);
    const value = i.values[f];
    if (said !== undefined) k.said[f] = { ...said, ...(value === undefined ? {} : { value }) };
    // What was said and stands nowhere any more is no guess either: it has to be asked again.
    else if (f === 'outcome' || (f !== 'space' && (place !== undefined || i.open.includes(f))))
      k.open.push(f);
    else k.defaults[f] = (place === undefined ? value : undefined) ?? defaultOf(f, space);
  }
  return k;
}

/** Those of this chat that are not over, with what was said for each. */
export const interviewsIn = (r: Reader, { threadId, now }: In): Known[] =>
  keptOf(r, threadId).map(([id, i]) => known(r, id, i, now));
export const interviewOf = (r: Reader, id: string, o: In): Known =>
  known(r, id, requireKept(r, id, o), o.now);

/**
 * Begins the interview on one wish, whose words are looked for in what the owner typed here. The same wish once more gives
 * back the interview that is there. `another`: the same words ask for one more bot. `id` is for a new one.
 */
export function beginInterview(
  t: Tx,
  id: string,
  { wish, another = false }: { wish: string; another?: boolean },
  { threadId, now }: In,
): { id: string; isThere: boolean } {
  t.prepare(
    `DELETE FROM meta WHERE key GLOB 'bot_interview:*' AND value ->> '$.thread' NOT IN (SELECT id FROM threads)`,
  ).run([]);
  const typed = typedSince(t, threadId, 0);
  const places = placesOf(typed, wish);
  const all = rowsOf(t, threadId);
  const there = another ? undefined : sameWish(keptOf(t, threadId), places, now);
  if (there !== undefined) return { id: there, isThere: true };
  const isTaken = (p: Place): boolean => all.some(([, i]) => common(i.wish, p) > 0);
  const place = places.find((p) => !isTaken(p)) ?? places[0] ?? null;
  const from = typed.find((m) => m.id === place?.id)?.n ?? typed[0]?.n ?? 0;
  put(t, id, {
    ...{ thread: threadId, wish: place, from, at: now },
    ...{ said: {}, values: {}, open: [], asked: [], meant: [] },
  });
  return { id, isThere: false };
}
/** The one that is about these words, before one that has only a part of them. */
function sameWish(
  kept: readonly [string, Kept][],
  places: readonly Place[],
  now: number,
): string | undefined {
  if (places.length === 0) return kept.find(([, i]) => i.wish === null && now - i.at <= RESTS_MS)?.[0];
  const [best] = kept
    .flatMap(([id, { wish }]) =>
      places.map((p) => {
        const both = common(wish, p);
        return { id, both, more: wish === null ? 0 : wish.end - wish.start + p.end - p.start - 2 * both };
      }),
    )
    .filter((x) => x.both > 0)
    .sort((a, b) => a.more - b.more);
  return best?.id;
}

export interface Filled extends Known {
  /** The owner did not type or answer these words here. */
  notSaid: Field[];
  /** They did, and the words are too few to say anything. */
  tooLittle: Field[];
}
/**
 * Takes what a model has read out of the talk. Code checks what it surely can: whether the owner typed or answered these
 * very words in this interview, and whether they say something. `open` takes back what was said, and so do other words of
 * the owner; a guess does not.
 */
export function fillIn(t: Tx, id: string, fields: Fields, o: In): Filled {
  const i = requireKept(t, id, o);
  const heard = heardIn(t, i);
  const others = rowsOf(t, o.threadId).flatMap(([x, { wish }]) => (x === id || wish === null ? [] : [wish]));
  /** The wish for another bot says nothing of this one, unless it is the wish for this one too. */
  const isOthers = (p: Place): boolean =>
    others.some((w) => common(w, p) > 0) && common(i.wish, p) < p.end - p.start;
  const [said, values, open] = [{ ...i.said }, { ...i.values }, new Set(i.open)];
  let meant = i.meant;
  const clear = (f: Field): void => {
    Reflect.deleteProperty(said, f);
    Reflect.deleteProperty(values, f);
    open.add(f);
    meant = meant.filter((x) => x !== f);
  };
  for (const f of FIELDS) {
    const p = said[f];
    if (p !== undefined && saidAt(heard, p) === undefined) clear(f);
  }
  const [notSaid, tooLittle]: [Field[], Field[]] = [[], []];
  for (const f of FIELDS) {
    const given = fields[f];
    if (given === undefined) continue;
    if (given.open === true) {
      clear(f);
      continue;
    }
    const words = given.said?.words ?? '';
    const places = placesOf(
      heard.filter((h) => h.about?.includes(f) ?? true),
      words,
    ).filter((p) => !isOthers(p));
    const place = places.find((p) => !isTooLittle(heard, words, p));
    if (place !== undefined) {
      const was = said[f];
      if (was === undefined || was.id !== place.id || was.start !== place.start || was.end !== place.end)
        meant = meant.filter((x) => x !== f);
      said[f] = place;
    } else if (given.said !== undefined) (places.length > 0 ? tooLittle : notSaid).push(f);
    // A guess leaves alone what was said.
    if (place === undefined && said[f] !== undefined) continue;
    // Nor do words that nobody said answer what is open.
    if (place === undefined && given.said !== undefined && open.has(f)) continue;
    open.delete(f);
    const value = given.said?.value ?? given.default;
    // Of what a bot is for there is no guess.
    if (value !== undefined && (f !== 'outcome' || place !== undefined)) values[f] = value;
  }
  const next: Kept = { ...i, said, values, open: [...open], meant, at: o.now };
  put(t, id, next);
  return { ...known(t, id, next, o.now), notSaid, tooLittle };
}

/** Refuses the seventh question, one about the space, and the second one on what the owner has said. */
export function requireMayAsk(r: Reader, id: string, about: readonly Field[], o: In): void {
  const { meant } = requireKept(r, id, o);
  const { said, open, questionsLeft } = interviewOf(r, id, o);
  const refuse = (why: string, reason: string): never => {
    throw new XinuError('policy_blocked', why, { reason, interview: id });
  };
  const DRAFT = 'Show the draft, and let the owner correct it';
  if (questionsLeft === 0)
    refuse(
      `you have asked ${MOST_ASKS} questions for this bot, and that is the most. ${DRAFT}`,
      'enough_asked',
    );
  if (about.includes('space'))
    refuse(
      `this chat is in one space, ${spaceOf(r, o.threadId)}, and the bot works there. The draft says so. Leave space out of the question`,
      'one_space',
    );
  const twice = about.filter((f) => said[f] !== undefined && meant.includes(f));
  if (twice.length === 0) return;
  const words = twice.map((f) => `${f} (“${said[f]?.words ?? ''}”)`).join(', ');
  const left = open.length === 0 ? 'Nothing is open' : `Open is only: ${open.join(', ')}`;
  refuse(
    `the owner has said this for the interview ${id}, and you have asked once whether they meant it: ${words}. ${left}. If it is wrong, fill it in with other words of theirs, or with open: true. ${DRAFT}`,
    'said_already',
  );
}
export function noteAsked(t: Tx, id: string, { card, about }: { card: string; about: Field[] }, o: In): void {
  const i = requireKept(t, id, o);
  const meant = [...new Set([...i.meant, ...about.filter((f) => i.said[f] !== undefined)])];
  put(t, id, { ...i, asked: [...i.asked, { card, about }], meant, at: o.now });
}

/** The interview that this question is of, and what it asks. */
export const askedBy = (
  r: Reader,
  card: string,
  { threadId }: Pick<In, 'threadId'>,
): { interview: string; about: Field[] } | undefined =>
  keptOf(r, threadId)
    .flatMap(([interview, { asked }]) => asked.map((a) => ({ ...a, interview })))
    .find((a) => a.card === card);

/** The owner wants this bot no more. */
export function dropInterview(t: Tx, id: string, o: In): void {
  requireKept(t, id, o);
  t.prepare('DELETE FROM meta WHERE key = ?').run([keyOf(id)]);
}
/** Refuses the bot of an interview that is not of this chat or is over, and one that nobody has said the use of. */
export function requireTold(r: Reader, id: string, o: In): Known {
  const k = interviewOf(r, id, o);
  if (k.open.includes('outcome'))
    throw new XinuError(
      'policy_blocked',
      'the owner has not said yet what this bot is for. Fill in outcome with their own words from this chat, whichever say it, or ask them',
      { reason: 'outcome_open', interview: id },
    );
  return k;
}
/** Its bot is made. Its wish says nothing of the bots that are still being worked out here. */
export function endInterview(t: Tx, id: string, o: In): void {
  const { thread, wish } = requireKept(t, id, o);
  const over: Over = { thread, wish, over: true };
  writeMeta(t, keyOf(id), over as unknown as Json, o.now);
}
