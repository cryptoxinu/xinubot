import type { Action } from '../engine/types.ts';

/** Those that the owner did themself, or was told of in another way. */
const UNTOLD = new Set(['undone', 'edited', 'discarded', 'expired', 'replaced', 'compose_handoff', 'owner']);
const WHY: Readonly<Record<string, string>> = {
  host_locked: 'The Mac was locked. Unlock it and send again.',
  permission_missing: 'A permission on the Mac is missing.',
  needs_sign_in: 'This account needs you to sign in again.',
  unsupported: 'This cannot be sent there from here.',
  approval_mismatch:
    'Who gets it, what it says or the address it goes from has changed since. Read it again before you send it.',
  superseded: 'The account was connected again since. Send it again.',
  stale_policy: 'Your rules do not allow it any more.',
  policy_blocked: 'Sending is switched off for this account, or a rule of yours does not allow it.',
  stricter: 'A rule asks you again. Read it and send it once more.',
  duplicate_unresolved: 'An earlier copy may have gone. Look there before you send it again.',
  device_revoked: 'The device that you sent it from has been removed.',
  timeout: 'The service did not answer in time.',
};
/** The backup holds it as waiting, and it can have gone after that backup was made. Nothing here can tell. */
const RESTORED =
  'It may have gone after the backup was made that Xinu Bot was restored from. Look in what was sent before you send it again.';

/** Why a message that the owner had sent is on its card again. Null: they know. */
export function whyNot(a: Pick<Action, 'state' | 'stateReason'>): string | null {
  const reason = a.stateReason ?? '';
  if (UNTOLD.has(reason)) return null;
  if (reason === 'restore') return RESTORED;
  const why = WHY[reason] ?? (a.state === 'expired' ? 'It waited too long. Send it again.' : undefined);
  return why === undefined ? 'It was not sent.' : `It was not sent. ${why}`;
}
