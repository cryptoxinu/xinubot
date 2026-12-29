import type { ActionContent, Json, OwnerLimit, OwnerSigned, SignedEarlier } from '@xinu/proto';
import {
  actionDigest,
  canonicalJson,
  parseSignedBody,
  sha256Hex,
  verifySignature,
} from '@xinu/proto/signing';
import { countingAccess, isAccessKey, isWideAccess, SEND_KEY } from './access-items.ts';
import { type Reader, epochOf, findRun, isActive } from '../engine/rows.ts';
import type { Run } from '../engine/types.ts';
import type { Tx } from '../store/index.ts';
import { sameJson } from './case.ts';
import { SIGNS_RULES, type SignedBody, revisionOf, untoldBefore } from './earlier.ts';
import {
  DEFAULT_REPLIES,
  DEFAULT_UNDO_SECONDS,
  FIRST_BOT,
  type HostRule,
  MAX_REPLIES,
  MAX_UNDO_SECONDS,
  NAMED_LIMIT,
  REPLIES_PER_DAY,
  closedValue,
  heardFrom,
  hostRule,
  isListOfFirst,
  isSilent,
  isWidening,
  missingRules,
} from './host-view.ts';
import { isOff, narrower } from './narrower.ts';

export { DEFAULT_REPLIES, DEFAULT_UNDO_SECONDS, FIRST_BOT, MAX_REPLIES, MAX_UNDO_SECONDS, REPLIES_PER_DAY };

/** Accepted risk 20: the item by which a key of the Mac that runs Xinu Host counts (rule 28). */
export const HOST_APPROVAL = 'mac_approval_on_host';

/** What `policy_items.signature` keeps: the signature, and the text whose digest was signed. */
export interface KeptSignature extends Pick<OwnerSigned, 'body' | 'keyId' | 'signature'> {
  /** Absent for a large change: then it is that of the proposal which the body names. */
  diff?: string;
  /** Of a bot that the owner made by approving an action: that action. Its text is `diff`. */
  action?: ActionContent;
  /** What was signed for this rule before it, when Xinu Host had not heard of all of that. */
  earlier?: SignedEarlier;
}

/**
 * `false`: unsigned or altered. `lapsed`: the owner signed it, with a key or before a restore that ended it. `unheard`:
 * signed, and Xinu Host has not said that it is the newest. `old`: Xinu Host knows another as the newest, so the value is
 * not that of the row but the one that lets the least happen.
 */
