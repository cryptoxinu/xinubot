import { audienceOfAutomation } from '../engine/automation-visibility.ts';
import type { Reader } from '../engine/rows.ts';
import type { Host } from '../host.ts';
import { outsideName } from '../policy/outside-name.ts';
import { orderedOn } from '../policy/standing-order.ts';
import type { Tx } from '../store/index.ts';
import { tell } from '../tries/notices.ts';

/** Every device reads the notice, so one that is private to a device is not counted. */
const shared = (r: Reader, deviceId: string): number =>
  orderedOn(r, deviceId).filter(
    ({ bot, automation }) => audienceOfAutomation(r, { bot, slug: automation }) === 'space',
  ).length;

/**
 * A phone goes, and what the owner ordered on it goes on (R-707). One line says so, as somebody else may have had the phone
 * for a while. What a device ordered that was never theirs ends with it.
 */
export function tellLeft(t: Tx, h: Host, deviceId: string, isDisowned: boolean): void {
  const count = isDisowned ? 0 : shared(t, deviceId);
  if (count === 0) {
    if (isDisowned) tell(t, h, 'routines_go_on', null);
    return;
  }
  const name = String(t.prepare('SELECT name FROM devices WHERE id = ?').get([deviceId])?.['name']);
  const [what, them] = count === 1 ? ['One routine', 'it'] : [`${count} routines`, 'them'];
  const text = `${what} that you ordered on “${outsideName(name)}” will go on as before. Open your routines to look at ${them} or to stop ${them}.`;
  tell(t, h, 'routines_go_on', text);
}
