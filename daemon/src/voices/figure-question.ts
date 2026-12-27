import type { JsonObject } from '@xinu/proto';
import type { Tx } from '../store/index.ts';
import { periodName } from '../trackers/times.ts';
import { type Claim, FIGURES } from './claims.ts';

/** The kind under which code keeps the question that belongs to drafts. */
export const OF_DRAFTS = 'draft_figure';
export const CHECK = 'Check again';

/**
 * A run asks and waits, and a draft asks and nobody waits. For the owner it is one question: `what` is the figure and its
 * period, as in "revenue for November 2026".
 */
export const PROMPTS = {
  run: (what: string): string =>
    `I have no approved value for ${what}. Would you like me to check again after you review Company Metrics?`,
  draft: (what: string): string =>
    `I have no approved figure for ${what}. Should I check this draft again after you review Company Metrics?`,
} as const;
const LONGEST = 150;
export const figureNamed = (metric: string, period: string): string =>
  (period === '' ? metric : `${metric} for ${period}`).slice(0, LONGEST);

interface About {
  space: string;
  what: string;
  threadId: string;
}
/** Both questions as the store keeps them, without what may not be kept of a conversation. */
const promptsOf = (t: Tx, { what, threadId }: About): string[] =>
  Object.values(PROMPTS).map((p) => t.clean(p(what), threadId));

/** The one that the owner has before them now, in any conversation of the space. `kept`: null where a run waits for it. */
export function openQuestion(
  t: Tx,
  about: About,
): { id: string; runId: string; kept: JsonObject | null } | null {
  const row = t
    .prepare(
      `SELECT c.id, c.run_id, q.position FROM cards c JOIN runs r ON r.id = c.run_id
         LEFT JOIN cursors q ON q.stream = 'card:' || c.id AND q.account_id = 'question:${OF_DRAFTS}'
       WHERE c.state = 'open' AND c.kind = 'question' AND r.space = ?
         AND c.body ->> 'prompt' COLLATE NOCASE IN (?, ?) AND (q.stream IS NOT NULL OR r.ended_at IS NULL)
       ORDER BY c.rowid LIMIT 1`,
    )
    .get([about.space, ...promptsOf(t, about)]);
  if (row === undefined) return null;
  const { position } = row;
  return {
    ...{ id: String(row['id']), runId: String(row['run_id']) },
    kept: typeof position === 'string' ? (JSON.parse(position) as JsonObject) : null,
  };
}

/**
 * What the owner has answered in this run, or on one of these cards. It holds until a figure of that name is approved:
 * when that one is taken back later, it is a new question.
 */
export function answerFor(t: Tx, about: About & { runId: string; cards?: readonly string[] }): string | null {
  const row = t
    .prepare(
      `SELECT c.body ->> 'answer' AS answer, c.resolved_at FROM cards c JOIN devices d ON d.id = c.resolved_by
       WHERE c.kind = 'question' AND c.state = 'resolved' AND d.is_owners = 1
         AND (c.run_id = ? OR c.id IN (SELECT value FROM json_each(?)))
         AND c.body ->> 'prompt' COLLATE NOCASE IN (?, ?) ORDER BY c.resolved_at DESC, c.rowid DESC LIMIT 1`,
    )
    .get([about.runId, JSON.stringify(about.cards ?? []), ...promptsOf(t, about)]);
  if (typeof row?.['answer'] !== 'string') return null;
  const since = t
    .prepare(
      `SELECT x.data ->> 'metric' AS metric, x.data ->> 'period' AS period, x.data ->> 'as_of' AS as_of
       FROM record_history h JOIN records x ON x.id = h.record_id
       WHERE x.space = ? AND x.collection = ? AND h.at >= ? AND h.after ->> 'status' = 'approved'`,
    )
    .all([about.space, FIGURES, Number(row['resolved_at'])]);
  const text = (v: unknown): string => (typeof v === 'string' || typeof v === 'number' ? String(v) : '');
  const isOver = since.some((x) =>
    isNamed(about.what, { metric: text(x['metric']), period: text(x['period']), asOf: text(x['as_of']) }),
  );
  return isOver ? null : row['answer'];
}

/** Whether a question speaks of this figure: by its metric alone, with its period, or with the day it was true. */
export function isNamed(what: string, c: Pick<Claim, 'metric' | 'period' | 'asOf'>): boolean {
  const names = [c.metric, ...[c.period, c.asOf].map((time) => figureNamed(c.metric, periodName(time)))];
  return names.some((n) => n.toLowerCase() === what.toLowerCase());
}
