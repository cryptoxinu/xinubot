import type { QuestionCard, WayWeek } from '@xinu/proto';
import { dayAfter, dayIn, midnightOf } from '../connectors/calendar/time.ts';
import type { Reader } from '../engine/rows.ts';
import { IN_HAND } from '../gateway/owner-act.ts';
import { aboutOf, isSameQuestion } from './choose.ts';
import { LEARNS_FOR } from './types.ts';

const WEEKS = 8;
const THEIRS = `(SELECT id FROM devices WHERE ${IN_HAND})`;

/**
 * What came of the work of the bots in each of the last weeks, the oldest first: how many drafts went out as they were
 * written, how many suggestions were taken, and how often a question came that the owner had answered before.
 */
export function weeksOf(r: Reader, o: { space: string; now: number; zone: string }): WayWeek[] {
  const today = Temporal.PlainDate.from(dayIn(o.now, o.zone));
  const monday = today.subtract({ days: today.dayOfWeek - 1 }).toString();
  const starts = Array.from({ length: WEEKS }, (_, i) =>
    midnightOf(dayAfter(monday, 7 * (i - WEEKS + 1)), o.zone),
  );
  const first = starts[0] ?? o.now;
  const weekOf = (at: number): number => starts.findLastIndex((s) => at >= s);
  const weeks = starts.map((from) => ({
    ...{ from, sent: 0, unchanged: 0, suggested: 0, accepted: 0, asked: 0, askedTwice: 0 },
  }));
  const count = (at: unknown, what: Exclude<keyof WayWeek, 'from'>, n = 1): void => {
    const week = weeks[weekOf(Number(at))];
    if (week !== undefined) week[what] += n;
  };
  const drafts = r
    .prepare(
      `SELECT e.created_at AS at, e.kind FROM style_events e JOIN drafts d ON d.id = e.draft_id
       JOIN threads h ON h.id = d.thread_id WHERE e.space = ? AND h.private_to IS NULL AND e.created_at >= ?
         AND d.state = 'sent' AND e.kind <> 'discarded' AND e.draft_blob = d.lint ->> 'modelTextBlob'`,
    )
    .all([o.space, first]);
  for (const d of drafts) {
    count(d['at'], 'sent');
    if (d['kind'] === 'accepted') count(d['at'], 'unchanged');
  }
  const suggestions = r
    .prepare(
      `SELECT c.resolved_at AS at, p.state FROM cards c JOIN threads h ON h.id = c.thread_id
         JOIN proposals p ON p.id = c.body ->> '$.proposalId'
       WHERE c.kind = 'proposal' AND h.space = ? AND h.private_to IS NULL AND c.resolved_at >= ?
         AND p.state IN ('accepted', 'rejected') AND p.decided_by IN ${THEIRS}`,
    )
    .all([o.space, first]);
  for (const s of suggestions) {
    count(s['at'], 'suggested');
    if (s['state'] === 'accepted') count(s['at'], 'accepted');
  }
  const questions = r
    .prepare(
      `SELECT c.created_at AS at, c.body, c.state FROM cards c JOIN threads h ON h.id = c.thread_id
       WHERE c.kind = 'question' AND c.created_by = 'bot' AND h.space = ? AND h.private_to IS NULL
         AND c.created_at >= ? ORDER BY c.created_at`,
    )
    .all([o.space, first - LEARNS_FOR]);
  const answered: Set<string>[] = [];
  for (const q of questions) {
    const { prompt, answer } = JSON.parse(String(q['body'])) as Partial<QuestionCard>;
    if (typeof prompt !== 'string') continue;
    const about = aboutOf(prompt);
    if (Number(q['at']) >= first) {
      count(q['at'], 'asked');
      if (answered.some((a) => isSameQuestion(a, about))) count(q['at'], 'askedTwice');
    }
    if (typeof answer === 'string') answered.push(about);
  }
  return weeks;
}
