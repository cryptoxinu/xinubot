import type { Json } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { type Reader, findRun } from '../engine/rows.ts';
import { readMeta, writeMeta } from '../gateway/meta.ts';
import { findMandate } from '../policy/mandates/rows.ts';
import type { Tx } from '../store/index.ts';
import type { Excerpt, ThreadRef } from './types.ts';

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
  signedAudience?: string;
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

/** The key confirmed for the run includes the message and the people who will see its answer, even after an edit. */
export function answerKey(e: Excerpt): string {
  const readers = e.answer?.people.map(({ kind, handle }) => [kind, handle].join(':')).sort();
  const value = [
    e.conversation,
    e.newestIncomingId,
    e.newest.id,
    e.newest.text,
    e.subject,
    readers,
    e.audienceDigest,
    e.unprovedSender,
  ];
  return `in:${sha256Hex(JSON.stringify(value)).slice(0, 24)}`;
}

/** The next poll starts a different run for a new key. No brief from this one may go there. */
export function stillAnswering(r: Reader, runId: string, e: Excerpt): boolean {
  const row = r.prepare('SELECT trigger_key FROM occurrences WHERE run_id = ?').get([runId]);
  return (
    !e.newest.own &&
    e.newestIncomingId !== null &&
    String(row?.['trigger_key']).startsWith(`${answerKey(e)}:`)
  );
}

/** Only the signed purpose and the owner's answers. No question or other model text goes into the reading. */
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
  return [purpose, ...asked.map((c) => c['answer'])].filter((x) => typeof x === 'string');
}
