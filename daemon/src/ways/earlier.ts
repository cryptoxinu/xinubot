import type { Labels, MessageBlock, QuestionCard } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import { labelled } from '../memory/retrieve/block.ts';
import { HIDDEN, saysForgotten } from '../memory/tombstones.ts';
import { correctionsOf } from '../skills/learn/corrections.ts';
import { unionLabels } from '../store/tx.ts';
import { saidIn } from '../tasks/teach/said.ts';
import { NONE } from '../tools/labels.ts';
import { answerSigns } from './answers.ts';
import { aboutOf, areasIn, isAlike, isNamed, isTheSame } from './choose.ts';
import { type Rules, marksOf } from './known.ts';
import { type WayArea, LEARNS_FOR, TEACHES, areaOf, keyIn, keyText } from './types.ts';
import type { NameOf } from './words.ts';

/** So many of each reach a run. */
const MOST = 2;
/** So many of the newest are looked at, whoever asks: the page shows every one that a run can be given. */
const MOST_READ = 500;
/** Of a correction the last month counts: what was wrong before that has been put right, or was forgotten. */
const CORRECTED_FOR = 30 * 86_400_000;
export const isMarked = (l: Labels): boolean => l.privateSources.some((s) => /^memory:.*:sensitive$/.test(s));

export interface Asked {
  /** `asked:<card>`, by which it is removed on the page. */
  key: string;
  bot: string;
  prompt: string;
  answer: string;
  at: number;
  labels: Labels;
  /** They tapped one of the answers that the card offered. */
  isOption: boolean;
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
/** What memory knows of a text. */
export interface Discreet {
  /** Whether it speaks of something sensitive (R-292). */
  isSensitive: (r: Reader, text: string) => boolean;
  /** Whether it is for the one bot alone (R-291). One reader for many texts. */
  staysWithOne: (r: Reader) => (text: string) => boolean;
}
export const isOption = ({ options, answer }: Partial<QuestionCard>): boolean =>
  answer !== undefined && options?.includes(answer) === true;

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
  if (keys.map(keyIn).some((k) => k !== null && rules.off.has(areaOf(k)))) return false;
  if (keys.length > 0) return true;
  return ![...rules.removed].some((text) => {
    const key = keyIn(text);
    if (key === null || !areas.includes(areaOf(key))) return false;
    if (key.person === undefined) return true;
    const name = nameOf(key.person);
    return name !== null && isNamed(words, name);
  });
}

/** Which of them are asked for; without anything all, as the page shows them. */
export interface Which {
  /** Those about these words. */
  like?: ReadonlySet<string>;
  /** Those with one of these keys, whatever came after them. */
  keys?: ReadonlySet<string>;
  /** Whether the bot that asks for them may know one. */
  isFor?: (q: Asked) => boolean;
}

/**
 * The questions of bots in one space that the owner has answered, the newest first, each once. Not one with words from
 * outside, nor one whose answer holds something of the vault, nor what they have had forgotten. Only the last answer to a
 * question holds: one that may not be told lets no older one come back in its place. Which of two came last says the number
 * of the card, as the clock may have been put back.
 */
export function answeredIn(r: Reader, o: From, { like, keys, isFor }: Which = {}): Asked[] {
  const isForgotten = saysForgotten(r, o.space);
  const seen: Set<string>[] = [];
  const words = like === undefined ? null : [...like];
  const rows = r
    .prepare(
      `SELECT * FROM (
         SELECT c.rowid AS n, c.id, c.body, c.labels, c.resolved_at, h.bot, c.id IN (${HIDDEN}) AS hidden
         FROM cards c JOIN threads h ON h.id = c.thread_id
         WHERE c.kind = 'question' AND c.created_at >= ?2 AND h.space = ?1 AND h.private_to IS NULL
           AND c.created_by = 'bot' AND c.state = 'resolved' AND c.resolved_at > ?3
           AND c.resolved_by IN (SELECT id FROM devices WHERE ${TEACHES})
         ORDER BY c.created_at DESC LIMIT ${MOST_READ}) q
       WHERE ?4 IS NULL OR q.body ->> '$.prompt' GLOB '*[^ -~]*'
         OR EXISTS (SELECT 1 FROM json_each(?4) w WHERE instr(lower(q.body ->> '$.prompt'), w.value) > 0)`,
    )
    .all([
      ...[o.space, o.now - LEARNS_FOR, Math.max(o.rules.from, 0)],
      words === null ? null : JSON.stringify(words),
    ])
    .toSorted((a, b) => Number(b['n']) - Number(a['n']));
  const found: Asked[] = [];
  for (const c of rows) {
    const body = JSON.parse(String(c['body'])) as Partial<QuestionCard>;
    const labels = JSON.parse(String(c['labels'])) as Labels;
    const { prompt, answer, options } = body;
    if (typeof prompt !== 'string' || typeof answer !== 'string') continue;
    const [id, at] = [String(c['id']), Number(c['resolved_at'])];
    const key = `${ASKED}${id}`;
    const about = aboutOf(prompt);
    if ((like !== undefined && !isAlike(like, about)) || keys?.has(key) === false) continue;
    if (seen.some((x) => x.size > 0 && isTheSame(x, about))) continue;
    seen.push(about);
    const said = `${prompt}\n${answer}`;
    if (c['hidden'] === 1 || labels.untrusted || body.answerRanges !== undefined || isForgotten(said))
      continue;
    const asked = {
      ...{ key, bot: String(c['bot']), prompt, answer, at, labels },
      isOption: isOption(body),
    };
    if (isFor?.(asked) === false) continue;
    if (o.rules.off.size > 0 || o.rules.removed.size > 0) {
      const signs = answerSigns(
        { prompt, answer, ...(options === undefined ? {} : { options }) },
        { at, ref: id },
      );
      if (!isOpen(o, said, [...new Set(signs.map((s) => keyText(s.key)))])) continue;
    }
    found.push(asked);
    // A run needs only the first two usable answers. The page and a request for reasons need every match.
    if (like !== undefined && found.length === MOST) break;
  }
  return found;
}

