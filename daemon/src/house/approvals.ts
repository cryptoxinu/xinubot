import { type Reader, epochOf } from '../engine/rows.ts';
import type { SaidKeys } from './ports.ts';

/**
 * The approval keys of the owner that are in force. Xinu Host has a list of its own, which counts for the house of a
 * release. This one is for the simulated house of a development installation, where nobody else can say it.
 */
export const approvalsOf = (r: Reader): SaidKeys => ({
  epoch: epochOf(r),
  keys: r
    .prepare(
      `SELECT k.key_id, k.device_id, k.pub FROM approval_keys k JOIN devices d ON d.id = k.device_id
       WHERE k.state = 'active' AND d.state = 'enrolled' AND d.is_owners = 1 ORDER BY k.key_id`,
    )
    .all([])
    .map((k) => ({ id: String(k['key_id']), device: String(k['device_id']), pub: String(k['pub']) })),
});
