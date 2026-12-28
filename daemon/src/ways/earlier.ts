import type { Labels, MessageBlock, QuestionCard } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import { IN_HAND } from '../gateway/owner-act.ts';
import { correctionsOf } from '../skills/learn/corrections.ts';
import { saidIn } from '../tasks/teach/said.ts';
import { aboutOf, isAlike } from './choose.ts';
import { LEARNS_FOR } from './types.ts';

const MOST = 2;
const MOST_READ = 400;
/** Of a correction the last month counts: what was wrong before that has been put right, or was forgotten. */
const CORRECTED_FOR = 30 * 86_400_000;

export interface Asked {
  cardId: string;
  prompt: string;
  answer: string;
  at: number;
}
/**
 * The questions of bots in one space that the owner has answered, the newest first. Not one with words from outside, nor
 * one whose answer holds something of the vault.
 */
export const answeredIn = (r: Reader, space: string, since: number): Asked[] =>
  r
    .prepare(
      `SELECT c.id, c.body, c.labels, c.resolved_at FROM cards c JOIN threads h ON h.id = c.thread_id
       WHERE c.kind = 'question' AND c.created_at >= ?2 AND h.space = ?1 AND h.private_to IS NULL
         AND c.created_by = 'bot' AND c.state = 'resolved'
         AND c.resolved_by IN (SELECT id FROM devices WHERE ${IN_HAND})
       ORDER BY c.created_at DESC LIMIT ${MOST_READ}`,
    )
    .all([space, since])
    .flatMap((c): Asked[] => {
      const body = JSON.parse(String(c['body'])) as Partial<QuestionCard>;
      const { untrusted } = JSON.parse(String(c['labels'])) as Labels;
      const { prompt, answer } = body;
      if (untrusted || typeof prompt !== 'string' || typeof answer !== 'string') return [];
      if (body.answerRanges !== undefined) return [];
      return [{ cardId: String(c['id']), prompt, answer, at: Number(c['resolved_at']) }];
    });

export interface Earlier {
  asked: Asked[];
  corrected: { messageId: string; text: string; at: number }[];
}
/** What was asked and put right before about the same thing. */
export function earlierOf(r: Reader, o: { words: string; space: string; bot: string; now: number }): Earlier {
  const about = aboutOf(o.words);
  if (about.size === 0) return { asked: [], corrected: [] };
  const asked = answeredIn(r, o.space, o.now - LEARNS_FOR)
    .filter((q) => isAlike(about, aboutOf(q.prompt)))
    .slice(0, MOST);
  const corrected = correctionsOf(r, o.bot, o.space, o.now - CORRECTED_FOR)
    .filter((c) => isAlike(about, c.about))
    .slice(-MOST)
    .flatMap((c) => {
      const blocks = r.prepare('SELECT blocks FROM messages WHERE id = ?').get([c.messageId])?.['blocks'];
      const { words } = saidIn(c.messageId, JSON.parse(String(blocks ?? '[]')) as MessageBlock[]);
      return words.trim() === '' ? [] : [{ messageId: c.messageId, text: words, at: c.at }];
    });
  return { asked, corrected };
}
