import type { Labels, QuestionCard } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import type { CardAnswer } from '../memory/pass/on-cards.ts';
import { HIDDEN, saysForgotten } from '../memory/tombstones.ts';
import type { Tx } from '../store/index.ts';
import { isMarked, isOption } from './earlier.ts';
import { mark, rulesOf } from './known.ts';
import { LEARNS_FOR, TEACHES } from './types.ts';

/** An answer that no reading came to in this time stays with its bot. */
const WITHIN = 7 * 86_400_000;
/** So many go beside the owner's words in one request, and none that is long. */
const MOST = 5;
const MOST_CHARS = 600;

/**
 * The answers in the owner's own words in one chat that nobody has read yet, the newest first. Without those that stay with
 * their bot whatever a reading says: these are not even asked about.
 */
export function dueAnswers(
  r: Reader,
  o: { threadId: string; now: number; staysWithOne: (said: string) => boolean },
): CardAnswer[] {
  const chat = r.prepare('SELECT space FROM threads WHERE id = ? AND private_to IS NULL').get([o.threadId]);
  if (chat === undefined) return [];
  const space = String(chat['space']);
  const { off, from } = rulesOf(r, space);
  if (off.has('asking')) return [];
  const rows = r
    .prepare(
      `SELECT c.id, c.body, c.labels FROM cards c
       WHERE c.thread_id = ?1 AND c.kind = 'question' AND c.created_by = 'bot' AND c.state = 'resolved'
         AND c.resolved_at > ?2 AND c.resolved_by IN (SELECT id FROM devices WHERE ${TEACHES})
         AND c.id NOT IN (${HIDDEN}) AND NOT EXISTS (SELECT 1 FROM way_marks m
           WHERE m.space = ?3 AND m.key = 'asked:' || c.id AND m.state IN ('everyday', 'own'))
       ORDER BY c.rowid DESC LIMIT 20`,
    )
    .all([o.threadId, Math.max(from, o.now - Math.min(WITHIN, LEARNS_FOR)), space]);
  if (rows.length === 0) return [];
  const isForgotten = saysForgotten(r, space);
  return rows
    .flatMap((c): CardAnswer[] => {
      const body = JSON.parse(String(c['body'])) as Partial<QuestionCard>;
      const labels = JSON.parse(String(c['labels'])) as Labels;
      const { prompt, answer } = body;
      if (typeof prompt !== 'string' || typeof answer !== 'string' || isOption(body)) return [];
      if (labels.untrusted || isMarked(labels) || body.answerRanges !== undefined) return [];
      const words = `${prompt}\n${answer}`;
      if (words.length > MOST_CHARS || isForgotten(words) || o.staysWithOne(words)) return [];
      return [{ id: String(c['id']), prompt, answer, labels }];
    })
    .slice(0, MOST);
}

/** What the reading said of them. Whatever it left open stays with its bot, and is not asked about a second time. */
export function keepRead(
  t: Tx,
  answers: readonly CardAnswer[],
  everyday: ReadonlySet<string>,
  now: number,
): void {
  const spaceOf = t.prepare(
    'SELECT h.space FROM cards c JOIN threads h ON h.id = c.thread_id WHERE c.id = ?',
  );
  for (const { id } of answers) {
    const space = spaceOf.get([id])?.['space'];
    if (typeof space === 'string')
      mark(t, { space, key: `asked:${id}`, state: everyday.has(id) ? 'everyday' : 'own' }, now);
  }
}
