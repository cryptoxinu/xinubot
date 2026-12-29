import type { Json } from '@xinu/proto';
import { type Reader, findRun } from '../engine/rows.ts';
import { readMeta, writeMeta } from '../gateway/meta.ts';
import { findMandate } from '../policy/mandates/rows.ts';
import type { Tx } from '../store/index.ts';
import { amountsIn } from './claims.ts';
import type { ThreadRef } from './types.ts';

/*
 * The conversations that a bot answers by itself on the owner's standing word (R-731). What was allowed is a mandate, and
 * what starts the work is an automation. This says only which conversation both are about: under the id of the sheet while
 * that waits, and under the id of the mandate once it is signed. It ends with the account, as `reply_to` does.
 */

/** What the automations of these are called, before a digest of the conversation. */
export const ANSWERS = 'answers-';

export interface Answered {
  account: string;
  ref: ThreadRef;
  /** What its automation may cost, as it was worked out when it was asked for. */
  perRunMicro: number;
  /** The bot has said that the matter is done. What is on its way still goes, and nothing new begins. */
  done?: true;
}

export const answeredUnder = (r: Reader, id: string): Answered | null =>
  readMeta<Json>(r, `answering:${id}`, null) as Answered | null;
export const keepAnswered = (t: Tx, id: string, a: Answered, now: number): void =>
  writeMeta(t, `answering:${id}`, { ...a }, now);
export const forgetAnswered = (t: Tx, id: string): void =>
  void t.prepare('DELETE FROM meta WHERE key = ?').run([`answering:${id}`]);

/** The one conversation that this run answers. Null: it is no such run, or that is over. */
export function answeringOf(r: Reader, runId: string): ThreadRef | null {
  const run = findRun(r, runId);
  if (run?.mandate === undefined || run.automation?.startsWith(ANSWERS) !== true) return null;
  return answeredUnder(r, run.mandate)?.ref ?? null;
}

/**
 * Only the signed purpose and a figure the owner gave directly. The question is the bot's own text. A bare "yes",
 * a refusal or conditions around a figure give it no authority to name that figure.
 */
export function saidForAnswers(r: Reader, runId: string): string[] {
  const run = findRun(r, runId);
  if (run?.mandate === undefined || run.automation?.startsWith(ANSWERS) !== true) return [];
  const asked = r
    .prepare(
      `SELECT c.body ->> 'answer' AS answer
       FROM cards c JOIN devices d ON d.id = c.resolved_by AND d.is_owners = 1 AND d.kind <> 'cli'
       WHERE c.run_id = ? AND c.kind = 'question' AND c.state = 'resolved' ORDER BY c.rowid`,
    )
    .all([runId]);
  const purpose = findMandate(r, run.mandate)?.purpose;
  const prices = asked.flatMap((c) => {
    const answer = c['answer'];
    if (typeof answer !== 'string') return [];
    const value = answer
      .trim()
      .replace(/^(?:yes[,!]?\s+)?(?:(?:it is|it's|it costs|the price is)\s+)?/iu, '')
      .replace(/[.!]$/, '');
    return amountsIn(value).filter((f) => f === value);
  });
  return purpose === undefined ? prices : [purpose, ...prices];
}