/** What they put right in the chats of a bot in the last month, the newest first. `like`: about these. */
export function correctedIn(r: Reader, o: From, bot: string, like?: ReadonlySet<string>): Corrected[] {
  const since = Math.max(o.now - CORRECTED_FOR, o.rules.from + 1);
  const found = correctionsOf(r, bot, o.space, since, like).filter(
    (c) => like === undefined || isAlike(like, c.about),
  );
  if (found.length === 0) return [];
  const isForgotten = saysForgotten(r, o.space);
  const message = r.prepare(
    `SELECT blocks FROM messages WHERE id = ? AND id NOT IN (${HIDDEN})
       AND device_id IN (SELECT id FROM devices WHERE ${TEACHES})`,
  );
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

/**
 * The labels of all of it: those that each card has, and that these are the owner's own words about themselves. No standing
 * order covers that these go to somebody else, so there the owner is asked (R-023).
 */
const together = (
  { space }: From,
  asked: readonly Asked[],
  texts: readonly (Asked | Corrected)[],
  is: (x: Asked | Corrected) => boolean,
): Labels => {
  if (texts.length === 0) return NONE;
  const own: Labels = { ...NONE, private: true, privateSources: [`memory:${space}:owner`] };
  return texts.reduce(
    (l, x) => labelled(l, space, is(x)),
    asked.reduce((l, q) => unionLabels(l, q.labels), own),
  );
};

/**
 * What was asked and put right before about the same thing, as far as this bot may know it. The other bots of the space
 * know an answer only when it is a button of its card that says nothing sensitive, or when the reading found their own words
 * everyday (R-696). What they said for one bot alone stays there whatever else speaks for it, and so does a correction.
 */
export function earlierOf(
  r: Reader,
  o: From & Discreet & { bot: string } & ({ words: string } | { keys: readonly string[] }),
): Earlier {
  const like = 'words' in o ? aboutOf(o.words) : undefined;
  if (o.rules.off.has('asking') || like?.size === 0) return NOTHING;
  const keys = 'keys' in o ? new Set(o.keys) : undefined;
  if (keys?.size === 0) return NOTHING;
  const most = keys?.size ?? MOST;
  const stays = o.staysWithOne(r);
  const everyday = marksOf(r, o.space, 'everyday');
  const isSecret = (x: Asked | Corrected): boolean =>
    'prompt' in x ? isMarked(x.labels) || stays(`${x.prompt}\n${x.answer}`) : stays(x.text);
  const speaks = (x: Asked | Corrected): boolean =>
    o.isSensitive(r, 'prompt' in x ? `${x.prompt}\n${x.answer}` : x.text);
  const isFor = (q: Asked): boolean =>
    !o.rules.removed.has(q.key) &&
    (q.bot === o.bot || (!isSecret(q) && (q.isOption ? !speaks(q) : everyday.has(q.key))));
  const which = { ...(like === undefined ? {} : { like }), ...(keys === undefined ? {} : { keys }) };
  const asked = answeredIn(r, o, { ...which, isFor });
  const corrected = correctedIn(r, o, o.bot, like)
    .filter((c) => keys?.has(c.key) !== false)
    .filter((c) => !o.rules.removed.has(c.key))
    .slice(0, most);
  const isSensitive = (x: Asked | Corrected): boolean => isSecret(x) || speaks(x);
  return { asked, corrected, labels: together(o, asked, [...asked, ...corrected], isSensitive) };
}
