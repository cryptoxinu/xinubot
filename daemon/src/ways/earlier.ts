import type { Labels, MessageBlock, QuestionCard } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import { IN_HAND } from '../gateway/owner-act.ts';
import { labelled } from '../memory/retrieve/block.ts';
import { HIDDEN, saysForgotten } from '../memory/tombstones.ts';
import { correctionsOf } from '../skills/learn/corrections.ts';
import { unionLabels } from '../store/tx.ts';
import { saidIn } from '../tasks/teach/said.ts';
import { NONE } from '../tools/labels.ts';
import { answerSigns } from './answers.ts';
import { aboutOf, areasIn, isAlike, isNamed, isTheSame } from './choose.ts';
import type { Rules } from './known.ts';
import { type WayArea, LEARNS_FOR, areaOf, keyIn, keyText } from './types.ts';
import type { NameOf } from './words.ts';

/** So many of each reach a run. */
const MOST = 2;
/** So many of the newest are looked at. The page shows every one of them. */
const MOST_READ = 200;
/** Of a correction the last month counts: what was wrong before that has been put right, or was forgotten. */
const CORRECTED_FOR = 30 * 86_400_000;
const isMarked = (l: Labels): boolean => l.privateSources.some((s) => /^memory:.*:sensitive$/.test(s));

export interface Asked {
  /** `asked:<card>`, by which it is removed on the page. */
  key: string;
  bot: string;
  prompt: string;
  answer: string;
  at: number;
  labels: Labels;
}
export interface Corrected {
  /** `put:<message>`. */
  key: string;
  bot: string;
  text: string;
  at: number;
}
export interface Earlier {
  asked: Asked[];
  corrected: Corrected[];
  /** Of all of them together, as they go with whatever holds their words. */
  labels: Labels;
}
export const NOTHING: Earlier = { asked: [], corrected: [], labels: NONE };
/** Whether a text says something that only the bot that was told may know (R-292). */
export type IsSensitive = (r: Reader, text: string) => boolean;

export interface From {
  space: string;
  now: number;
  rules: Rules;
  nameOf: NameOf;
}
const ASKED = 'asked:';
const PUT_RIGHT = 'put:';
export const isEarlier = (key: string): boolean => key.startsWith(ASKED) || key.startsWith(PUT_RIGHT);

/**
 * Whether the page still lets this be used: nothing of an area that is off, nor what shows a way that was removed. Of
 * words that code cannot read as one way, the area of a removed one is enough.
 */
function isOpen({ rules, nameOf }: From, words: string, keys: readonly string[]): boolean {
  const areas: WayArea[] = areasIn(words).filter((a) => a !== 'asking');
  if ([...areas, 'asking' as const].some((a) => rules.off.has(a))) return false;
  if (keys.some((k) => rules.removed.has(k))) return false;
  if (keys.length > 0) return true;
  return ![...rules.removed].some((text) => {
    const key = keyIn(text);
    if (key === null || !areas.includes(areaOf(key))) return false;
    if (key.person === undefined) return true;
    const name = nameOf(key.person);
    return name !== null && isNamed(words, name);
  });
}

/**
 * The questions of bots in one space that the owner has answered, the newest first, each once. Not one with words from
 * outside, nor one whose answer holds something of the vault, nor what they have had forgotten.
 */
