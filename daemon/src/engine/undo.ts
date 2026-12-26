import { XinuError } from '../errors.ts';
import { type Tx, openOf } from '../store/index.ts';
import type { Engine } from './engine.ts';
import { byOwner, sentByEngine } from './registry.ts';
import { isPaused, readAction } from './rows.ts';

/** "Send now" on a held send: the approval stands, so no new signature is needed. */
export function sendNow(e: Engine, t: Tx, actionId: string): void {
  const a = readAction(t, actionId);
  if (a.state === 'expired' || (a.state === 'approved' && a.expiresAt <= e.clock.now()))
    throw new XinuError('approval_expired', 'the approval has expired');
  if (e.barrier || isPaused(t)) throw new XinuError('paused', 'Xinu Bot is paused');
  const held = a.state === 'approved' && sentByEngine(a) && a.undoUntil === undefined;
  if (!held || !byOwner(a)) throw new XinuError('conflict', 'this is not a send that waits for you');
  e.states.release(t, actionId);
  openOf(t).afterCommit.push(() => e.queue.pulse());
}
