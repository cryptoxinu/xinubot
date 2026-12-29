import { isDeepStrictEqual } from 'node:util';
import type {
  CardLimit,
  OwnerBody,
  OwnerSigned,
  VaultChoice,
  VaultChoiceRequest,
  VaultChooseParams,
  VaultChooseResult,
  VaultEnvelope,
  VaultHeld,
  VaultPlace,
  VaultScope,
} from '@xinu/proto';
import { type NoOrigin, faultOf, originOf } from '@xinu/proto/origin';
import { parseSignedBody } from '@xinu/proto/signing';
import { defineFaultPoints } from '../engine/fault.ts';
import { XinuError } from '../errors.ts';
import { checkSigned } from '../policy/keys.ts';
import type { AuditSink, Clock } from '../ports.ts';
import type { Row, SqlDriver, Tx } from '../store/index.ts';
import { chip } from './chip.ts';
import { type Open, noItem, openVersions, writeSettled } from './items.ts';
import { sealsFor } from './rekey.ts';
import { type Code, DEVICE_GONE, RENEWED, chosenSince, tellEnded } from './restore.ts';
import { vaultChanged } from './visibility.ts';

FAULT: defineFaultPoints('vault_choice', ['vault.choice_noted', 'vault.choice_held']);

type Reader = Pick<SqlDriver, 'prepare'>;
type Signed = Extract<OwnerBody, { kind: 'vault_choice' }>;

const RANK: Readonly<Record<VaultChoice, number>> = { never: 0, ask: 1, always: 2 };
const parsed = <T>(v: unknown): T => JSON.parse(String(v)) as T;

/**
 * The choice as it counts (R-265). "Always" is what the owner signed for this version of the item; without that signature
 * the row says "Ask me", whatever stands in it. Xinu Host keeps a record of its own and asks nobody here.
 */
export function choiceOf(r: Reader, row: Row): VaultChoice {
  const choice = row['choice'] as VaultChoice;
  if (choice !== 'always') return choice;
  const [body, keyId, signature] = [row['choice_body'], row['choice_key_id'], row['choice_signature']];
  if (typeof body !== 'string' || typeof keyId !== 'string' || typeof signature !== 'string') return 'ask';
  try {
    const signed = parseSignedBody(body, ['vault_choice']);
    checkSigned(r, { body, keyId, signature }, signed);
    const isIts =
      signed.item === row['id'] &&
      signed.version === Number(row['version']) &&
      signed.count <= Number(row['choice_count']);
    return isIts && signed.choice === 'always' ? 'always' : 'ask';
  } catch {
    return 'ask';
  }
}

/**
 * "Always" that was signed for another version than the one in force counts as "Ask me", and so does one whose device was
 * removed or has another key by now. A row that still says "Always" would keep that from the owner, so it says "Ask me"
 * from here on, also to Xinu Host, and they are told once. Which key it was stays there for `disownChoices`.
 */
export function remindOutdated(t: Tx): void {
  const rows = t
    .prepare(
      `SELECT id, version, choice_body, choice_key_id FROM vault_items
       WHERE choice = 'always' AND state <> 'removed' AND choice_body IS NOT NULL ORDER BY title, id`,
    )
    .all();
  const ended = new Map<Code, string[]>();
  for (const row of rows) {
    const item = String(row['id']);
    const why = endedBy(t, row);
    if (why === null) continue;
    t.prepare(
      `UPDATE vault_items SET choice = 'ask', choice_body = NULL, choice_signature = NULL,
         choice_count = choice_count + 1, choice_state = 'closing' WHERE id = ?`,
    ).run([item]);
    ended.set(why, [...(ended.get(why) ?? []), item]);
  }
  for (const [why, items] of ended) {
    tellEnded(t, why, items);
    for (const item of items) tell(t, item);
  }
}
/** Why "Always" is over for good. Null: it holds, or it may hold again, as when Xinu Host is silent for a while. */
function endedBy(r: Reader, row: Row): Code | null {
  try {
    const signed = parseSignedBody(String(row['choice_body']), ['vault_choice']);
    if (signed.item !== row['id']) return null;
    if (signed.version !== Number(row['version'])) return RENEWED;
  } catch {
    // Nothing that a device of the owner has signed, so it never was "Always".
    return null;
  }
  const isOver = r
    .prepare(
      `SELECT 1 FROM approval_keys k JOIN devices d ON d.id = k.device_id
       WHERE k.key_id = ? AND (k.state = 'retired' OR d.state = 'revoked')`,
    )
    .get([row['choice_key_id'] ?? null]);
  return isOver === undefined ? null : DEVICE_GONE;
}

