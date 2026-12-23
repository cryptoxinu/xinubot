import type { Json, OwnerSigned } from '@xinu/proto';
import { canonicalJson, parseSignedBody, sha256Hex, verifySignature } from '@xinu/proto/signing';
import { type Reader, epochOf } from '../engine/rows.ts';

/** Accepted risk 20: the item by which a key of the Mac that runs Xinu Host counts (rule 28). */
export const HOST_APPROVAL = 'mac_approval_on_host';

/** What `policy_items.signature` keeps: the signature, and the text whose digest was signed. */
export interface KeptSignature extends Pick<OwnerSigned, 'body' | 'keyId' | 'signature'> {
  diff: string;
}

/** `false`: unsigned or altered. `lapsed`: the owner signed it, with a key or before a restore that ended it. */
export type Trust = 'in_force' | 'lapsed' | false;
export interface PolicyItem {
  key: string;
  value: unknown;
  trust: Trust;
}

export const shown = (v: Json | undefined): string =>
  v === undefined || v === null ? 'not set' : canonicalJson(v);
const LOOSENS = ' (loosens)';
/** The line that the owner reads, and signs by its digest, for one item of a change. */
export const itemLine = (kind: string, key: string, before: Json | undefined, after: Json, more: boolean) =>
  `${kind} ${key}: ${shown(before)} -> ${shown(after)}${more ? LOOSENS : ''}`;

/** The item in force, with what its signature is worth now. */
export function findItem(r: Reader, kind: string, key: string): PolicyItem | null {
  const row = r
    .prepare(
      `SELECT value, signature FROM policy_items WHERE kind = ? AND key = ? AND state = 'in_force'
       ORDER BY created_at DESC, rowid DESC LIMIT 1`,
    )
    .get([kind, key]);
  if (row === undefined) return null;
  const value = JSON.parse(String(row['value'])) as Json;
  return { key, value, trust: trustOf(r, { kind, key, value, signature: row['signature'] }) };
}

/**
 * For an item that lets a bot do more than without it: its value, and undefined unless the owner's signature on
 * exactly this counts at this moment. Whoever reads such an item reads it here, each time (SH-14).
 */
export function signedItem(r: Reader, kind: string, key: string): unknown {
  const item = findItem(r, kind, key);
  return item?.trust === 'in_force' ? item.value : undefined;
}

/** Whether a key of the Mac that runs Xinu Host counts. Unset is no. */
export const hostMayApprove = (r: Reader): boolean =>
  signedItem(r, 'thing_setting', HOST_APPROVAL) === 'allow';

function trustOf(r: Reader, i: { kind: string; key: string; value: Json; signature: unknown }): Trust {
  if (typeof i.signature !== 'string') return false;
  try {
    const kept = JSON.parse(i.signature) as KeptSignature;
    const body = parseSignedBody(kept.body, ['policy']);
    const signer = r
      .prepare(
        `SELECT k.pub, k.state, d.id, d.state AS device, d.host_installed FROM approval_keys k
         JOIN devices d ON d.id = k.device_id WHERE k.key_id = ?`,
      )
      .get([kept.keyId]);
    const isGenuine =
      signer !== undefined &&
      verifySignature(kept.body, kept.signature, String(signer['pub'])) &&
      body.deviceId === signer['id'] &&
      body.diffDigest === sha256Hex(kept.diff) &&
      kept.diff.split('\n').some((line) => saysItem(line, i));
    if (!isGenuine) return false;
    // A key of that Mac counts by this item alone, so it can never vouch for the item.
    const hostCounts = signer['host_installed'] !== 1 || (i.key !== HOST_APPROVAL && hostMayApprove(r));
    const counts = signer['state'] === 'active' && signer['device'] === 'enrolled' && hostCounts;
    return counts && body.epoch === epochOf(r) ? 'in_force' : 'lapsed';
  } catch {
    return false;
  }
}

function saysItem(line: string, i: { kind: string; key: string; value: Json }): boolean {
  const said = line.endsWith(LOOSENS) ? line.slice(0, -LOOSENS.length) : line;
  return said.startsWith(`${i.kind} ${i.key}: `) && said.endsWith(` -> ${shown(i.value)}`);
}

const TOOLS_KEY = /\.tools\.allow$/;
/** The items in force that count for nothing, or for less than they say, because of their signature. */
export function brokenItems(r: Reader): string[] {
  return r
    .prepare(
      `SELECT DISTINCT kind, key FROM policy_items WHERE state = 'in_force' AND kind IN ('thing_setting', 'bot_permission')
       ORDER BY kind, key`,
    )
    .all()
    .map((x) => ({ kind: String(x['kind']), key: String(x['key']) }))
    .filter(({ kind, key }) => {
      const item = findItem(r, kind, key);
      if (item === null || item.trust === 'in_force') return false;
      // A block or a question only takes away, and so does a list of tools as long as it is the signed one.
      if (kind === 'thing_setting') return item.value === 'allow';
      return !TOOLS_KEY.test(key) || item.trust === false;
    })
    .map(({ key }) => key);
}
