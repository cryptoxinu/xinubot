import type { Json, MessageBlock, QuestionCard } from '@xinu/proto';
import type { Reader } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import { readMeta, writeMeta } from '../../gateway/meta.ts';
import { ownWords } from '../../memory/pass/own-words.ts';
import type { Tx } from '../../store/index.ts';

/** What a bot has to be known by before it is drafted (rule 23). */
export const FIELDS = ['outcome', 'space', 'people', 'tools', 'never', 'unasked'] as const;
export type Field = (typeof FIELDS)[number];
/** What holds where the owner has said nothing (rule 36). Nobody can guess what a bot is for. */
const DEFAULTS: Record<Exclude<Field, 'outcome'>, string> = {
  space: 'the space of this chat',
  people: 'it writes to nobody but you',
  tools: 'the fewest that the job names',
  never: 'it sends nothing without asking',
  unasked: 'it does nothing by itself',
};
/** Six is the most that the owner is asked before they see a draft (rules 23 and 36). */
export const MOST_ASKS = 6;
/** After so long without a word it is laid aside, with all that was said. */
const RESTS_MS = 7 * 86_400_000;

/** Where words of the owner stand: in a message, or in the answer on a card. */
interface Place {
  id: string;
  start: number;
  end: number;
}
/**
 * The making of one bot, from the wish until that bot is made or the wish is dropped. It holds places and no words, so
 * what the owner has forgotten is gone from here too.
 */
