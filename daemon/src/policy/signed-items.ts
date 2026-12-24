import type { ActionContent, Json, OwnerLimit, OwnerSigned } from '@xinu/proto';
import {
  actionDigest,
  canonicalJson,
  parseSignedBody,
  sha256Hex,
  verifySignature,
} from '@xinu/proto/signing';
import { type Reader, epochOf, findRun, isActive } from '../engine/rows.ts';

/** Accepted risk 20: the item by which a key of the Mac that runs Xinu Host counts (rule 28). */
export const HOST_APPROVAL = 'mac_approval_on_host';

/** What `policy_items.signature` keeps: the signature, and the text whose digest was signed. */
export interface KeptSignature extends Pick<OwnerSigned, 'body' | 'keyId' | 'signature'> {
  /** Absent for a large change: then it is that of the proposal which the body names. */
  diff?: string;
  /** Of a bot that the owner made by approving an action: that action. Its text is `diff`. */
  action?: ActionContent;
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

/**
 * Texts whose digest is known, by it: what such a text says cannot change. A change of two hundred items is one text, and
 * would else be read and hashed for each of them at every look.
 */
const texts = new Map<string, SignedText>();
const KEPT_TEXTS = 32;
interface SignedText {
  text: string;
  /** Its lines, by what stands before the first colon. */
  lines: ReadonlyMap<string, string[]>;
}
/** The text that was signed by this digest. Null when it is not there, or is another one now. */
function signedText(r: Reader, digest: string, kept: KeptSignature, pendingId?: string): SignedText | null {
  const known = texts.get(digest);
  if (known !== undefined) return kept.diff === undefined || kept.diff === known.text ? known : null;
  const row =
    kept.diff !== undefined || pendingId === undefined
      ? kept.diff
      : r.prepare('SELECT diff FROM proposals WHERE id = ?').get([pendingId])?.['diff'];
  if (typeof row !== 'string' || sha256Hex(row) !== digest) return null;
  const lines = new Map<string, string[]>();
  for (const line of row.split('\n')) {
    const about = line.slice(0, line.indexOf(': '));
    lines.set(about, [...(lines.get(about) ?? []), line]);
  }
  const [oldest] = texts.keys();
  if (texts.size >= KEPT_TEXTS && oldest !== undefined) texts.delete(oldest);
  texts.set(digest, { text: row, lines });
  return { text: row, lines };
}

function check(r: Reader, i: Stored): Checked {
  if (typeof i.signature !== 'string') return UNSIGNED;
  try {
    const kept = JSON.parse(i.signature) as KeptSignature;
    const body = parseSignedBody(kept.body, ['policy', 'limit', 'proposal', 'approval']);
    const says = saysSo(r, body, kept, i);
    const signer = signerOf(r, kept, i.key);
    if (!says || signer === null || body.deviceId !== signer.deviceId) return UNSIGNED;
    return {
      trust: signer.counts && body.epoch === epochOf(r) ? 'in_force' : 'lapsed',
      // The body of a limit names no version of the policy, and no two are signed at one time.
      // What a bot begins with comes before every change of it.
      revision: body.kind === 'limit' ? body.expiresAt : body.kind === 'policy' ? body.policyVersion + 1 : 0,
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
/** How the text begins with which the owner is asked for a new bot. */
export const newBotLine = (slug: string): string => `A new bot: ${slug}\n`;

type SignedBody = ReturnType<typeof parseSignedBody<'policy' | 'limit' | 'proposal' | 'approval'>>;
function saysSo(r: Reader, body: SignedBody, kept: KeptSignature, i: Stored): boolean {
  if (body.kind === 'limit') return saysLimit(body, i);
  if (i.kind === 'limit') return false;
  const { action } = kept;
  const digest = body.kind === 'approval' ? action?.payloadSha256 : body.diffDigest;
  if (digest === undefined) return false;
  const signed = signedText(r, digest, kept, body.kind === 'policy' ? body.pendingId : undefined);
  if (signed?.lines.get(`${i.kind} ${i.key}`)?.some((line) => saysItem(line, i)) !== true) return false;
  if (body.kind === 'policy') return true;
  // The proposal of a skill whose card held its whole new text and this setting of it.
  if (i.kind === 'thing_setting') return i.key.startsWith('skill:') && body.kind === 'proposal';
  // The rest is how a new bot comes: in a proposal, or in the one action that makes bots.
  if (i.kind !== 'bot_permission' || !signed.text.startsWith(newBotLine(i.key.split('.', 1)[0] ?? '')))
    return false;
  if (body.kind === 'proposal') return true;
  return (
    action?.tool === 'bot_admin' && action.operation === 'create' && body.digest === actionDigest(action)
  );
}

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

/** Whether a line of a signed text puts this item in force. */
export function saysItem(line: string, i: Pick<Stored, 'kind' | 'key' | 'value'>): boolean {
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
  if (kind === 'bot_permission') {
    if (botItemCounts(key, trust)) return value;
    return trust === false && TOOLS_KEY.test(key) ? [] : undefined;
  }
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

/** The bot that every installation begins with. It has both spaces and may ask for any tool before anything is signed. */
export const FIRST_BOT = 'primary';
const TOOLS_KEY = /\.tools\.allow$/;
const isListOfFirst = (key: string): boolean =>
  key === `${FIRST_BOT}.tools.allow` || key === `${FIRST_BOT}.spaces`;
/**
 * Whether an item of a bot counts with what its signature is worth now. One whose signature has ended gives nothing. A
 * list of the first bot only takes away from what it has without any, so that one goes on.
 */
export const botItemCounts = (key: string, trust: Trust): boolean =>
  trust === 'in_force' || (trust === 'lapsed' && isListOfFirst(key));
/** Whether an item of these kinds counts for nothing, or for less than it says, because of its signature. */
export function isBroken(r: Reader, { kind, key, value, trust }: ItemInForce): boolean {
  if (trust === 'in_force') return false;
  switch (kind) {
    case 'thing_setting':
      // A block or a question only takes away, and so does a longer time to undo.
      if (key === 'undo_seconds') return typeof value === 'number' && value < DEFAULT_UNDO_SECONDS;
      return value === 'allow' || value === false;
    case 'bot_permission':
      // So does a list of the first bot.
      return !botItemCounts(key, trust) && !(Array.isArray(value) && value.length === 0);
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

/** What the owner once signed for bots and what gives them nothing now, as its signature has ended since. */
export const endedRights = (r: Reader): { kind: 'bot_permission'; key: string; value: Json }[] =>
  itemsInForce(r, 'bot_permission')
    .filter((i) => i.trust === 'lapsed' && isBroken(r, i))
    .map(({ key, value }) => ({ kind: 'bot_permission', key, value }));
