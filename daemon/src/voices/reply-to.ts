import type { Reader } from '../engine/rows.ts';
import { readMeta, writeMeta } from '../gateway/meta.ts';
import type { Tx } from '../store/index.ts';
import { wishOf } from './asked.ts';
import { ownerWords } from './relations.ts';
import type { ThreadRef } from './types.ts';

/*
 * Which conversation a chat was opened to answer (rule 38). The ref names an account and something in it, so it ends with
 * either of them, and with the chat. That the owner asked to see each draft of this chat first names nothing: it stays when
 * the ref goes, or taking the ref away would let a draft out, and ends only where the chat begins anew.
 */

/** In the transaction that opens the chat. */
export function openedFor(t: Tx, threadId: string, ref: ThreadRef, now: number): void {
  writeMeta(t, `reply_to:${threadId}`, { ...ref }, now);
  writeMeta(t, `see_first:${threadId}`, true, now);
}
/**
 * In the transaction that opens another chat of the same work: a helper, a hand-off, a routine, a talk that goes on
 * elsewhere. Both go along, or the work would be free there of what the owner has asked for here.
 */
export function goesOnThere(t: Tx, threadId: string, from: string | null, now: number, runId?: string): void {
  if (from === null) return;
  const ref = repliesTo(t, from);
  if (ref !== null) writeMeta(t, `reply_to:${threadId}`, { ...ref }, now);
  // A hand-off starts its own root run. Pass on a review request even before there is a draft or a reply ref.
  const held = runId !== undefined && wishOf(ownerWords(t, runId), [], true).isHeld;
  if (held || isSeenFirst(t, from)) writeMeta(t, `see_first:${threadId}`, true, now);
}
export const repliesTo = (r: Reader, threadId: string): ThreadRef | null =>
  readMeta<ThreadRef | null>(r, `reply_to:${threadId}`, null);
/** Whether the owner looks at whatever is drafted here before it goes. */
export const isSeenFirst = (r: Reader, threadId: string): boolean =>
  readMeta(r, `see_first:${threadId}`, false);

/** The chat is put away, or what was said in it is deleted. */
export function endReplies(t: Tx, threadIds: readonly string[]): void {
  t.prepare("DELETE FROM meta WHERE key IN (SELECT 'reply_to:' || value FROM json_each(?))").run([
    JSON.stringify(threadIds),
  ]);
}
/** The chat begins anew, as any other. */
export function beginsAnew(t: Tx, threadId: string): void {
  endReplies(t, [threadId]);
  t.prepare("DELETE FROM meta WHERE key = 'see_first:' || ?").run([threadId]);
}
/** With what came from these accounts, or with the accounts themselves. */
export function letGoOfReplies(t: Tx, accounts: readonly string[]): void {
  t.prepare(
    `DELETE FROM meta WHERE key GLOB 'reply_to:*'
       AND value ->> '$.account' IN (SELECT value FROM json_each(?))`,
  ).run([JSON.stringify(accounts)]);
}
/** After a restore: the account can be gone, or on its way out, in the data that came back. */
export function endLostReplies(t: Tx): void {
  t.prepare(
    `DELETE FROM meta WHERE key GLOB 'reply_to:*'
       AND value ->> '$.account' NOT IN (SELECT id FROM accounts WHERE state <> 'removing')`,
  ).run();
}
