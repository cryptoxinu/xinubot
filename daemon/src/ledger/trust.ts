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
  else if (e.kind === 'device')
    by.devices.endAgain(t, {
      ...{ deviceId: e.deviceId, at: e.at },
      ...(e.notMe === undefined ? {} : { notMe: e.notMe }),
    });
  else by.devices.endAgain(t, { deviceId: e.deviceId, at: e.at, key: { id: e.keyId, why: e.why } });
}

/**
 * The revoked devices and retired keys of the database, as lines. What a restore alone revoked is not among them: such
 * a device comes back by pairing again, and one with a line never does. Those that the owner has disowned are named with
 * all that ended by the same tap.
 */
export function trustIn(r: Reader): LedgerEntry[] {
  const restored = new Set(restoresIn(r).map((x) => x.at));
  const entries: TrustEntry[] = [];
  const keysOf = r.prepare(
    "SELECT key_id FROM approval_keys WHERE device_id = ? AND retired_why = 'revoked' ORDER BY created_at",
  );
  const gone = r
    .prepare(
      "SELECT id, revoked_at, disowned_at FROM devices WHERE state = 'revoked' ORDER BY created_at, id",
    )
    .all();
  const taps = Map.groupBy(gone, (d) => d['disowned_at']);
  const tapOf = (d: (typeof gone)[number]): { notMe?: string[] } =>
    d['disowned_at'] === null
      ? {}
      : { notMe: (taps.get(d['disowned_at']) ?? []).map((x) => String(x['id'])) };
  for (const d of gone) {
    const isTheirs = d['disowned_at'] !== null;
    const at = Number(d[isTheirs ? 'disowned_at' : 'revoked_at']);
    if (!isTheirs && restored.has(at)) continue;
    const keyIds = keysOf.all([String(d['id'])]).map((k) => String(k['key_id']));
    entries.push({ v: 1, kind: 'device', at, deviceId: String(d['id']), keyIds, ...tapOf(d) });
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