/**
 * These devices were never the owner's. For which places and bots one of them signed "Always" is not offered to the owner
 * as what they chose before: they set it up anew on the page of the item.
 */
export function disownChoices(t: Tx, devices: readonly string[]): void {
  t.prepare(
    `UPDATE vault_items SET signed_scope = NULL, choice_key_id = NULL WHERE choice <> 'always' AND choice_body IS NULL
       AND choice_key_id IN (SELECT key_id FROM approval_keys WHERE device_id IN (SELECT value FROM json_each(?)))`,
  ).run([JSON.stringify(devices)]);
}

/** For which places and bots, as the row has it. */
export function scopeOf(row: Row): VaultScope {
  const bots = parsed<string | string[]>(row['bots']);
  const limit = row['card_limit'];
  return {
    ...{ places: parsed<VaultPlace[]>(row['places']), everyBot: !Array.isArray(bots) },
    bots: Array.isArray(bots) ? bots : [],
    ...(typeof limit === 'string' ? { limit: parsed<CardLimit>(limit) } : {}),
  };
}

/** What the owner wants of an item, and what Xinu Host needs to hold it. */
export interface Wanted {
  item: string;
  version: number;
  choice: VaultChoice;
  /** One more than the row had. Whatever comes with a lower number later is out of date (VK-4, VK-13). */
  count: number;
  scope: VaultScope;
  signed?: OwnerSigned;
  /** The versions that this Mac opens and that the choice closes. */
  closes: Open[];
  call: VaultChooseParams;
}

const itemRow = (r: Reader, item: string): Row => {
  const row = r.prepare("SELECT * FROM vault_items WHERE id = ? AND state <> 'removed'").get([item]);
  if (row === undefined) throw noItem();
  return row;
};
const envelopeOf = (r: Reader, item: string, version: number): VaultEnvelope =>
  parsed(
    r.prepare('SELECT envelope FROM vault_versions WHERE item_id = ? AND version = ?').get([item, version])?.[
      'envelope'
    ],
  );
const changed = (): XinuError =>
  new XinuError('conflict', 'This changed since you opened it. Look at it again.');

/** Every address in the one form that a page is compared with, or "Always" would hold for a place that nobody ever sees. */
function checkPlaces({ places, limit }: VaultScope): void {
  const origins = places.flatMap((p) => (p.kind === 'site' || p.kind === 'service' ? [p.origin] : []));
  for (const origin of [...origins, ...(limit?.shops ?? [])]) {
    const fault = faultOf(origin);
    if (fault !== null) throw noAddress(fault);
  }
  for (const p of places)
    if (p.kind === 'site' && p.loginUrl !== undefined) {
      const at = originOf(p.loginUrl);
      if (!('origin' in at) || at.origin !== p.origin) throw noAddress('no_site');
    }
}
/** Why an address is not taken, for the owner. */
export const noAddress = (fault: NoOrigin): XinuError =>
  new XinuError(
    'invalid_argument',
    fault === 'no_site'
      ? 'This is no address of a site. Write it like shop.example.'
      : 'This address is not protected, so others could read along. Use one with https. Only a device in your home network may have http.',
  );

/** The versions that this Mac opens. For a key that nobody holds they would be closed for good, so they wait. */
const toClose = (r: Reader, item: string, choice: VaultChoice): Open[] =>
  choice === 'always' || sealsFor(r) === undefined ? [] : openVersions(r, item);
const calls = (closes: readonly Open[]): VaultChooseParams['open'] => closes.map((o) => o.call);

