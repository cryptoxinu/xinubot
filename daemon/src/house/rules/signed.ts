import type { OwnerProposal, OwnerSigned } from '@xinu/proto';
import { type Reader, epochOf } from '../../engine/rows.ts';
import { readMeta, writeMeta } from '../../gateway/meta.ts';
import type { AutomationId } from '../../scheduler/automation.ts';
import type { Tx } from '../../store/index.ts';

/** What the owner signed when they turned a rule on that opens something (R-709): their words and all that they read. */
export interface SignedRule {
  authority: OwnerSigned;
  sheet: string;
}

const keyOf = ({ bot, slug }: AutomationId): `house_rule:${string}` => `house_rule:${bot}/${slug}`;

export function keepSigned(t: Tx, id: AutomationId, { authority, sheet }: SignedRule, now: number): void {
  // What was signed for a rule that is gone opens nothing, and is of no more use.
  t.prepare(
    `DELETE FROM meta WHERE key GLOB 'house_rule:*' AND NOT EXISTS (
       SELECT 1 FROM automations a WHERE meta.key = 'house_rule:' || a.bot || '/' || a.slug)`,
  ).run([]);
  const { keyId, body, signature } = authority;
  writeMeta(t, keyOf(id), { authority: { keyId, body, signature }, sheet }, now);
}

/** The same as long as its key and the data are those of then, as with "Always" for a thing. */
export function signedFor(r: Reader, id: AutomationId): SignedRule | null {
  const kept = readMeta<{
    authority: { keyId: string; body: string; signature: string };
    sheet: string;
  } | null>(r, keyOf(id), null);
  if (kept === null) return null;
  const isActive = r
    .prepare(
      `SELECT 1 AS n FROM approval_keys k JOIN devices d ON d.id = k.device_id
       WHERE k.key_id = ? AND k.state = 'active' AND d.state = 'enrolled' AND d.is_owners = 1`,
    )
    .get([kept.authority.keyId]);
  const { epoch } = JSON.parse(kept.authority.body) as OwnerProposal;
  return isActive !== undefined && epoch === epochOf(r) ? kept : null;
}
