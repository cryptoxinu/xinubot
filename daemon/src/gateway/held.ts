import type { DeviceKind } from '@xinu/proto';
import { XinuError } from '../errors.ts';
import type { SqlDriver } from '../store/index.ts';

type Reader = Pick<SqlDriver, 'prepare'>;

/**
 * Whether the owner has still to say that this device is theirs. Only of one that another device let in: one that was
 * paired at Xinu Host is held up by nothing, for a first installation has it, and an owner whose only phone is lost.
 */
export const isHeld = (r: Reader, id: string): boolean =>
  r.prepare('SELECT 1 AS n FROM devices WHERE id = ? AND is_owners = 0 AND disowned_at IS NULL').get([id]) !==
  undefined;

/** What an owner calls such a device. */
export const CALLED: Readonly<Record<DeviceKind, string>> = {
  ...{ phone: 'phone', mac: 'Mac', cli: 'command line', node: 'Mac' },
};
/** What such a device is told, with the place where the owner answers. */
export function sayFirst(r: Reader, { id, kind }: { id: string; kind: DeviceKind }): string {
  const others = r
    .prepare(
      `SELECT DISTINCT kind FROM devices WHERE state = 'enrolled' AND is_owners = 1 AND kind IN ('phone', 'mac') AND id <> ?`,
    )
    .all([id])
    .map((d) => String(d['kind']));
  const it = `this ${CALLED[kind]} is yours`;
  // It is in the owner's hand, and new keys from Xinu Host are held up by nothing.
  if (others.length === 0 && kind === 'phone')
    return `No device is left on which you could say that ${it}, so pair it again at Xinu Host`;
  if (others.length === 0) return `First pair your phone at Xinu Host, and say there that ${it}`;
  const where = others.includes('phone') ? 'your phone' : 'your other Mac';
  return `First say on your other device that ${it}. Open “Needs you” on ${where}`;
}

/**
 * Throws while the owner is asked whether this device is theirs: until then nothing that it signs is their word
 * (R-541). It stands wherever a signature is looked at, so that no route has to think of it.
 */
export function requireTheirs(r: Reader, device: { id: string; kind: DeviceKind }): void {
  if (isHeld(r, device.id))
    throw new XinuError('policy_blocked', sayFirst(r, device), { reason: 'not_yours_yet' });
}
