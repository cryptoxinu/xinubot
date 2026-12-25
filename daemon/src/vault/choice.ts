import type {
  CardLimit,
  OwnerBody,
  OwnerSigned,
  VaultChoice,
  VaultChoiceRequest,
  VaultChooseParams,
  VaultChooseResult,
  VaultEnvelope,
  VaultPlace,
  VaultScope,
} from '@xinu/proto';
import { parseSignedBody } from '@xinu/proto/signing';
import { defineFaultPoints } from '../engine/fault.ts';
import { XinuError } from '../errors.ts';
import { checkSigned } from '../policy/keys.ts';
import type { AuditSink, Clock } from '../ports.ts';
import type { Row, SqlDriver, Tx } from '../store/index.ts';
import { chip } from './chip.ts';
import { noItem, openVersions, writeSettled } from './items.ts';
import { sealsFor } from './setup.ts';

FAULT: defineFaultPoints('vault_choice', ['vault.choice_noted', 'vault.choice_held']);

type Reader = Pick<SqlDriver, 'prepare'>;
type Signed = Extract<OwnerBody, { kind: 'vault_choice' }>;

const RANK: Readonly<Record<VaultChoice, number>> = { never: 0, ask: 1, always: 2 };
const parsed = <T>(v: unknown): T => JSON.parse(String(v)) as T;

/**
 * The choice as it counts (R-265). "Always" is what the owner signed; without that signature the row says "Ask me",
 * whatever stands in it. Xinu Host keeps a record of its own and asks nobody here.
 */
export function choiceOf(r: Reader, row: Row): VaultChoice {
  const choice = row['choice'] as VaultChoice;
  if (choice !== 'always') return choice;
  const [body, keyId, signature] = [row['choice_body'], row['choice_key_id'], row['choice_signature']];
  if (typeof body !== 'string' || typeof keyId !== 'string' || typeof signature !== 'string') return 'ask';
  try {
    const signed = parseSignedBody(body, ['vault_choice']);
    checkSigned(r, { body, keyId, signature }, signed);
    return signed.item === row['id'] && signed.choice === 'always' ? 'always' : 'ask';
  } catch {
    return 'ask';
  }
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
  scope: VaultScope;
  signed?: OwnerSigned;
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

/** Reads the request against the item as it is. */
export function wanted(
  r: Reader,
  item: string,
  body: VaultChoiceRequest,
  signed: Signed | undefined,
): Wanted {
  const row = itemRow(r, item);
  const version = Number(row['version']);
  // For a key that no device holds it would be closed for good, so it waits for one that opens.
  const open = sealsFor(r) === undefined ? [] : openVersions(r, item).map((o) => o.call);
  if (signed !== undefined && body.authority !== undefined) {
    if (signed.item !== item)
      throw new XinuError('approval_mismatch', 'The choice was signed for another item.');
    const { choice, places, everyBot, bots, limit } = signed;
    if (choice === 'always' && signed.version !== version)
      throw new XinuError('conflict', 'This changed since you opened it. Look at it again.');
    const scope = { places, everyBot, bots, ...(limit === undefined ? {} : { limit }) };
    const { authority: owner } = body;
    const envelope = choice === 'always' ? { envelope: envelopeOf(r, item, version) } : {};
    return {
      ...{ item, version, choice, scope, signed: owner },
      call: { item, choice, scope, owner, ...envelope, open: choice === 'always' ? [] : open },
    };
  }
  const now = choiceOf(r, row);
  const { choice = now, places, everyBot, bots, limit } = body;
  const old = scopeOf(row);
  const scope: VaultScope = {
    ...old,
    ...(places === undefined ? {} : { places }),
    ...(everyBot === undefined ? {} : { everyBot }),
    ...(bots === undefined ? {} : { bots }),
    ...(limit === undefined ? {} : { limit }),
  };
  if (RANK[choice] > RANK[now])
    throw new XinuError(
      'needs_approval',
      'This lets your bots do more, so it needs your Face ID or Touch ID.',
    );
  return {
    ...{ item, version, choice, scope },
    call: { item, choice, scope, open: choice === 'always' ? [] : open },
  };
}

/**
 * Before Xinu Host is asked to end "Always": from here on the row says so. A stop in between leaves the way in for the
 * Mac to the next start, which seals each item that is not on "Always" again.
 */
export function noteNarrower(t: Tx, w: Wanted): void {
  if (w.choice === 'always') return;
  t.prepare(
    `UPDATE vault_items SET choice = ?, choice_body = NULL, choice_key_id = NULL, choice_signature = NULL
     WHERE id = ? AND choice = 'always'`,
  ).run([w.choice, w.item]);
}

/** Writes the choice once it holds at Xinu Host, with what that sealed anew. */
export function writeChoice(
  t: Tx,
  w: Wanted,
  held: VaultChooseResult,
  o: { clock: Clock; audit: AuditSink; by: string },
): void {
  const row = itemRow(t, w.item);
  if (Number(row['version']) !== w.version && w.choice === 'always')
    throw new XinuError('conflict', 'This changed at the same moment. Look at it again.');
  const { places, everyBot, bots, limit } = w.scope;
  // What "Always" covers may be made narrower without a new signature: the old one goes on to prove "Always".
  const keeps = w.signed === undefined && w.choice === 'always';
  const proof = keeps
    ? [row['choice_body'], row['choice_key_id'], row['choice_signature']]
    : [w.signed?.body, w.signed?.keyId, w.signed?.signature];
  t.prepare(
    `UPDATE vault_items SET choice = ?, choice_body = ?, choice_key_id = ?, choice_signature = ?, places = ?, bots = ?,
       card_limit = ?, updated_at = ? WHERE id = ?`,
  ).run([
    ...[w.choice, ...proof.map((x) => (x === undefined || x === null ? null : String(x)))],
    ...[JSON.stringify(places), JSON.stringify(everyBot ? 'space' : bots)],
    ...[limit === undefined ? null : JSON.stringify(limit), o.clock.now(), w.item],
  ]);
  if (held.hostWrap !== undefined)
    t.prepare('UPDATE vault_versions SET host_wrap = ? WHERE item_id = ? AND version = ?').run([
      ...[JSON.stringify(held.hostWrap), w.item, w.version],
    ]);
  if (w.choice !== 'always' && held.items.length > 0) writeSettled(t, openVersions(t, w.item), held.items);
  const body = { item: w.item, kind: String(row['kind']), by: o.by, what: 'choice', choice: w.choice };
  o.audit.append(t, { kind: 'vault', body: { ...body, signed: w.signed !== undefined } });
  const shown = chip(t, w.item);
  if (shown !== null)
    t.append({ type: 'vault.changed', payload: { chip: shown, version: Number(row['version']) } });
}
