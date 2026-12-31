import type { MessageBlock } from '@xinu/proto';
import { readRun } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import { ownParts } from '../policy/named-sites.ts';
import type { Store } from '../store/index.ts';

/**
 * Only the owner orders the change of a signed file (R-548). That this order stands in what they wrote is the word of the
 * model; that they wrote or said something themselves for this very run is looked up here, so that no automation, no other
 * bot, no pasted text and no file can stand in for them. A program can write as a `cli` device (SH-5).
 */
export const isOrdered = (store: Store, runId: string): boolean =>
  store.readTx((r) =>
    r
      .prepare(
        `SELECT m.blocks FROM messages m JOIN devices d ON d.id = m.device_id
         WHERE m.run_id IN (?, ?) AND m.role = 'owner' AND m.source = 'owner' AND d.kind <> 'cli'`,
      )
      .all([runId, readRun(r, runId).rootId])
      .some((m) =>
        (JSON.parse(String(m['blocks'])) as MessageBlock[]).some((b) =>
          ownParts(b).some((text) => /\p{L}/u.test(text)),
        ),
      ),
  );
export function requireOwner(store: Store, runId: string): void {
  if (!isOrdered(store, runId))
    throw new XinuError(
      'conflict',
      '`signed` counts only when the owner asks for this change in a message of their own, and there is none here. If the file is signed, leave it as it is and tell the owner; else call again without `signed`',
    );
}