interface Kept {
  thread: string;
  wish: Place | null;
  /** The number of the message with the wish: what was typed before it says nothing of this bot. */
  from: number;
  said: Partial<Record<Field, Place>>;
  /** What the bot would rather ask than take as it is by default. */
  open: Field[];
  /** The cards of its questions, one for each turn. */
  asked: string[];
  /** When it was worked on last. */
  at: number;
}
/** What a model says of one field. `words`: those of the owner, as they stand there. */
export interface Given {
  said?: { value: string; words: string };
  default?: string;
  open?: boolean;
}
export type Fields = Partial<Record<Field, Given>>;
export interface Known {
  interview: string;
  wish?: string;
  /** In the words of the owner. */
  said: Partial<Record<Field, string>>;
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

function keptOf(r: Reader, threadId: string): [string, Kept][] {
  return r
    .prepare(
      `SELECT substr(key, 15) AS id, value FROM meta WHERE key GLOB 'bot_interview:*' AND value ->> '$.thread' = ?
       ORDER BY key`,
    )
    .all([threadId])
    .map((x) => [String(x['id']), JSON.parse(String(x['value'])) as Kept]);
}
function requireKept(r: Reader, id: string, { threadId }: Pick<In, 'threadId'>): Kept {
  const i = readMeta<Json>(r, keyOf(id), null) as unknown as Kept | null;
  if (i?.thread !== threadId)
    throw new XinuError('not_found', 'this chat has no such interview', { field: 'interview' });
  return i;
}

/** A phone or Mac of the owner. A command line is a program, and says nothing for them. */
const OWNERS = "d.kind IN ('phone', 'mac') AND d.is_owners = 1";
/** What the owner typed or spoke from this message on, by its id, the newest first. */
const typedSince = (r: Reader, threadId: string, from: number): { id: string; n: number; text: string }[] =>
  r
    .prepare(
      `SELECT m.id, m.n, m.blocks FROM messages m JOIN devices d ON d.id = m.device_id AND ${OWNERS}
       WHERE m.thread_id = ? AND m.n >= ? AND m.role = 'owner' AND m.origin = 'owner' ORDER BY m.n DESC`,
    )
    .all([threadId, from])
    .map((m) => ({
      ...{ id: String(m['id']), n: Number(m['n']) },
      text: ownWords(JSON.parse(String(m['blocks'])) as MessageBlock[]),
    }));
/** All words of the owner in this interview, by where they stand: also their answers to its own questions, and to no other. */
function heardIn(r: Reader, i: Kept): Map<string, string> {
  const answers = r
    .prepare(
      `SELECT c.id, c.body FROM cards c JOIN devices d ON d.id = c.resolved_by AND ${OWNERS}
       WHERE c.id IN (SELECT value FROM json_each(?)) AND c.state = 'resolved' ORDER BY c.rowid DESC`,
    )
    .all([JSON.stringify(i.asked)])
    .map((c): [string, string] => {
      const { answer = '', answerRanges: ranges = [] } = JSON.parse(String(c['body'])) as QuestionCard;
      return [String(c['id']), ownWords([{ type: 'text', text: answer, inputKind: 'typed', ranges }])];
    });
  return new Map([...answers, ...typedSince(r, i.thread, i.from).map((m) => [m.id, m.text] as const)]);
}

/** Where these very words stand, whatever the spaces between them. The wish for another bot is none for this one. */
function placeOf(
  heard: ReadonlyMap<string, string>,
  words: string,
  but: readonly Place[] = [],
): Place | null {
  const parts = words
    .trim()
    .split(/\s+/)
    .map((w) => RegExp.escape(w));
  if (parts.join('') === '') return null;
  const quote = new RegExp(`(?<![\\p{L}\\p{N}])${parts.join('\\s+')}(?![\\p{L}\\p{N}])`, 'giu');
  for (const [id, text] of heard)
    for (const m of text.matchAll(quote)) {
      const [start, end] = [m.index, m.index + m[0].length];
      if (!but.some((p) => p.id === id && start < p.end && p.start < end)) return { id, start, end };
    }
  return null;
}
const wordsAt = (heard: ReadonlyMap<string, string>, p: Place | null | undefined): string | undefined => {
  if (p === null || p === undefined) return undefined;
  const words = heard.get(p.id)?.slice(p.start, p.end).trim();
  return words === '' ? undefined : words;
};

function known(r: Reader, id: string, i: Kept, now: number, own: Partial<Record<Field, string>> = {}): Known {
  const heard = heardIn(r, i);
  const wish = wordsAt(heard, i.wish);
  const k: Known = {
    ...{ interview: id, ...(wish === undefined ? {} : { wish }) },
    ...{ said: {}, defaults: {}, open: [] },
    questionsLeft: Math.max(0, MOST_ASKS - i.asked.length),
    ...(now - i.at > RESTS_MS ? { laidAside: true } : {}),
  };
  for (const f of FIELDS) {
    const words = wordsAt(heard, i.said[f]);
    if (words !== undefined) k.said[f] = words;
    else if (f === 'outcome' || i.open.includes(f)) k.open.push(f);
    else k.defaults[f] = own[f] ?? DEFAULTS[f];
  }
  return k;
}

/** Those of this chat that are not over, with what was said for each. */
export const interviewsIn = (r: Reader, { threadId, now }: In): Known[] =>
  keptOf(r, threadId).map(([id, i]) => known(r, id, i, now));

/** Begins the interview on one wish. `id` is new. The words of the wish are looked for in what the owner typed here. */
export function beginInterview(t: Tx, id: string, wish: string, { threadId, now }: In): void {
  t.prepare(
    `DELETE FROM meta WHERE key GLOB 'bot_interview:*' AND value ->> '$.thread' NOT IN (SELECT id FROM threads)`,
  ).run([]);
  const typed = typedSince(t, threadId, 0);
  const place = placeOf(new Map(typed.map((m) => [m.id, m.text])), wish);
  const from = typed.find((m) => m.id === place?.id)?.n ?? typed[0]?.n ?? 0;
  put(t, id, { thread: threadId, wish: place, from, said: {}, open: [], asked: [], at: now });
}

/**
 * Takes what a model has read out of the talk. Code checks what it surely can: whether the owner typed or answered these
 * very words in this interview. What does not stand there is never `said`; `notSaid` names it. What the owner has said
 * stays until other words of theirs take its place.
 */
export function fillIn(t: Tx, id: string, fields: Fields, o: In): Known & { notSaid: Field[] } {
  const i = requireKept(t, id, o);
  const heard = heardIn(t, i);
  const others = keptOf(t, o.threadId).flatMap(([x, { wish }]) => (x === id || wish === null ? [] : [wish]));
  const said = { ...i.said };
  const open = new Set(i.open);
  const own: Partial<Record<Field, string>> = {};
  const notSaid: Field[] = [];
  for (const f of FIELDS) {
    const given = fields[f];
    if (given === undefined) continue;
    const place = given.said === undefined ? null : placeOf(heard, given.said.words, others);
    if (place !== null) said[f] = place;
    else if (given.said !== undefined) notSaid.push(f);
    if (given.open === true) open.add(f);
    else open.delete(f);
    const value = given.said?.value ?? given.default;
    if (value !== undefined) own[f] = value;
  }
  const next = { ...i, said, open: [...open], at: o.now };
  put(t, id, next);
  return { ...known(t, id, next, o.now, own), notSaid };
}

/** Refuses a question for what the owner has said, and the seventh one. */
export function requireMayAsk(
  { said, open, questionsLeft, interview }: Known,
  about: readonly Field[],
): void {
  const refuse = (why: string, reason: string): never => {
    throw new XinuError('policy_blocked', `${why}. Show the draft, and let the owner correct it`, {
      ...{ reason, interview },
    });
  };
  if (questionsLeft === 0)
    refuse(`you have asked ${MOST_ASKS} questions for this bot, and that is the most`, 'enough_asked');
  const twice = about.filter((f) => said[f] !== undefined);
  if (twice.length === 0) return;
  const words = twice.map((f) => `${f} (“${said[f] ?? ''}”)`).join(', ');
  const left = open.length === 0 ? 'Nothing is open' : `Open is only: ${open.join(', ')}`;
  refuse(`the owner has said this for the interview ${interview}: ${words}. ${left}`, 'said_already');
}
export function noteAsked(t: Tx, id: string, cardId: string, o: In): void {
  const i = requireKept(t, id, o);
  put(t, id, { ...i, asked: [...i.asked, cardId], at: o.now });
}

/** The owner wants this bot no more. */
export function dropInterview(t: Tx, id: string, o: In): void {
  requireKept(t, id, o);
  t.prepare('DELETE FROM meta WHERE key = ?').run([keyOf(id)]);
}
/** Its bot is made. Without its id it is the only one that this chat was at work on. */
export function endInterview(t: Tx, id: string | undefined, { threadId, now }: In): void {
  const all = keptOf(t, threadId);
  const live = all.filter(([, i]) => now - i.at <= RESTS_MS);
  const over =
    id === undefined ? (live.length === 1 ? live[0]?.[0] : undefined) : all.find(([x]) => x === id)?.[0];
  if (over !== undefined) t.prepare('DELETE FROM meta WHERE key = ?').run([keyOf(over)]);
}
