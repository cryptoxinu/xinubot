import type { JsonObject } from '@xinu/proto';
import type { Reader } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import { NONE } from '../../tools/labels.ts';
import type { Trigger } from '../automation.ts';
import type { Parts } from '../parts.ts';
import { isBotThere } from '../right.ts';
import type { FoundFiring, TriggerSource, Watch } from './port.ts';

type BotTrigger = Extract<Trigger, { kind: 'bot' }>;
/** So many events are gone through at once. */
const PAGE = 5000;
const ENDS = {
  run_succeeded: ['succeeded'],
  run_failed: ['failed', 'out_of_budget', 'outcome_unknown'],
} as const;

/** What another bot has done in the same space: ids and how it ended, and no text (rule 40). */
export function botSource(p: Pick<Parts, 'store' | 'roster'>): TriggerSource<BotTrigger> {
  return {
    everyMinutes: () => null,
    check(r, w) {
      const refuse = (what: string): never => {
        throw new XinuError('invalid_argument', what, { field: 'trigger.bot' });
      };
      if (w.trigger.bot === w.bot) refuse('a bot is not started by its own work');
      if (!isBotThere(p, r, { bot: w.trigger.bot, space: w.space }))
        refuse(`no bot "${w.trigger.bot}" works in the space ${w.space}`);
    },
    begin: (r) => ({ seq: newest(r) }),
    poll: (w, state) =>
      Promise.resolve(
        p.store().readTx((r) => {
          const { seq } = state as { seq: number };
          const last = newest(r);
          const to = Math.min(last, seq + PAGE);
          const firings = w.trigger.event === 'task_done' ? tasksIn(r, w, seq, to) : runsIn(r, w, seq, to);
          return { firings, state: { seq: to }, ...(to < last ? { more: true as const } : {}) };
        }),
      ),
  };
}
const newest = (r: Reader): number =>
  Number(r.prepare('SELECT max(seq) AS seq FROM events').get([])?.['seq'] ?? 0);

/** Whole pieces of its work. What a bot did inside the work of another is a part of that. */
function runsIn(r: Reader, w: Watch<BotTrigger>, from: number, to: number): FoundFiring[] {
  const { event, bot } = w.trigger;
  if (event === 'task_done') return [];
  return r
    .prepare(
      `SELECT x.id, e.payload ->> 'state' AS state FROM events e JOIN runs x ON x.id = e.payload ->> 'runId'
         JOIN threads h ON h.id = x.thread_id
       WHERE e.seq > ? AND e.seq <= ? AND e.type = 'run.state' AND x.root_id = x.id AND x.bot = ? AND x.space = ?
         AND h.private_to IS NULL AND e.payload ->> 'state' IN (SELECT value FROM json_each(?)) ORDER BY e.seq`,
    )
    .all([from, to, bot, w.space, JSON.stringify(ENDS[event])])
    .map((x) => {
      const id = String(x['id']);
      return firing(w, id, id, { runId: id, state: String(x['state']) });
    });
}
function tasksIn(r: Reader, w: Watch<BotTrigger>, from: number, to: number): FoundFiring[] {
  return r
    .prepare(
      `SELECT DISTINCT k.id, k.root_run_id AS root FROM events e JOIN tasks k ON k.id = e.payload ->> '$.task.id'
         LEFT JOIN threads h ON h.id = k.thread_id LEFT JOIN runs x ON x.id = k.root_run_id
         LEFT JOIN threads g ON g.id = x.thread_id
       WHERE e.seq > ? AND e.seq <= ? AND e.type = 'task.changed' AND e.payload ->> '$.task.state' = 'done'
         AND ifnull(k.claimed_by, k.to_bot) = ? AND k.space = ? AND h.private_to IS NULL AND g.private_to IS NULL
       ORDER BY k.id`,
    )
    .all([from, to, w.trigger.bot, w.space])
    .map((x) => {
      const id = String(x['id']);
      return firing(w, id, x['root'] as string | null, { taskId: id, state: 'done' });
    });
}
function firing(w: Watch<BotTrigger>, id: string, byRun: string | null, event: JsonObject): FoundFiring {
  return {
    key: `b:${id}:${w.trigger.event}`,
    event: { bot: w.trigger.bot, event: w.trigger.event, ...event },
    labels: NONE,
    ...(byRun === null ? {} : { byRun }),
  };
}
