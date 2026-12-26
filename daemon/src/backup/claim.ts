import { randomUUID } from 'node:crypto';
import type { Reader } from '../engine/rows.ts';
import type { Tx } from '../store/index.ts';
import { reasonOf } from './destination.ts';
import { type Claim, readClaim, readManifest } from './manifest.ts';
import type { SealedPlace } from './place.ts';
import { inOrder, inSet, readSetName } from './set.ts';

const INSTALL_ID = 'install_id';

export const metaOf = (r: Reader, key: string): string | null => {
  const row = r.prepare('SELECT value FROM meta WHERE key = ?').get([key]);
  return row === undefined ? null : String(row['value']);
};
export function putMeta(t: Tx, key: string, value: string | number | null, now: number): void {
  if (value === null) t.prepare('DELETE FROM meta WHERE key = ?').run([key]);
  else
    t.prepare(
      `INSERT INTO meta (key, value, created_at) VALUES (?, ?, ?)
       ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
    ).run([key, String(value), now]);
}

/** Names this installation at a destination. A restore makes a new one. */
export const newInstallId = (): string => randomUUID();
export function installIdIn(t: Tx, now: number): string {
  const there = metaOf(t, INSTALL_ID);
  if (there !== null) return there;
  const id = newInstallId();
  putMeta(t, INSTALL_ID, id, now);
  return id;
}

export interface Holder {
  /** `taken`: another Mac has restored from here. */
  is: 'ours' | 'taken';
  /** When a second copy of this installation was turned away here. */
  twin: number | null;
}
/**
 * Reads who may write here (rule 34), and says so for us when it is free or was held by an install before ours. `taken`:
 * another one with an epoch as high as ours has restored from here, so this Mac has been replaced. `anew`: the owner
 * has just chosen this Mac, so what was said of a second copy is over. `lacks`: as in the claim.
 */
export async function claimPlace(
  place: SealedPlace,
  me: { installId: string; epoch: number; lacks: boolean },
  now: number,
  anew: boolean,
): Promise<Holder> {
  const { claim, stated } = await readHolder(place);
  if (claim !== null && claim.installId !== me.installId && claim.epoch >= me.epoch)
    return { is: 'taken', twin: null };
  const isNew = !stated || claim?.installId !== me.installId || claim.epoch !== me.epoch;
  if (isNew || (anew && claim.twin !== undefined)) {
    const { installId, epoch } = me;
    const ours: Claim = { installId, epoch, at: now, ...(me.lacks ? { lacks: true } : {}) };
    await place.putText('claim.age', JSON.stringify(ours));
    return { is: 'ours', twin: null };
  }
  return { is: 'ours', twin: claim.twin ?? null };
}

/**
 * After the ledger there: how far it goes, in a second place, and whether it may still lack something. A claim that is
 * not ours, or not to be read, stays.
 */
export async function noteLedger(
  place: SealedPlace,
  installId: string,
  { head, lacks }: { head: number; lacks: boolean },
): Promise<void> {
  const { claim, stated } = await readHolder(place);
  if (claim === null || !stated || claim.installId !== installId) return;
  if (claim.ledger === head && (claim.lacks === true) === lacks) return;
  const { epoch, at, twin } = claim;
  const next: Claim = {
    ...{ installId, epoch, at, ledger: head },
    ...(twin === undefined ? {} : { twin }),
    ...(lacks ? { lacks: true } : {}),
  };
  await place.putText('claim.age', JSON.stringify(next));
}

/** For the first copy, which reads it at its next run. It is the last thing that a second copy writes there. */
export async function noteTwin(
  place: SealedPlace,
  me: { installId: string; epoch: number },
  now: number,
): Promise<void> {
  const { claim } = await readHolder(place);
  if (claim?.twin === undefined)
    await place.putText(
      'claim.age',
      JSON.stringify({ ...claim, ...me, at: claim?.at ?? now, twin: now } satisfies Claim),
    );
}

/**
 * A claim that is lost or cannot be read is worked out from the newest set, so that one bad file never ends the backups.
 * `stated`: it was read as it stands.
 */
export async function readHolder(place: SealedPlace): Promise<{ claim: Claim | null; stated: boolean }> {
  try {
    const text = await place.getText('claim.age');
    if (text !== null) return { claim: readClaim(text), stated: true };
  } catch (e) {
    if (!['set_damaged', 'set_forged'].includes(reasonOf(e) ?? '')) throw e;
  }
  const files = await place.to.list('sets/');
  const names = new Set(
    files.flatMap((f) => (f.name.endsWith('/manifest.age') ? [f.name.split('/')[1] ?? ''] : [])),
  );
  const sets = [...names].flatMap((n) => readSetName(n) ?? []).sort(inOrder);
  for (const s of sets.toReversed()) {
    try {
      const text = await place.getText(inSet(s.name, 'manifest.age'));
      if (text === null) continue;
      const { installId, epoch, at } = readManifest(text, s.name);
      return { claim: { installId, epoch, at }, stated: false };
    } catch (e) {
      if (!['set_damaged', 'set_forged', 'schema_newer'].includes(reasonOf(e) ?? '')) throw e;
    }
  }
  return { claim: null, stated: false };
}
