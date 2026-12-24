import type { Json, OwnerLimit, OwnerPolicy, OwnerSigned } from '@xinu/proto';
import { canonicalJson, parseSignedBody, sha256Hex, verifySignature } from '@xinu/proto/signing';
import { type Reader, epochOf, findRun, isActive } from '../engine/rows.ts';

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

type Signer = { counts: boolean; deviceId: string };
/** Whose key made this signature, and whether that key counts now; null when nobody's did. */
function signerOf(
  r: Reader,
  kept: Pick<KeptSignature, 'body' | 'keyId' | 'signature'>,
  key: string,
): Signer | null {
  const row = r
    .prepare(
      `SELECT k.pub, k.state, d.id, d.state AS device, d.host_installed FROM approval_keys k
       JOIN devices d ON d.id = k.device_id WHERE k.key_id = ?`,
    )
    .get([kept.keyId]);
  if (row === undefined || !verifySignature(kept.body, kept.signature, String(row['pub']))) return null;
  // A key of that Mac counts by this item alone, so it can never vouch for the item.
  const hostCounts = row['host_installed'] !== 1 || (key !== HOST_APPROVAL && hostMayApprove(r));
  const counts = row['state'] === 'active' && row['device'] === 'enrolled' && hostCounts;
  return { counts, deviceId: String(row['id']) };
}

interface Stored {
  kind: string;
  key: string;
  value: Json;
  signature: unknown;
}
interface Checked {
  trust: Trust;
  /** Grows with every change that the owner signs for one kind and key. Null without a genuine signature. */
  revision: number | null;
}
const UNSIGNED: Checked = { trust: false, revision: null };

function check(r: Reader, i: Stored): Checked {
  if (typeof i.signature !== 'string') return UNSIGNED;
  try {
    const kept = JSON.parse(i.signature) as KeptSignature;
    const body = parseSignedBody(kept.body, ['policy', 'limit']);
    const says = body.kind === 'limit' ? saysLimit(body, i) : saysChange(body, kept, i);
    const signer = signerOf(r, kept, i.key);
    if (!says || signer === null || body.deviceId !== signer.deviceId) return UNSIGNED;
    return {
      trust: signer.counts && body.epoch === epochOf(r) ? 'in_force' : 'lapsed',
      // The body of a limit names no version of the policy, and no two are signed at one time.
      revision: body.kind === 'limit' ? body.expiresAt : body.policyVersion + 1,
    };
  } catch {
    return UNSIGNED;
  }
}
const trustOf = (r: Reader, i: Stored): Trust => check(r, i).trust;

/** A limit is signed by itself and not as a line of a change. */
const saysLimit = (body: OwnerLimit, i: Stored): boolean =>
  i.kind === 'limit' &&
  limitKey(body.limit, body.runId) === i.key &&
  canonicalJson(i.value) === canonicalJson({ ceilingMicro: body.ceilingMicro });
const saysChange = (body: OwnerPolicy, kept: KeptSignature, i: Stored): boolean =>
  i.kind !== 'limit' &&
  body.diffDigest === sha256Hex(kept.diff) &&
  kept.diff.split('\n').some((line) => saysItem(line, i));

const SYSTEM_LIMITS = ['day', 'month', 'unattended_day'];
const NAMED_LIMIT = /^(?:bot_day:[\w-]{1,64}|automation:[\w-]{1,64}\/[\w-]{1,64})$/;
/** The key under which the budget reads a limit, or null when there is none like it. A raise for one run names it. */
export function limitKey(limit: string, runId: string | undefined): string | null {
  if (limit === 'run') return runId === undefined ? limit : `run:${runId}`;
  return runId === undefined && (SYSTEM_LIMITS.includes(limit) || NAMED_LIMIT.test(limit)) ? limit : null;
}

/** Limits that let more happen than without them: no money goes out before `day` and `month` are set. */
const isWidening = (key: string): boolean => key === 'day' || key === 'month' || /^run(?::|$)/.test(key);
/**
 * What this limit holds spending to, and null for one that is not set. One that widens counts only as the owner signed
 * it. One that only narrows holds as it stands, for without it there would be none, and as zero when nobody can read it.
 */
export function ceilingOf(r: Reader, key: string): number | null {
  const item = findItem(r, 'limit', key);
  if (item === null || (isWidening(key) && item.trust !== 'in_force')) return null;
  return statedCeiling(item.value);
}
function statedCeiling(value: unknown): number {
  const { ceilingMicro } = (value ?? {}) as { ceilingMicro?: unknown };
  return typeof ceilingMicro === 'number' && ceilingMicro >= 0 ? ceilingMicro : 0;
}
/** The ceiling of a single run: the default of the engine, unless the owner signed another. Unsigned it can only be lower. */
export function runCeiling(r: Reader, byDefault: () => number): number {
  const item = findItem(r, 'limit', 'run');
  if (item?.trust === 'in_force') return statedCeiling(item.value);
  return item === null ? byDefault() : Math.min(byDefault(), statedCeiling(item.value));
}
/** The keys of the limits for a bot or an automation. */
export const narrowLimits = (r: Reader): string[] =>
  itemsInForce(r)
    .filter((i) => i.kind === 'limit' && NAMED_LIMIT.test(i.key))
    .map((i) => i.key);