/** Reads the request against the item as it is. */
export function wanted(
  r: Reader,
  item: string,
  body: VaultChoiceRequest,
  signed: Signed | undefined,
): Wanted {
  const row = itemRow(r, item);
  const version = Number(row['version']);
  const count = Number(row['choice_count']) + 1;
  if (signed !== undefined && body.authority !== undefined) {
    if (signed.item !== item)
      throw new XinuError('approval_mismatch', 'The choice was signed for another item.');
    const { choice, places, everyBot, bots, limit } = signed;
    if (signed.count !== count || signed.version !== version) throw changed();
    const scope = { places, everyBot, bots, ...(limit === undefined ? {} : { limit }) };
    checkPlaces(scope);
    const { authority: owner } = body;
    const envelope = choice === 'always' ? { envelope: envelopeOf(r, item, version) } : {};
    const closes = toClose(r, item, choice);
    return {
      ...{ item, version, choice, count, scope, signed: owner, closes },
      call: { item, choice, count, scope, owner, ...envelope, open: calls(closes) },
    };
  }
  const now = choiceOf(r, row);
  const { choice = now, places, everyBot, bots, limit } = body;
  const scope: VaultScope = {
    ...scopeOf(row),
    ...(places === undefined ? {} : { places }),
    ...(everyBot === undefined ? {} : { everyBot }),
    ...(bots === undefined ? {} : { bots }),
    ...(limit === undefined ? {} : { limit }),
  };
  if (places !== undefined || limit !== undefined) checkPlaces(scope);
  if (RANK[choice] > RANK[now])
    throw new XinuError(
      'needs_approval',
      'This lets your bots do more, so it needs your Face ID or Touch ID.',
    );
  const closes = toClose(r, item, choice);
  return {
    ...{ item, version, choice, count, scope, closes },
    call: { item, choice, count, scope, open: calls(closes) },
  };
}

interface Parts {
  clock: Clock;
  audit: AuditSink;
  by: string;
}

function write(t: Tx, w: Wanted, state: 'held' | 'closing', o: Parts): void {
  const row = itemRow(t, w.item);
  const { places, everyBot, bots, limit } = w.scope;
  // What "Always" covers may be made narrower without a new signature: the old one goes on to prove "Always".
  const keeps = w.signed === undefined && w.choice === 'always';
  const proof = keeps
    ? [row['choice_body'], row['choice_key_id'], row['choice_signature']]
    : [w.signed?.body, w.signed?.keyId, w.signed?.signature];
  const isNew = w.signed !== undefined && w.choice === 'always';
  t.prepare(
    `UPDATE vault_items SET choice = ?, choice_body = ?, choice_key_id = ?, choice_signature = ?, places = ?, bots = ?,
       card_limit = ?, choice_count = ?, choice_state = ?, signed_scope = ifnull(?, signed_scope), updated_at = ?
     WHERE id = ?`,
  ).run([
    ...[w.choice, ...proof.map((x) => (x === undefined || x === null ? null : String(x)))],
    ...[JSON.stringify(places), JSON.stringify(everyBot ? 'space' : bots)],
    ...[limit === undefined ? null : JSON.stringify(limit), w.count, state],
    ...[isNew ? JSON.stringify({ places, everyBot, bots }) : null, o.clock.now(), w.item],
  ]);
  const body = { item: w.item, kind: String(row['kind']), by: o.by, what: 'choice', choice: w.choice };
  o.audit.append(t, { kind: 'vault', body: { ...body, signed: w.signed !== undefined } });
  chosenSince(t, w.item, o.by);
  tell(t, w.item);
}
function tell(t: Tx, item: string): void {
  const [shown, row] = [chip(t, item), itemRow(t, item)];
  if (shown !== null) vaultChanged(t, shown, Number(row['version']));
}

/**
 * Before Xinu Host is asked. What lets bots do less stands in the row from here on, marked as `closing` until Xinu Host
 * holds it too. Of a signed choice only stands that it is on its way: a stop in between leaves both to `settle`.
 */
export function noteChoice(t: Tx, w: Wanted, o: Parts): void {
  if (w.signed === undefined) return write(t, w, 'closing', o);
  t.prepare(
    `UPDATE vault_items SET choice_asked = ?, choice_state = iif(choice_state = 'held', 'asked', choice_state)
     WHERE id = ?`,
  ).run([w.count, w.item]);
}

/**
 * Writes that the choice holds at Xinu Host, with what that sealed anew. A signed one only when nothing else was chosen
 * since: the later word of the owner counts, and Xinu Host has that too. An answer that comes after a newer signed choice
 * was asked for says nothing of that one: the row keeps its mark, and `settle` or the newer answer ends it.
 */
