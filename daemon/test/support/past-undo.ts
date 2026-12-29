import { askedOnceRead } from './mail-daemon.ts';
import { UNDO_MS } from './mail-desk.ts';
import type { WholeDaemon } from './whole-daemon.ts';

/** Until this work is over. What a bot sends by itself in it has its undo time, and nobody uses it. */
export async function pastUndo<T>(
  d: Pick<WholeDaemon, 'rows' | 'waited' | 'host'>,
  work: Promise<T>,
): Promise<T> {
  const call = { isOver: false };
  const done = work.finally(() => (call.isOver = true));
  // Whoever waits for it hears of its failure below.
  done.catch(() => undefined);
  while (!call.isOver) {
    await new Promise((resolve) => setImmediate(resolve));
    const waits = d.rows(
      "SELECT id FROM actions WHERE state = 'approved' AND undo_until > ? AND authorised_by NOT GLOB 'approval:*'",
      d.host.clock.now(),
    );
    // Once for each: what is asked outside before it leaves has a time of its own.
    if (waits.length > 0 && !call.isOver) await d.waited(UNDO_MS + 500);
  }
  return done;
}

/** For a daemon that is a program of its own, on whose clock the time really passes: the owner signs for one second. */
export async function signsShortUndo(phone: WholeDaemon['phone']): Promise<void> {
  const asked = await askedOnceRead(phone, [{ kind: 'thing_setting', key: 'undo_seconds', value: 1 }]);
  const { pendingId = '', diffDigest = '', policyVersion = 0 } = asked;
  const authority = phone.own({ kind: 'policy', pendingId, diffDigest, policyVersion });
  await phone.change('POST', '/policy/confirm', { authority: { ...authority } });
}