export const DEFAULT_UNDO_SECONDS = 10;
export const MAX_UNDO_SECONDS = 30;
/** How long a send waits for "Undo". A time that the owner did not sign can only be longer than the usual one. */
export function undoSeconds(r: Reader): number {
  const item = findItem(r, 'thing_setting', 'undo_seconds');
  const set = item?.value;
  if (typeof set !== 'number' || !Number.isInteger(set) || set < 0 || set > MAX_UNDO_SECONDS)
    return DEFAULT_UNDO_SECONDS;
  return item?.trust === 'in_force' ? set : Math.max(set, DEFAULT_UNDO_SECONDS);
}

export interface ItemInForce extends Checked {
  id: string;
  kind: string;
  key: string;
  value: Json;
  since: number;
}
/** Everything that stands as in force, or all `of` one kind, the newest of each key, with what its signature is worth and its revision. */
export function itemsInForce(r: Reader, of?: string): ItemInForce[] {
  const rows = r
    .prepare(
      `SELECT id, kind, key, value, signature, created_at FROM policy_items
       WHERE state = 'in_force' AND kind = ifnull(?, kind) ORDER BY kind, key, created_at, rowid`,
    )
    .all([of ?? null]);
  const newest = new Map(rows.map((x) => [`${String(x['kind'])} ${String(x['key'])}`, x]));
  return [...newest.values()].map((x) => {
    const [kind, key] = [String(x['kind']), String(x['key'])];
    const value = JSON.parse(String(x['value'])) as Json;
    return {
      ...{ id: String(x['id']), kind, key, value, since: Number(x['created_at']) },
      ...check(r, { kind, key, value, signature: x['signature'] }),
    };
  });
}

function saysItem(line: string, i: Stored): boolean {
  const said = line.endsWith(LOOSENS) ? line.slice(0, -LOOSENS.length) : line;
  return said.startsWith(`${i.kind} ${i.key}: `) && said.endsWith(` -> ${shown(i.value)}`);
}

/** What an item counts as, whatever it says: undefined when it is as if it were not there. */
function counting({
  kind,
  key,
  value,
  trust,
}: Pick<ItemInForce, 'kind' | 'key' | 'value' | 'trust'>): Json | undefined {
  if (trust === 'in_force') return value;
  if (kind === 'thing_setting') {
    if (key === 'undo_seconds') return Math.max(Number(value) || 0, DEFAULT_UNDO_SECONDS);
    // "This Mac only" switched off by nobody is still on.
    if (value === false) return true;
    return value === 'allow' ? undefined : value;
  }
  if (kind === 'bot_permission' && TOOLS_KEY.test(key)) return trust === false ? [] : value;
  return undefined;
}
export const countingItems = (r: Reader, kind: string): { key: string; value: Json }[] =>
  itemsInForce(r).flatMap((i) => {
    const value = i.kind === kind ? counting(i) : undefined;
    return value === undefined ? [] : [{ key: i.key, value }];
  });
export function countingValue(r: Reader, kind: string, key: string): Json | undefined {
  const item = findItem(r, kind, key);
  return item === null ? undefined : counting({ ...item, kind, value: item.value as Json });
}

const TOOLS_KEY = /\.tools\.allow$/;
/** Whether an item of these kinds counts for nothing, or for less than it says, because of its signature. */
export function isBroken(r: Reader, { kind, key, value, trust }: ItemInForce): boolean {
  if (trust === 'in_force') return false;
  switch (kind) {
    case 'thing_setting':
      // A block or a question only takes away, and so does a longer time to undo.
      if (key === 'undo_seconds') return typeof value === 'number' && value < DEFAULT_UNDO_SECONDS;
      return value === 'allow' || value === false;
    case 'bot_permission':
      // So does a list of tools as long as it is the signed one.
      return !TOOLS_KEY.test(key) || trust === false;
    case 'provider_entry':
      return true;
    case 'limit': {
      // A raise for one run ends with the run.
      const run = key.startsWith('run:') ? findRun(r, key.slice('run:'.length)) : undefined;
      if (run === null || (run !== undefined && !isActive(run.state))) return false;
      return isWidening(key) || trust === false;
    }
    default:
      return false;
  }
}
/** The items in force that the owner has to hear of, for their signature is not worth what they say. */
export const brokenItems = (r: Reader): string[] =>
  itemsInForce(r)
    .filter((i) => isBroken(r, i))
    .map(({ key }) => key);