export type Trust = 'in_force' | 'lapsed' | 'unheard' | 'old' | false;
export interface PolicyItem {
  key: string;
  value: unknown;
  trust: Trust;
  /** What was signed last lets more happen than this value, and Xinu Host has not heard of it yet. */
  waits?: true;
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
       ORDER BY rowid DESC LIMIT 1`,
    )
    .get([kind, key]);
  if (row === undefined) {
    if (missingRules(r, { kind, key }).length > 0)
      return { key, value: closedValue(kind, key), trust: 'old' };
    const [kept] = isSilent(r) ? takenAway(hostRule(r, kind, key), { kind, key }) : [];
    return kept ?? null;
  }
  const value = JSON.parse(String(row['value'])) as Json;
  const { trust } = check(r, { kind, key, value, signature: row['signature'] });
  return { key, ...standing(r, { kind, key, value }, trust) };
}
type Standing = Pick<PolicyItem, 'trust' | 'waits'> & { value: Json };
/**
 * What of an item can stand at all. Of one whose place a newer one has, only what lets the least happen. Of one that was
 * signed just now while Xinu Host is silent, what lets no more happen than before.
 */
function standing(r: Reader, i: Omit<Stored, 'signature'>, trust: Trust): Standing {
  if (trust === 'old') return { trust, value: closedValue(i.kind, i.key) ?? i.value };
  const newest = trust === 'unheard' ? hostRule(r, i.kind, i.key) : null;
  if (newest === null || newest.told) return { trust, value: i.value };
  const value = narrower(i.kind, i.key, newest.before, i.value);
  if (value === undefined) return { trust, value: i.value };
  return { trust: 'in_force', value, ...(sameJson(value, i.value) ? {} : { waits: true }) };
}
/** What stays of a rule that was signed away while Xinu Host is silent, where the bots could do more without it. */
function takenAway(
  rule: HostRule | null,
  { kind, key }: { kind: string; key: string },
): (Standing & { key: string })[] {
  if (rule === null || rule.told || !rule.removed) return [];
  const value = narrower(kind, key, rule.before, undefined);
  return value === undefined ? [] : [{ key, value, trust: 'in_force', waits: true }];
}

/**
 * For an item that lets a bot do more than without it: its value, and undefined unless the owner's signature on
 * exactly this counts at this moment. Whoever reads such an item reads it here, each time (SH-14).
 */
export function signedItem(r: Reader, kind: string, key: string): unknown {
  const item = findItem(r, kind, key);
  return item?.trust === 'in_force' ? item.value : undefined;
}

/**
 * Which signing it is that counts here, and when it was: each has an id of its own, also when it says the same as the one
 * before it.
 */
export function signingOf(r: Reader, kind: string, key: string): { id: string; at: number } | null {
  if (signedItem(r, kind, key) === undefined) return null;
  const row = r
    .prepare(
      `SELECT id, created_at FROM policy_items WHERE kind = ? AND key = ? AND state = 'in_force'
       ORDER BY rowid DESC LIMIT 1`,
    )
    .get([kind, key]);
  return row === undefined ? null : { id: String(row['id']), at: Number(row['created_at']) };
}

/** Whether a key of the Mac that runs Xinu Host counts. Unset is no. */
export const hostMayApprove = (r: Reader): boolean =>
  signedItem(r, 'thing_setting', HOST_APPROVAL) === 'allow';

type Signer = { counts: boolean; deviceId: string };
/** Whose key made this signature, and whether that key counts now; null when nobody's did. */
export function signerOf(
  r: Reader,
  kept: Pick<KeptSignature, 'body' | 'keyId' | 'signature'>,
  key: string,
): Signer | null {
  const row = r
    .prepare(
      `SELECT k.pub, k.state, d.id, d.state AS device, d.host_installed, d.is_owners FROM approval_keys k
       JOIN devices d ON d.id = k.device_id WHERE k.key_id = ?`,
    )
    .get([kept.keyId]);
  if (row === undefined || !verifySignature(kept.body, kept.signature, String(row['pub']))) return null;
  // A key of that Mac counts by this item alone, so it can never vouch for the item.
  const hostCounts = row['host_installed'] !== 1 || (key !== HOST_APPROVAL && hostMayApprove(r));
  const isTheirs = row['device'] === 'enrolled' && row['is_owners'] === 1;
  const counts = row['state'] === 'active' && isTheirs && hostCounts;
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
interface Genuine extends Checked {
  digest: string;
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

/** The signature, and whether Xinu Host, which keeps the newest of each rule for itself, knows this one as that. */
function check(r: Reader, i: Stored): Checked {
  const own = checkSignature(r, i);
  const by = heardFrom(r);
  if (by === 'nobody') return own;
  const { trust, revision } = own;
  const newest = hostRule(r, i.kind, i.key);
  const genuine = 'digest' in own ? own : null;
  if (newest !== null && (newest.closed !== null || genuine?.digest !== newest.digest)) {
    // Nobody is robbed of anything by an unsigned row that lets the least happen, or that stands where nothing is signed.
    const isHarmless =
      genuine === null &&
      (newest.removed ||
        (i.kind === 'thing_setting' && i.key.startsWith('skill:') && isOff(i.value)) ||
        canonicalJson(i.value) === canonicalJson(closedValue(i.kind, i.key) ?? null));
    if (!isHarmless) return { trust: 'old', revision };
  }
  if (trust !== 'in_force') return { trust, revision };
  // What was signed just now counts at once, unless Xinu Host does not answer.
  const isKnown =
    by === 'host' && newest !== null && genuine?.digest === newest.digest && (newest.told || !isSilent(r));
  return { trust: isKnown ? 'in_force' : 'unheard', revision };
}

function checkSignature(r: Reader, i: Stored): Checked | Genuine {
  if (typeof i.signature !== 'string') return UNSIGNED;
  try {
    const kept = JSON.parse(i.signature) as KeptSignature;
    const body = parseSignedBody(kept.body, SIGNS_RULES);
    const says = saysSo(r, body, kept, i);
    const signer = signerOf(r, kept, i.key);
    if (!says || signer === null || body.deviceId !== signer.deviceId) return UNSIGNED;
    return {
      trust: signer.counts && body.epoch === epochOf(r) ? 'in_force' : 'lapsed',
      revision: revisionOf(body),
      digest: sha256Hex(kept.body),
    };
  } catch {
    return UNSIGNED;
  }
}

/** A limit is signed by itself and not as a line of a change. */
const saysLimit = (body: OwnerLimit, i: Stored): boolean =>
  i.kind === 'limit' &&
  limitKey(body.limit, body.runId) === i.key &&
  canonicalJson(i.value) === canonicalJson({ ceilingMicro: body.ceilingMicro });
/** How the text begins with which the owner is asked for a new bot. */
export const newBotLine = (slug: string): string => `A new bot: ${slug}\n`;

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

/**
 * In the transaction that puts a rule in force, or takes it away, by a signature that the owner has given just now, and
 * before the row of the earlier one goes: from here on it is the newest in this process. Xinu Host is told after the
 * commit, and what it says then takes its place. Gives what the row has to keep of the signature.
 */
export function noteSigned<T extends { body: string }>(
  t: Tx,
  i: { kind: string; key: string; value: Json },
  given: T,
): T & { earlier?: SignedEarlier } {
  const { body } = given;
  const signed = parseSignedBody(body, SIGNS_RULES);
  const earlier = untoldBefore(t, i.kind, i.key);
  const last = hostRule(t, i.kind, i.key);
  const run = runOf(t, i);
  const now = run === null ? effective(t, i.kind, i.key) : { ceilingMicro: runLimit(t, run) };
  // Of two that it has not heard of, the first may have let more happen already. Not where a word came after it.
  const isUnheard = last?.told === false && !isOverruled(t, i.kind, i.key);
  const before = isUnheard ? narrower(i.kind, i.key, last.before, now) : now;
  t.prepare(
    `INSERT INTO host_rules (kind, key, epoch, revision, digest, removed, told, before) VALUES (?, ?, ?, ?, ?, ?, 0, ?)
     ON CONFLICT (kind, key) DO UPDATE SET epoch = excluded.epoch, digest = excluded.digest,
       removed = excluded.removed, told = 0, closed = NULL, before = excluded.before,
       revision = iif(epoch = excluded.epoch, max(revision, excluded.revision), excluded.revision)`,
  ).run([
    ...[i.kind, i.key, signed.epoch, revisionOf(signed), sha256Hex(body), i.value === null ? 1 : 0],
    before === undefined ? null : JSON.stringify(before),
  ]);
  return earlier === undefined ? given : { ...given, earlier };
}
/** What a rule comes down to at this moment; undefined when it is as if nothing were set. */
export function effective(r: Reader, kind: string, key: string): Json | undefined {
  if (kind !== 'limit') return countingValue(r, kind, key);
  const item = findItem(r, kind, key);
  return item === null || (isWidening(key) && item.trust !== 'in_force') ? undefined : (item.value as Json);
}

const SYSTEM_LIMITS = ['day', 'month', 'unattended_day'];
/** The key under which the budget reads a limit, or null when there is none like it. A raise for one run names it. */
export function limitKey(limit: string, runId: string | undefined): string | null {
  if (limit === 'run') return runId === undefined ? limit : `run:${runId}`;
  return runId === undefined && (SYSTEM_LIMITS.includes(limit) || NAMED_LIMIT.test(limit)) ? limit : null;
}

/**
 * What this limit holds spending to, and null for one that is not set. One that widens counts only as the owner signed
 * it. One that only narrows holds as it stands, for without it there would be none, and as zero when nobody can read it.
 */
export function ceilingOf(r: Reader, key: string): number | null {
  const item = findItem(r, 'limit', key);
  if (item === null || (isWidening(key) && item.trust !== 'in_force')) return null;
  return statedCeiling(item.value);
}
/** The number of the last event before this limit was signed: a message with a higher one came after it. */
export const signedSeq = (r: Reader, key: string): number =>
  Number(
    r
      .prepare(
        `SELECT seq FROM policy_items WHERE kind = 'limit' AND key = ? AND state = 'in_force'
         ORDER BY rowid DESC LIMIT 1`,
      )
      .get([key])?.['seq'] ?? 0,
  );
/** Whether the owner has said another limit for this run since they signed one. */
const isSaidSince = (r: Reader, run: Run): boolean => signedSeq(r, `run:${run.id}`) < (run.limitSeq ?? 0);
/**
 * What this run may spend: the latest word of the owner on it, up or down, whether they signed it or said it. Without one,
 * what it was given.
 */
export function runLimit(r: Reader, run: Run): number {
  const signed = isSaidSince(r, run) ? null : ceilingOf(r, `run:${run.id}`);
  return signed ?? run.budgetMicro;
}
/** The run whose own limit this rule is. */
const runOf = (r: Reader, { kind, key }: { kind: string; key: string }): Run | null =>
  kind === 'limit' && key.startsWith('run:') ? findRun(r, key.slice('run:'.length)) : null;
/** What spending is held to under this key now, by a signature or by a word. Null: by nothing. */
export function limitNow(r: Reader, key: string): number | null {
  const run = runOf(r, { kind: 'limit', key });
  return run === null ? ceilingOf(r, key) : runLimit(r, run);
}
/** Whether what the owner has said since they signed this rule counts in its place. */
export function isOverruled(r: Reader, kind: string, key: string): boolean {
  const run = runOf(r, { kind, key });
  return run !== null && isSaidSince(r, run);
}
/** Whether more may be spent under this ceiling than under what counts now. */
export function raises(r: Reader, key: string, ceilingMicro: number): boolean {
  const now = limitNow(r, key);
  return now === null ? isWidening(key) : ceilingMicro > now;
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

/** How long a send waits for "Undo". A time that the owner did not sign can only be longer than the usual one. */
export function undoSeconds(r: Reader): number {
  const item = findItem(r, 'thing_setting', 'undo_seconds');
  const set = item?.value;
  if (typeof set !== 'number' || !Number.isInteger(set) || set < 0 || set > MAX_UNDO_SECONDS)
    return DEFAULT_UNDO_SECONDS;
  return item?.trust === 'in_force' ? set : Math.max(set, DEFAULT_UNDO_SECONDS);
}

/** How many messages of a day go by the rules alone. A number that the owner did not sign can only be lower than the usual one. */
export function repliesPerDay(r: Reader): number {
  const item = findItem(r, 'thing_setting', REPLIES_PER_DAY);
  const set = item?.value;
  if (item === null) return DEFAULT_REPLIES;
  if (typeof set !== 'number' || !Number.isInteger(set) || set < 0 || set > MAX_REPLIES) return 0;
  return item.trust === 'in_force' ? set : Math.min(set, DEFAULT_REPLIES);
}

export interface ItemInForce extends Checked {
  id: string;
  kind: string;
  key: string;
  value: Json;
  since: number;
  waits?: true;
}
/** Everything that stands as in force, or all `of` one kind, the newest of each key, with what its signature is worth and its revision. */
export function itemsInForce(r: Reader, of?: string): ItemInForce[] {
  const rows = r
    .prepare(
      `SELECT id, kind, key, value, signature, created_at FROM policy_items
       WHERE state = 'in_force' AND kind = ifnull(?, kind) ORDER BY kind, key, rowid`,
    )
    .all([of ?? null]);
  const newest = new Map(rows.map((x) => [`${String(x['kind'])} ${String(x['key'])}`, x]));
  const there = [...newest.values()].map((x): ItemInForce => {
    const [kind, key] = [String(x['kind']), String(x['key'])];
    const value = JSON.parse(String(x['value'])) as Json;
    const checked = check(r, { kind, key, value, signature: x['signature'] });
    return {
      ...{ id: String(x['id']), kind, key, since: Number(x['created_at']) },
      ...{ ...checked, ...standing(r, { kind, key, value }, checked.trust) },
    };
  });
  const missing = missingRules(r, of === undefined ? undefined : { kind: of }).map(
    ({ kind, key }): ItemInForce => ({
      ...{ id: `${kind}:${key}`, kind, key, value: closedValue(kind, key) ?? null, since: 0 },
      ...{ trust: 'old', revision: null },
    }),
  );
  const kept = isSilent(r) ? signedAway(r, of) : [];
  return [...there, ...missing, ...kept];
}

const signedAway = (r: Reader, of?: string): ItemInForce[] =>
  r
    .prepare('SELECT kind, key FROM host_rules WHERE told = 0 AND removed = 1 AND kind = ifnull(?, kind)')
    .all([of ?? null])
    .flatMap((x) => {
      const [kind, key] = [String(x['kind']), String(x['key'])];
      return takenAway(hostRule(r, kind, key), { kind, key }).map((i) => ({
        ...{ id: `${kind}:${key}`, kind, since: 0, revision: null, ...i },
      }));
    });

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
  if (trust === 'old') return closedValue(kind, key);
  if (kind === 'thing_setting') {
    if (key === 'undo_seconds') return Math.max(Number(value) || 0, DEFAULT_UNDO_SECONDS);
    if (key === REPLIES_PER_DAY) return Math.min(Number(value) || 0, DEFAULT_REPLIES);
    if (isAccessKey(key) || SEND_KEY.test(key)) return countingAccess(key, value, trust);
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

const TOOLS_KEY = /\.tools\.allow$/;
/**
 * Whether an item of a bot counts with what its signature is worth now. One whose signature has ended gives nothing. A
 * list of the first bot only takes away from what it has without any, so that one goes on.
 */
export const botItemCounts = (key: string, trust: Trust): boolean =>
  trust === 'in_force' || ((trust === 'lapsed' || trust === 'unheard') && isListOfFirst(key));
/** Whether an item of these kinds counts for nothing, or for less than it says, because of its signature. */
export function isBroken(r: Reader, { kind, key, value, trust, waits }: ItemInForce): boolean {
  if (trust === 'in_force') return waits === true;
  if (trust === 'old' && kind !== 'limit') return true;
  switch (kind) {
    case 'thing_setting':
      // A block or a question only takes away, and so does a longer time to undo.
      if (key === 'undo_seconds') return typeof value === 'number' && value < DEFAULT_UNDO_SECONDS;
      if (key === REPLIES_PER_DAY) return typeof value === 'number' && value > DEFAULT_REPLIES;
      if (isAccessKey(key) || SEND_KEY.test(key)) return isWideAccess(value);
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
      return isWidening(key) || trust === false || trust === 'old';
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
