import { XinuError } from '../errors.ts';
import type { Reader } from '../engine/rows.ts';
import type { DeviceService } from '../gateway/ports.ts';
import type { PolicyChanges } from '../policy/changes.ts';
import { restoresIn } from '../restore/restored.ts';
import type { Tx } from '../store/index.ts';
import type { LedgerEntry, TrustEntry } from './entries.ts';

/** Stops it in a database that may not know of it. A repeat changes nothing. */
export type StopAgain = (t: Tx, id: string) => void;

/** Does what a line says where the database lacks it (rule 39). A repeat changes nothing. */
export function endTrust(
  t: Tx,
  e: TrustEntry,
  by: {
    devices: Pick<DeviceService, 'endAgain'>;
    policy: Pick<PolicyChanges, 'endHostApproval'>;
    /** Of each thing that can be stopped, what stops it again. */
    stops: ReadonlyMap<string, StopAgain>;
  },
): void {
  if (e.kind === 'stopped') {
    const again = by.stops.get(e.thing);
    if (again === undefined) throw new XinuError('unsupported', `nobody here can stop a ${e.thing}`);
    return again(t, e.id);
  }
  if (e.kind === 'host_approval') by.policy.endHostApproval(t);
  else if (e.kind === 'device') by.devices.endAgain(t, { deviceId: e.deviceId, at: e.at });
  else by.devices.endAgain(t, { deviceId: e.deviceId, at: e.at, key: { id: e.keyId, why: e.why } });
}

/**
 * The revoked devices and retired keys of the database, as lines. What a restore alone revoked is not among them: such
 * a device comes back by pairing again, and one with a line never does.
 */
export function trustIn(r: Reader): LedgerEntry[] {
  const restored = new Set(restoresIn(r).map((x) => x.at));
  const entries: TrustEntry[] = [];
  const keysOf = r.prepare(
    "SELECT key_id FROM approval_keys WHERE device_id = ? AND retired_why = 'revoked' ORDER BY created_at",
  );
  for (const d of r.prepare("SELECT id, revoked_at FROM devices WHERE state = 'revoked'").all()) {
    const at = Number(d['revoked_at']);
    if (restored.has(at)) continue;
    const keyIds = keysOf.all([String(d['id'])]).map((k) => String(k['key_id']));
    entries.push({ v: 1, kind: 'device', at, deviceId: String(d['id']), keyIds });
  }
  const ended = r.prepare(
    `SELECT key_id, device_id, retired_at, retired_why FROM approval_keys
     WHERE state = 'retired' AND retired_why IN ('dropped', 'replaced')`,
  );
  for (const k of ended.all())
    entries.push({
      ...{ v: 1, kind: 'key', at: Number(k['retired_at']) },
      ...{ keyId: String(k['key_id']), deviceId: String(k['device_id']) },
      why: k['retired_why'] as 'dropped' | 'replaced',
    });
  return entries;
}
