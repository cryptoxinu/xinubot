import type { HealthResult, SetupRow } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import { ASK_FIRST, FULL_ACCESS, countingAccess } from '../policy/access-items.ts';
import { findItem } from '../policy/signed-items.ts';
import type { Manifest } from './manifest.ts';

type Row = Omit<SetupRow, 'name'>;
const next = (reason: string): Row => ({ state: 'next', reason });
/** All that a permission can say and still be no gap. A state that nobody can read is one (L53, rule 14). */
const GIVEN: readonly string[] = ['ok', 'not_needed'];

/**
 * The row "Permissions" of "Set up": what macOS still has to be asked for, of the namespaces that full access turns on.
 * The owner gives each in the window of Xinu Host. A switch that is off there is their choice and no gap.
 */
export function permissionsRow(manifest: Manifest, health: HealthResult | null): Row {
  const wanted = manifest.on.flatMap((r) => (r.kind === 'namespace' && r.machines !== 'node' ? [r] : []));
  if (wanted.length === 0) return { state: 'done' };
  if (health === null) return next('Xinu Host on the Mac does not answer. Open it there.');
  const missing = wanted.filter(({ namespace }) => {
    const seen = health.namespaces.find((n) => n.name === namespace);
    return seen === undefined || !GIVEN.includes(seen.permission);
  });
  if (missing.length === 0) return { state: 'done' };
  const count = missing.length === 1 ? 'One permission is' : `${missing.length} permissions are`;
  return next(`${count} still to give. Open "Permissions" in Xinu Host on the Mac.`);
}

/** The row "Access": done once the owner has chosen, whichever it was. A yes that no longer counts is asked for again. */
export function accessRow(r: Reader): Row {
  const item = findItem(r, 'thing_setting', FULL_ACCESS);
  if (item === null) return next('Choose whether bots ask you first, or work with full access.');
  const isAskFirst = item.value === ASK_FIRST;
  if (isAskFirst || countingAccess(item.key, item.value, item.trust) !== ASK_FIRST) return { state: 'done' };
  return next('Your signature for full access no longer counts, so bots ask first. Choose again.');
}
