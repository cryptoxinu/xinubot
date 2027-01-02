import type { ScriptedDevice } from './scripted-client.ts';

/** More than one daemon of a test asks for. */
const NONCES = 1000;

/** The phone of an earlier daemon goes on with this one, where it stopped reading. */
export function samePhone(before: ScriptedDevice, now: ScriptedDevice): ScriptedDevice {
  const { id, epoch, daemonPub, hostTag, sign, approve, cursor } = before;
  Object.assign(now, { id, epoch, daemonPub, hostTag, sign, approve, cursor });
  for (let i = 0; i < NONCES; i += 1) now.nonce();
  return now;
}
