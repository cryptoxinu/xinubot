import type { Host } from '../host.ts';
import { type Reader, isHeldBy, isPaused } from './rows.ts';

/**
 * What closes the gate for work that begins by itself, and for which nobody waits (CHANGES 1366). `mac`: this Mac is on a
 * battery that runs low, or is about to be restarted, so that nothing begins that is not over in a moment. `pause`: the
 * owner or an update has paused Xinu Bot. `notice`: this computer is another person's, and the owner has not signed what
 * that person could do (R-247), so nothing at all begins. A host that is short counts as `mac`: this one gives way (R-246).
 */
export type Closed = 'mac' | 'pause' | 'notice';

/**
 * The few jobs that go on all the same, and why. Whatever does not stand here waits, and runs once when the gate opens.
 * With `light` one goes on also when the Mac closes the gate: it is over in a moment, and it asks no model.
 */
export const GOES_ON: Readonly<Record<string, { why: string; light?: true }>> = {
  'backup-nightly': { why: 'it saves what there is, and a pause may last for weeks' },
  'backup-housekeeping': { why: 'it makes up for a backup that is late, and says when there is none' },
  retention: { why: 'what the owner wants gone after a time goes at that time' },
  'policy.audit_chain': { why: 'it finds out whether the record of what was done is whole' },
  'policy.renewal': { why: 'it says which leave of the owner ends soon' },
  'policy.upkeep': { why: 'a leave ends at its time', light: true },
  'telegram.expire': { why: 'a question that is too old can be answered no more', light: true },
  'drafts-expire': { why: 'a draft that is too old can be sent no more', light: true },
  'connections.renew': { why: 'an offer to sign in ends at its time', light: true },
  'connections.health': { why: 'it takes away what an ended sign-in has left' },
  'host-look': { why: 'it finds out that the Mac is plugged in again, or was not restarted', light: true },
  'bots.outside_edits': { why: 'a change by hand to the files of a bot counts at once', light: true },
  'talks.wake': { why: 'a talk that the owner put aside is back at its time', light: true },
  'update-night': { why: 'it goes on with what the owner has signed, and waits for its own pause' },
  'update-tidy': { why: 'it ends the pause of an update that is over' },
  'try-tidy': { why: 'it ends a try-out whose time is over' },
};

export function closedBy(h: Host, r: Reader): Closed | null {
  const hosted = h.optional('installation')?.closes(r) ?? null;
  if (hosted === 'notice') return 'notice';
  const ofTheMac =
    h.optional('hostPower')?.allowsBackground() === false || isHeldBy(r, 'restart') || isHeldBy(r, 'power');
  // The pause of an owner that the disk did not take stands in memory alone.
  const isStopped = isPaused(r) || h.optional('pauseSwitch')?.isHeld === true;
  return ofTheMac || hosted === 'level' ? 'mac' : isStopped ? 'pause' : null;
}

export function goesOn(name: string, closed: Closed | null): boolean {
  if (closed === null) return true;
  if (closed === 'notice') return false;
  const own = GOES_ON[name];
  return own !== undefined && (closed === 'pause' || own.light === true);
}

/** The one gate for all that begins by itself: a job by its name, and any other work by a name that is no job. */
export const mayBegin = (h: Host, name: string): boolean =>
  goesOn(
    name,
    h.store.readTx((r) => closedBy(h, r)),
  );
