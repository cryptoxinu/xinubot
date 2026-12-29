import type { DraftCard, Json, JsonObject, ScreenHelpCard } from '@xinu/proto';
import { canonicalJson } from '@xinu/proto/signing';
import type { Reader } from '../engine/rows.ts';
import type { Automation, AutomationId } from './automation.ts';
import type { Occurrence } from './rows.ts';

// A run that waits for a word of the owner holds up nothing but itself: the next firing works beside it, in a talk of its
// own, and the owner may still answer the first, however many wait (R-707).

/**
 * Of a run `r`: it waits for an answer, or for a sign-in to one of the owner's accounts, and holds nothing that another one
 * needs. A sign-in to a website holds its page.
 */
const ASKS = `ifnull(r.state = 'needs_owner' AND (r.needs IN ('approval', 'question', 'draft_review')
  OR r.needs = 'sign_in' AND r.wait_ref GLOB 'acc_*'), 0)`;
const RUNNING = 'FROM occurrences b LEFT JOIN runs r ON r.id = b.run_id WHERE';

/** Of an automation, or of a firing, `x`: the next one waits until one of it has ended. */
export const isBusy = (x: string): string => {
  const its = `b.bot = ${x}.bot AND b.automation = ${x}.automation`;
  return `EXISTS (SELECT 1 ${RUNNING} ${its}
      AND (b.state = 'running' AND NOT ${ASKS} OR b.state = 'due' AND b.started_at IS NOT NULL))`;
};
export const isAtWork = (r: Reader, { bot, slug }: AutomationId): boolean =>
  r
    .prepare(`SELECT 1 AS n FROM (SELECT ? AS bot, ? AS automation) x WHERE ${isBusy('x')}`)
    .get([bot, slug]) !== undefined;

/** Whether a run stands in this talk and asks, so that nothing else can begin there. */
export const isTaken = (r: Reader, threadId: string): boolean =>
  r.prepare(`SELECT 1 AS n FROM runs r WHERE r.thread_id = ? AND ${ASKS} LIMIT 1`).get([threadId]) !==
  undefined;
/** The talks in which this automation has worked and nothing is at work now, the newest first. */
export const freeTalks = (r: Reader, { bot, slug }: AutomationId): string[] =>
  r
    .prepare(
      `SELECT r.thread_id AS id FROM runs r WHERE r.bot = ? AND r.automation = ? AND r.source = 'automation'
         AND r.thread_id NOT IN (SELECT thread_id FROM runs WHERE state IN ('queued', 'running', 'needs_owner'))
       GROUP BY r.thread_id ORDER BY max(r.rowid) DESC`,
    )
    .all([bot, slug])
    .map((row) => String(row['id']));

/** A later firing has begun meanwhile, and what its check remembers is newer. */
export const isOvertaken = (r: Reader, { id }: Pick<Occurrence, 'id'>): boolean =>
  r
    .prepare(
      `SELECT 1 AS n FROM occurrences o JOIN occurrences b ON b.bot = o.bot AND b.automation = o.automation
       WHERE o.id = ? AND b.started_at > o.started_at LIMIT 1`,
    )
    .get([id]) !== undefined;

/**
 * What a card asks, without what is new in it each time: two that are equal are one question. Null for a card that asks
 * nothing. A message is the same question when it goes to the same people, whatever it says today; any other act only when
 * all of it is the same.
 */
function askOf(kind: string, body: string, act: string | null, pick: string | null): string | null {
  const b: unknown = JSON.parse(body);
  switch (kind) {
    case 'approval':
      return act;
    case 'draft': {
      const { target, recipients } = b as DraftCard;
      return canonicalJson([kind, target as never, recipients.map((x) => x.handle)]);
    }
    case 'question':
    case 'secret_form':
      return canonicalJson([kind, b as Json]);
    case 'files': {
      const { findId, ...choice } = b as JsonObject;
      if (choice['waits'] !== true) return null;
      // Only the daemon knows the draft, its revision and the underlying file keys.
      return canonicalJson([kind, choice, pick ?? findId ?? null]);
    }
    case 'screen_help': {
      const { computer, question } = b as ScreenHelpCard;
      return canonicalJson([kind, computer, question]);
    }
    default:
      return null;
  }
}
/** All that a run waits for now. Null when no card says it, so that it is like no other. */
function asksOf(r: Reader, runId: string): string | null {
  const asks = r
    .prepare(
      `SELECT c.kind, c.body, iif(f.id IS NULL, NULL, json_array(f.goal, f.candidates)) AS pick,
         iif(a.id IS NULL, NULL,
         json_array(a.tool, a.operation, a.target, iif(a.text_digest IS NULL, a.digest, ''))) AS act
       FROM cards c LEFT JOIN actions a ON a.id = c.action_id
       LEFT JOIN find_picks f ON c.kind = 'files' AND f.run_id = c.run_id AND f.id = (c.body ->> '$.findId')
       WHERE c.run_id = ? AND c.state = 'open'`,
    )
    .all([runId])
    .flatMap(
      (c) =>
        askOf(String(c['kind']), String(c['body']), c['act'] as string | null, c['pick'] as string | null) ??
        [],
    );
  const signIn = r
    .prepare("SELECT wait_ref AS account FROM runs WHERE id = ? AND needs = 'sign_in'")
    .all([runId]);
  const all = [...asks, ...signIn.map((x) => canonicalJson(['sign_in', String(x['account'])]))];
  return all.length === 0 ? null : all.sort().join('\n');
}

/** Why the run of an earlier firing has ended: a newer one asks the same. */
export const NEWER = 'newer';
/**
 * The runs whose question a newer one asks again. A clock brings the same matter each time, so the newer one takes the place
 * of the older. Another question stands beside it, and what came by itself, as a mail does, is each time a matter of its
 * own: nothing that the owner was asked goes away because there is more of it.
 */
export function overtakenAsks(
  r: Reader,
  triggerOf: (id: AutomationId) => Automation['trigger'] | undefined,
): string[] {
  const asking = r
    .prepare(
      `SELECT b.bot, b.automation, b.run_id ${RUNNING} b.state = 'running' AND ${ASKS}
       ORDER BY b.bot, b.automation, b.due_at, b.id`,
    )
    .all([])
    .map((x) => ({ bot: String(x['bot']), slug: String(x['automation']), runId: String(x['run_id']) }));
  const newer = new Set<string>();
  return asking
    .toReversed()
    .filter((x) => {
      if (triggerOf(x)?.kind !== 'cron') return false;
      const asks = asksOf(r, x.runId);
      if (asks === null) return false;
      const key = canonicalJson([x.bot, x.slug, asks]);
      if (newer.has(key)) return true;
      newer.add(key);
      return false;
    })
    .map((x) => x.runId)
    .toReversed();
}