export function writeChoice(t: Tx, w: Wanted, held: VaultChooseResult, o: Parts): void {
  const row = itemRow(t, w.item);
  const count = Number(row['choice_count']);
  if (w.signed !== undefined) {
    if (count !== w.count - 1 || row['version'] !== w.version) throw changed();
    // The same version may have been sealed again under another key while the host answered.
    if (w.choice === 'always' && !isDeepStrictEqual(envelopeOf(t, w.item, w.version), w.call.envelope))
      throw changed();
    write(t, w, 'held', o);
  } else if (Number(row['choice_asked']) > w.count) return;
  else if (count <= w.count) {
    t.prepare("UPDATE vault_items SET choice_state = 'held', choice_count = ? WHERE id = ?").run([
      ...[w.count, w.item],
    ]);
    tell(t, w.item);
  }
  if (held.hostWrap !== undefined)
    t.prepare('UPDATE vault_versions SET host_wrap = ? WHERE item_id = ? AND version = ?').run([
      ...[JSON.stringify(held.hostWrap), w.item, w.version],
    ]);
  if (w.closes.length > 0) writeSettled(t, w.closes, held.items);
}

/** The items whose choice Xinu Host may not hold yet, those that were removed among them. */
export const unsettled = (r: Reader): { item: string; isGone: boolean }[] =>
  r
    .prepare("SELECT id, state FROM vault_items WHERE choice_state <> 'held' ORDER BY id")
    .all()
    .map((x) => ({ item: String(x['id']), isGone: x['state'] === 'removed' }));

/** Whether an item is at less than Xinu Host may hold, and is still there: that is brought there soon. */
export const isClosing = (r: Reader): boolean =>
  r
    .prepare("SELECT 1 FROM vault_items WHERE choice_state = 'closing' AND state <> 'removed' LIMIT 1")
    .get() !== undefined;

/** What the row says, once more for Xinu Host. It is never more than what holds there: that needs a signature. */
export function again(r: Reader, item: string): Wanted {
  const row = itemRow(r, item);
  const [choice, scope] = [choiceOf(r, row), scopeOf(row)];
  // Not below a signed choice that Xinu Host may have taken without its answer coming back.
  const count = Math.max(1, Number(row['choice_count']), Number(row['choice_asked']));
  const closes = toClose(r, item, choice);
  return {
    ...{ item, version: Number(row['version']), choice, count, scope, closes },
    call: { item, choice, count, scope, open: calls(closes) },
  };
}

/** Xinu Host has a newer choice, or a narrower one. The row takes its number, and its choice where that is less. */
export function adopt(t: Tx, item: string, held: VaultHeld): void {
  const row = itemRow(t, item);
  const count = Math.max(held.count, Number(row['choice_count']));
  t.prepare('UPDATE vault_items SET choice_count = ? WHERE id = ?').run([count, item]);
  if (RANK[held.choice] < RANK[choiceOf(t, row)])
    t.prepare(
      `UPDATE vault_items SET choice = ?, choice_body = NULL, choice_key_id = NULL, choice_signature = NULL
       WHERE id = ?`,
    ).run([held.choice, item]);
}

/**
 * A bot is gone, so nothing in the vault speaks of it any more, also not once it is brought back (VK-11). An item that
 * was for this bot alone is at "Ask me".
 */
export function withoutBot(t: Tx, slug: string, o: Omit<Parts, 'by'>): boolean {
  const rows = t
    .prepare(
      `SELECT id FROM vault_items i WHERE state <> 'removed' AND json_type(bots) = 'array'
         AND EXISTS (SELECT 1 FROM json_each(i.bots) WHERE value = ?) ORDER BY id`,
    )
    .all([slug]);
  for (const { id } of rows) {
    const row = itemRow(t, String(id));
    const [now, scope] = [choiceOf(t, row), scopeOf(row)];
    const bots = scope.bots.filter((b) => b !== slug);
    const left = bots.length > 0;
    const choice = left || now !== 'always' ? now : 'ask';
    const w = wanted(t, String(id), { clientOpId: '', choice, bots, everyBot: !left }, undefined);
    write(t, w, 'closing', { ...o, by: 'bot_removed' });
  }
  return rows.length > 0;
}
