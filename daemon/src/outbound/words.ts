import type { Action } from '../engine/types.ts';
import type { DraftContext } from '../voices/types.ts';

/** Those that the owner did themself, or was told of in another way. */
const UNTOLD = new Set([
  ...['undone', 'edited', 'discarded', 'expired', 'replaced', 'compose_handoff', 'owner'],
  // The card says of itself that it may have gone (`mayHaveGone`).
  'restore',
]);
const WHY: Readonly<Record<string, string>> = {
  approval_expired: 'The text order expired.',
  bad_signature: 'The signature on the order could not be verified.',
  stale_epoch: 'This order belongs to a previous installation.',
  not_found: 'The conversation is no longer available.',
  invalid_argument: 'Messages could not accept this text.',
  tool_failed: 'Messages was not ready to send.',
  host_locked: 'The Mac was locked. Unlock it and send again.',
  permission_missing: 'A permission on the Mac is missing.',
  needs_sign_in: 'This account needs you to sign in again.',
  unsupported: 'This cannot be sent there from here.',
  approval_mismatch:
    'Who gets it, what it says or from whom it goes has changed since. Read it again before you send it.',
  superseded: 'The account was connected again since. Send it again.',
  stale_policy: 'Your rules do not allow it any more.',
  policy_blocked: 'Sending was switched off for this account, or a rule of yours did not allow it.',
  stricter: 'A rule asks you again. Read it and send it once more.',
  duplicate_unresolved: 'An earlier copy may have gone. Look there before you send it again.',
  device_revoked: 'The device that you sent it from has been removed.',
  timeout: 'The service did not answer in time.',
  paused: 'This account is paused.',
  needs_approval: 'Something has changed since, so look at it before you send it.',
  run_ended: 'Xinu Bot was stopped before it could go.',
  lookup: 'Xinu Bot has looked it up: it was not delivered.',
  series: 'It is a series of posts, and one Send from you lets all of it go.',
};
const STAYED_LOCKED = 'The Mac stayed locked for too long. Unlock it and send again.';
/** It waited for the Mac until its approval was over. */
export const isLateForMac = (a: Pick<Action, 'state'>, { canSend }: Pick<DraftContext, 'canSend'>): boolean =>
  a.state === 'expired' && canSend === 'host_locked';

/**
 * Why a message that the owner had sent is on its card again. Null: they know. `mayHaveGone`: the card says as well that
 * an earlier try may have gone, so this speaks of the last one alone.
 */
export function whyNot(
  a: Pick<Action, 'state' | 'stateReason'>,
  { mayHaveGone, canSend }: Pick<DraftContext, 'mayHaveGone' | 'canSend'> = {},
): string | null {
  const reason = a.stateReason ?? '';
  if (UNTOLD.has(reason)) return null;
  const late = isLateForMac(a, canSend === undefined ? {} : { canSend })
    ? STAYED_LOCKED
    : 'It waited too long. Send it again.';
  const why = WHY[reason] ?? (a.state === 'expired' ? late : undefined);
  const what = mayHaveGone === true ? 'This time it was not sent.' : 'It was not sent.';
  return why === undefined ? what : `${what} ${why}`;
}

/** Why a draft that a bot was to send by itself waits on its card. `why`: a code that has its words here, or the words. */
export const heldBack = (why: string): string => held('Xinu Bot did not send this by itself.', why);
/** Of one that has waited for the owner's word and does not go after all, for a notice. */
export const notAfterAll = (notSent: string): string =>
  `${notSent.replace(NOT_SENT, 'A message that waited for your answer was not sent.')} It is on its card.`;
const NOT_SENT = /^(?:Xinu Bot did not send this by itself|(?:This time it|It) was not sent)\./;
/** The same of the answer that the owner has typed on the card of the question who writes. They think that it has gone. */
export const answerHeld = (why: string): string => held('Your answer was not sent.', why);
function held(what: string, why: string): string {
  const words = WHY[why] ?? (/^[a-z_]+$/.test(why) ? undefined : why);
  return words === undefined ? what : `${what} ${words}`;
}
/** The same of a draft that waits because of who asks, or because nobody could read whether they do (R-547, point 6). */
export function heldFor({
  asksWho,
  unread,
  takenOver,
}: { [K in 'asksWho' | 'unread' | 'takenOver']?: DraftContext[K] | false }): { notSent?: string } {
  if (takenOver === true) return { notSent: heldBack('You have taken this conversation over.') };
  if (typeof asksWho === 'string') return { notSent: heldBack(`They ask who is writing: “${asksWho}”`) };
  return unread === true
    ? { notSent: heldBack('What they wrote last could not be read, so look there before you send it.') }
    : {};
}