export function answeredIn(r: Reader, o: From, isMeant: (about: Set<string>, q: Asked) => boolean): Asked[] {
  const isForgotten = saysForgotten(r, o.space);
  const seen: Set<string>[] = [];
  return (
    r
      .prepare(
        `SELECT c.rowid AS n, c.id, c.body, c.labels, c.resolved_at, h.bot FROM cards c JOIN threads h ON h.id = c.thread_id
       WHERE c.kind = 'question' AND c.created_at >= ?2 AND h.space = ?1 AND h.private_to IS NULL
         AND c.created_by = 'bot' AND c.state = 'resolved' AND c.resolved_at > ?3
         AND c.resolved_by IN (SELECT id FROM devices WHERE ${IN_HAND}) AND c.id NOT IN (${HIDDEN})
       ORDER BY c.created_at DESC LIMIT ${MOST_READ}`,
      )
      .all([o.space, o.now - LEARNS_FOR, Math.max(o.rules.from, 0)])
      // Which of two came last says the number: the clock may have been put back.
      .toSorted((a, b) => Number(b['n']) - Number(a['n']))
      .flatMap((c): Asked[] => {
        const body = JSON.parse(String(c['body'])) as Partial<QuestionCard>;
        const labels = JSON.parse(String(c['labels'])) as Labels;
        const { prompt, answer, options } = body;
        if (labels.untrusted || typeof prompt !== 'string' || typeof answer !== 'string') return [];
        if (body.answerRanges !== undefined) return [];
        const [id, at] = [String(c['id']), Number(c['resolved_at'])];
        const asked = { key: `${ASKED}${id}`, bot: String(c['bot']), prompt, answer, at, labels };
        const about = aboutOf(prompt);
        if (!isMeant(about, asked)) return [];
        const words = `${prompt}\n${answer}`;
        if (isForgotten(words)) return [];
        // Only the last answer to a question holds, also where that one was removed.
        if (seen.some((x) => x.size > 0 && isTheSame(x, about))) return [];
        seen.push(about);
        const signs = answerSigns(
          { prompt, answer, ...(options === undefined ? {} : { options }) },
          { at, ref: id },
        );
        return isOpen(o, words, [...new Set(signs.map((s) => keyText(s.key)))]) ? [asked] : [];
      })
  );
}

/** What they put right in the chats of a bot in the last month, the newest first. `like`: about these. */
export function correctedIn(r: Reader, o: From, bot: string, like?: ReadonlySet<string>): Corrected[] {
  const since = Math.max(o.now - CORRECTED_FOR, o.rules.from + 1);
  const found = correctionsOf(r, bot, o.space, since, like).filter(
    (c) => like === undefined || isAlike(like, c.about),
  );
  if (found.length === 0) return [];
  const isForgotten = saysForgotten(r, o.space);
  const message = r.prepare(`SELECT blocks FROM messages WHERE id = ? AND id NOT IN (${HIDDEN})`);
  return found
    .toReversed()
    .slice(0, MOST_READ)
    .flatMap((c) => {
      const blocks = message.get([c.messageId])?.['blocks'];
      const { words } = saidIn(c.messageId, JSON.parse(String(blocks ?? '[]')) as MessageBlock[]);
      if (words.trim() === '' || isForgotten(words) || !isOpen(o, words, [])) return [];
      return [{ key: `${PUT_RIGHT}${c.messageId}`, bot, text: words, at: c.at }];
    });
}

const isIn =
  ({ rules }: From) =>
  (x: { key: string }): boolean =>
    !rules.removed.has(x.key);
/** The labels of all of it: those that each card has, and that a sensitive one is one. */
const together = (
  o: From,
  asked: readonly Asked[],
  texts: readonly (Asked | Corrected)[],
  is: (x: Asked | Corrected) => boolean,
): Labels =>
  texts.reduce(
    (l, x) => labelled(l, o.space, is(x)),
    asked.reduce((l, q) => unionLabels(l, q.labels), NONE),
  );

/**
 * What was asked and put right before about the same thing, as far as this bot may know it. What one bot was told all
 * bots of the space know; what is sensitive stays with the one that was told (R-292), and so does a correction.
 */
export function earlierOf(
  r: Reader,
  o: From & { bot: string; isSensitive: IsSensitive } & ({ words: string } | { keys: readonly string[] }),
): Earlier {
  const like = 'words' in o ? aboutOf(o.words) : null;
  if (o.rules.off.has('asking') || like?.size === 0) return NOTHING;
  const keys = new Set('keys' in o ? o.keys : []);
  if (like === null && keys.size === 0) return NOTHING;
  const most = like === null ? keys.size : MOST;
  const isSensitive = (x: Asked | Corrected): boolean =>
    'prompt' in x
      ? isMarked(x.labels) || o.isSensitive(r, `${x.prompt}\n${x.answer}`)
      : o.isSensitive(r, x.text);
  const asked = answeredIn(
    r,
    o,
    (about, q) =>
      (like === null ? keys.has(q.key) : isAlike(like, about)) && (q.bot === o.bot || !isSensitive(q)),
  )
    .filter(isIn(o))
    .slice(0, most);
  const corrected = correctedIn(r, o, o.bot, like ?? undefined)
    .filter((c) => (like === null ? keys.has(c.key) : true))
    .filter(isIn(o))
    .slice(0, most);
  return { asked, corrected, labels: together(o, asked, [...asked, ...corrected], isSensitive) };
}
