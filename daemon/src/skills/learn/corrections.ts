import type { MessageBlock } from '@xinu/proto';
import type { Reader } from '../../engine/rows.ts';
import { FOR_ONE_ELSE } from '../../engine/unheard.ts';
import { THEIR_MESSAGE } from '../../memory/pass/own-messages.ts';
import { isStop, wordsOf } from '../../memory/retrieve/stems.ts';
import { sentencesIn } from '../../tasks/route/read.ts';
import { saidIn } from '../../tasks/teach/said.ts';

/** A sentence of the owner that says the bot did it wrong, and that no part of the daemon has written down since. */
export interface Correction {
  messageId: string;
  threadId: string;
  at: number;
  /** What it is about: its words without those that everybody uses. They leave this module only as a digest. */
  about: ReadonlySet<string>;
}

const word = (inside: string): string => `(?<![\\p{L}\\p{N}])(?:${inside})(?![\\p{L}\\p{N}])`;
/** How a correction begins. */
const STARTS = new RegExp(
  `^\\s*(?:${[
    ...['no', 'nope', 'wrong', 'not again', 'nein', 'falsch', 'non', 'mal', 'incorrecto', 'faux'],
    ...['not (?:like )?(?:that|this|so)', 'nicht so', 'así no', 'pas comme ça'],
  ].join('|')})(?=[\\s,.!:;]|$)`,
  'iu',
);
/** What only somebody says who is not content with what was done. */
const SAYS = new RegExp(
  [
    word("that(?:'s| is| was) (?:not (?:right|what|how|it)|wrong|incorrect)"),
    word('i (?:said|told you|asked you|asked for|meant)'),
    word("you (?:forgot|missed|left out|ignored|should(?:n't| not)? have|were supposed|didn't|did not)"),
    word('(?:how|as) (?:often|many times)|why (?:did|do|are|have) you'),
    word('stop [\\p{L}]+ing|not again|once again|yet again'),
    word('(?:way |much )?too (?:long|short|many|much|formal|casual|detailed|vague)'),
    word('ich (?:sagte|habe gesagt|meinte)|du hast .{1,40} vergessen|schon wieder|zu (?:lang|kurz|viel)'),
    word('te dije|olvidaste|otra vez no|demasiado|je t.ai dit|tu as oublié|trop (?:long|court)'),
  ].join('|'),
  'iu',
);
export const isCorrection = (sentence: string): boolean => STARTS.test(sentence) || SAYS.test(sentence);

/** They say that something is wrong, and not what. */
const EMPTY = new Set(
  `again already always asked did didn don done forgot forget ignored instead just left long meant missed much never nope
  please right said short should shouldn stop supposed told too wrong want wanted yet falsch nein nicht zu
  schon wieder non mal`.split(/\s+/),
);
const LEAST_CHARS = 3;
/** The words of a sentence that say what it is about, each without a common ending. */
export const aboutOf = (sentence: string): Set<string> =>
  new Set(
    wordsOf(sentence)
      .filter((w) => w.length >= LEAST_CHARS && !isStop(w) && !EMPTY.has(w))
      .map((w) => (w.length > 4 ? w.replace(/(?:ies|es|s|ing|ed)$/u, '') : w)),
  );

/** Two are about the same when they share two words, or one that is at least half of what the shorter one says. */
export function isAlike(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  const shared = [...a].filter((w) => b.has(w)).length;
  return shared >= 2 || (shared === 1 && Math.min(a.size, b.size) <= 2);
}

/**
 * The corrections of the owner in the chats of a bot in one space since then, the oldest first: typed or spoken on a
 * phone or Mac that is theirs, right after the bot had worked. One that taught something, that a question on a card is
 * about, or that led to a change of the files is no finding any more (R-382, point 2), and neither is one that was for one
 * model alone which never answered it (R-736). `like`: only messages in which one
 * of these words stands, as the index knows without reading each of them.
 */
export function correctionsOf(
  r: Reader,
  bot: string,
  space: string,
  since: number,
  like?: ReadonlySet<string>,
): Correction[] {
  const words = like === undefined ? null : [...like].map((w) => `"${w}"*`).join(' OR ');
  if (words === '') return [];
  const rows = r
    .prepare(
      `SELECT m.n, m.id, m.thread_id, m.created_at, m.blocks FROM messages m
         JOIN threads h ON h.id = m.thread_id JOIN devices d ON d.id = m.device_id
       WHERE h.bot = ?1 AND h.space = ?2 AND h.private_to IS NULL AND m.created_at >= ?3
         AND ${THEIR_MESSAGE} AND NOT ${FOR_ONE_ELSE}
         AND EXISTS (SELECT 1 FROM messages b WHERE b.thread_id = m.thread_id AND b.role = 'bot' AND b.n < m.n)
         AND NOT EXISTS (SELECT 1 FROM home_changes c WHERE c.run_id = m.run_id AND c.actor LIKE 'owner%')
         ${words === null ? '' : 'AND m.n IN (SELECT rowid FROM messages_fts WHERE messages_fts MATCH ?4)'}
       ORDER BY m.n`,
    )
    .all([bot, space, since, ...(words === null ? [] : [words])]);
  const taught = r.prepare(
    "SELECT from_at, to_at FROM taught WHERE message_id = ? AND state IN ('open', 'asked', 'done')",
  );
  // A common word can match the whole history. Look for the bot only in conversations with a correction,
  // once per conversation, even when the bot has never spoken there.
  const first = r.prepare("SELECT min(n) AS n FROM messages WHERE thread_id = ? AND role = 'bot'");
  const firstByThread = new Map<string, number>();
  return rows.flatMap((m) => {
    const messageId = String(m['id']);
    const { words } = saidIn(messageId, JSON.parse(String(m['blocks'])) as MessageBlock[]);
    const places = taught.all([messageId]);
    const open = sentencesIn(words).filter(
      (s) => !places.some((p) => Number(p['from_at']) < s.end && s.start < Number(p['to_at'])),
    );
    const said = open.map((s) => words.slice(s.start, s.end));
    if (!said.some(isCorrection)) return [];
    const threadId = String(m['thread_id']);
    let before = firstByThread.get(threadId);
    if (before === undefined) {
      before = Number(first.get([threadId])?.['n'] ?? Infinity);
      firstByThread.set(threadId, before);
    }
    if (Number(m['n']) <= before) return [];
    return [
      {
        ...{ messageId, threadId, at: Number(m['created_at']) },
        // "No." alone says nothing, and the sentence after it says it.
        about: aboutOf(said.join(' ')),
      },
    ];
  });
}

/** Those that are about the same, in groups of two and more. */
export function groupsOf(all: readonly Correction[]): Correction[][] {
  const groups: Correction[][] = [];
  for (const c of all) {
    if (c.about.size === 0) continue;
    const at = groups.find((g) => g.some((x) => isAlike(x.about, c.about)));
    if (at === undefined) groups.push([c]);
    else at.push(c);
  }
  return groups.filter((g) => g.length > 1);
}
