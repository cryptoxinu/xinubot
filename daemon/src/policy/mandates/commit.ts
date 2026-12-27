import type {
  GrantBody,
  MandateBody,
  MandateChangeAnswer,
  MandateOffer,
  MandateSelection,
  MandateTerm,
  SignedAuthority,
} from '@xinu/proto';
import { parseSignedBody, sha256Hex } from '@xinu/proto/signing';
import { audienceOfAutomation, isSameAudience } from '../../engine/automation-visibility.ts';
import { attendedTime } from '../../engine/periods.ts';
import { XinuError } from '../../errors.ts';
import type { SqlValue, Tx } from '../../store/index.ts';
import { sameJson } from '../case.ts';
import { checkGrant, readGrant } from '../grants.ts';
import { checkMinted, putGrant } from '../minting.ts';
import { type For, forDraft } from './audience.ts';
import { type Draft, closeDraft, draftsWhere, openDraft, settleCard } from './drafts.ts';
import type { MandateParts } from './parts.ts';
import { digestOf, findMandate, tellMandate, termRows } from './rows.ts';
import { redrawFor } from './stage.ts';

const mismatch = (what: string): never => {
  throw new XinuError('approval_mismatch', `the signed sheet differs from the one shown: ${what}`);
};

interface Signed {
  term: MandateTerm;
  signed: SignedAuthority;
  body: GrantBody;
}

/**
 * Rule 19: the one way a mandate comes or grows. The signed sheet, the signature of each new term, the terms that stay and
 * the revision are checked first, and then everything is written in the transaction of the caller, or nothing.
 */
export function commit(
  p: MandateParts,
  t: Tx,
  s: MandateSelection,
  deviceId: string,
  more: { keyId?: string } = {},
): MandateChangeAnswer {
  if (s.access !== undefined) throw new XinuError('unsupported', 'this version has no such choice yet');
  const draft = openDraft(t, s.pendingId);
  const { offer } = draft;
  const there = findMandate(t, offer.sheet.mandateId);
  const revision = there?.revision ?? 0;
  const owner = p.owner();
  if (owner === null) throw new XinuError('unsupported', 'nothing checks a signature of the owner');
  const sheet = owner.check(t, s.sheet, ['mandate'], deviceId);
  if (sheet.pendingId !== draft.id) mismatch('another sheet was signed');
  // Before the comparison: a sheet that was drawn again since tells the device to look at the new one.
  if (sheet.baseRevision !== revision || offer.baseRevision !== revision)
    throw new XinuError('conflict', 'the mandate has changed since this was shown', {
      reason: 'stale',
      revision,
    });
  // For whom a mandate is never changes: what a private talk asks of a shared one is drawn as one of its own.
  const whose = forDraft(t, draft);
  if (there !== null && (there.privateTo ?? null) !== whose)
    throw new XinuError('conflict', 'the sheet is for others than the mandate', {
      reason: 'stale',
      revision,
    });
  if (more.keyId !== undefined && more.keyId !== s.sheet.keyId) mismatch('it was signed with another key');
  checkSheet(sheet, offer.sheet);
  p.bots.require(t, sheet.bot, sheet.space);
  const now = p.clock.now();
  const at = attendedTime(t, now);
  if (sheet.notAfter <= at) mismatch('its end');
  const terms = signedTerms(t, s, offer, deviceId, now);
  checkDigests(t, sheet, offer, terms, at);

  putMandate(t, s, sheet, revision, now, whose);
  const stay = new Set(sheet.grants);
  const gone = [...termRows(t, sheet.mandateId), ...termRows(t, sheet.mandateId, 'suspended')];
  for (const x of terms) signAgain(p, t, x, now);
  const again = new Set(terms.flatMap((x) => x.term.replaces ?? []));
  const removed = new Set(draft.want.remove ?? []);
  for (const row of gone) {
    const id = String(row['id']);
    // One that is suspended was left out because it does not count, not because the owner took it away.
    const isOut = row['state'] === 'in_force' ? !stay.has(digestOf(row)) : removed.has(id);
    if (!again.has(id) && isOut) p.grants().end(t, id, 'revoked', 'removed');
  }
  closeDraft(t, draft.id, 'accepted', { by: deviceId, at: now });
  p.audit.append(t, {
    kind: 'mandate',
    body: {
      ...{
        mandateId: sheet.mandateId,
        act: 'signed',
        why: draft.why,
        revision: revision + 1,
        version: sheet.version,
      },
      ...{ pendingId: draft.id, sheetSha256: sha256Hex(s.sheet.body), bot: sheet.bot, space: sheet.space },
      ...{ terms: sheet.grants, notAfter: sheet.notAfter, deviceId, keyId: s.sheet.keyId },
    },
  });
  tellMandate(t, sheet.mandateId);
  if (whose !== null && draft.want.from !== undefined) {
    takeOver(t, draft.want.from, sheet.mandateId, whose);
    lapseOthers(p, t, draft.want.from, whose);
  }
  settled(p, t, draft, sheet, deviceId);
  return { mandateId: sheet.mandateId, revision: revision + 1, state: 'in_force' };
}

/** The private work of this device that stood under the shared mandate stands under its own from now on. */
function takeOver(t: Tx, shared: string, own: string, whose: string): void {
  const all = t.prepare('SELECT bot, slug FROM automations WHERE mandate_id = ?').all([shared]);
  for (const row of all) {
    const id = { bot: String(row['bot']), slug: String(row['slug']) };
    if (isSameAudience(audienceOfAutomation(t, id), { device: whose }))
      t.prepare('UPDATE automations SET mandate_id = ? WHERE bot = ? AND slug = ?').run([
        ...[own, id.bot, id.slug],
      ]);
  }
}

/** Other sheets that this device was offered from the same shared one would make a second. They are drawn from this one. */
function lapseOthers(p: MandateParts, t: Tx, shared: string, whose: string): void {
  const others = draftsWhere(t, "state = 'open' AND json_extract(draft, '$.want.from') = ?", [shared]).filter(
    (d) => forDraft(t, d) === whose,
  );
  for (const d of others) closeDraft(t, d.id, 'lapsed', { by: null, at: p.clock.now() });
  for (const { actionId, cardId } of others) {
    if (cardId !== undefined) settleCard(t, cardId, null);
    if (actionId !== undefined) p.redrawAction(t, actionId);
  }
}

function settled(p: MandateParts, t: Tx, draft: Draft, m: MandateBody, by: string): void {
  if (draft.cardId !== undefined) settleCard(t, draft.cardId, by);
  redrawFor(p, t, { id: m.mandateId, bot: m.bot, space: m.space, everyday: m.everyday });
}

/** As drawn, or narrower by an earlier end, fewer days away or less money. The device adds itself, a nonce and the digests. */
function checkSheet(signed: MandateBody, drawn: MandateBody): void {
  const { awayDays, notAfter, balance } = signed;
  const { modelDayMicro, modelMonthMicro } = balance;
  const asDrawn: MandateBody = {
    ...signed,
    ...{ deviceId: '', nonce: '', expiresAt: 0, grants: drawn.grants, notAfter: drawn.notAfter },
    ...{ awayDays: drawn.awayDays, balance: drawn.balance },
  };
  if (!sameJson(asDrawn, drawn)) mismatch('its content');
  if (notAfter > drawn.notAfter) mismatch('its end');
  if (awayDays > drawn.awayDays) mismatch('the days away');
  if (modelDayMicro > drawn.balance.modelDayMicro || modelMonthMicro > drawn.balance.modelMonthMicro)
    mismatch('the balance');
}

function signedTerms(
  t: Tx,
  s: MandateSelection,
  offer: MandateOffer,
  deviceId: string,
  now: number,
): Signed[] {
  const wanted = offer.terms.filter((x) => x.digest === undefined);
  if (s.terms.length !== wanted.length) mismatch('the number of its new terms');
  return wanted.map((term, i) => {
    const signed = s.terms[i];
    if (signed === undefined || signed.keyId !== s.sheet.keyId)
      return mismatch('a term was signed with another key');
    const switches = {
      tainted: term.switches?.includes('tainted') === true,
      disclosure: term.switches?.includes('disclosure') === true,
    };
    const minted = { ...term.grant, coversTainted: false, coversDisclosure: false };
    return { term, signed, body: checkMinted(t, signed, { minted, switches, deviceId, now }) };
  });
}

/** The sheet names each of its terms by what was signed, in order: those that stay are there and count, as drawn. */
function checkDigests(
  t: Tx,
  sheet: MandateBody,
  offer: MandateOffer,
  terms: readonly Signed[],
  at: number,
): void {
  const fresh = terms.map((x) => sha256Hex(x.signed.body));
  const wanted = offer.terms.map((x) => x.digest ?? fresh.shift() ?? '');
  if (!sameJson(wanted, sheet.grants) || new Set(wanted).size !== wanted.length)
    mismatch('its list of terms');
  const there = new Map(termRows(t, sheet.mandateId).map((row) => [digestOf(row), row]));
  for (const { digest } of offer.terms) {
    if (digest === undefined) continue;
    const row = there.get(digest);
    if (row === undefined) return mismatch('a term that is gone');
    checkGrant(t, readGrant(row), at);
  }
}

/** `whose`: what a private talk makes is of its device alone. */
export function putMandate(
  t: Tx,
  s: MandateSelection,
  m: MandateBody,
  revision: number,
  now: number,
  whose: For = null,
): void {
  const row: Record<string, SqlValue> = {
    ...{ id: m.mandateId, version: m.version, revision: revision + 1, bot: m.bot, space: m.space },
    ...{
      everyday: m.everyday ? 1 : 0,
      purpose: m.purpose,
      purpose_by: m.purposeBy,
      source: m.source ?? null,
    },
    ...{ reach: JSON.stringify(m.reach), balance: JSON.stringify(m.balance), report: m.report },
    ...{
      away_days: m.awayDays,
      state: 'in_force',
      state_reason: null,
      issued_at: now,
      not_after: m.notAfter,
    },
    ...{ device_id: m.deviceId, body: s.sheet.body, key_id: s.sheet.keyId, signature: s.sheet.signature },
    private_to: whose,
  };
  const columns = Object.keys(row);
  t.prepare(
    `INSERT INTO mandates (${columns.join(', ')}, created_at) VALUES (${columns.map((c) => `:${c}`).join(', ')}, :issued_at)
     ON CONFLICT (id) DO UPDATE SET ${columns
       .filter((c) => c !== 'id')
       .map((c) => `${c} = excluded.${c}`)
       .join(', ')}`,
  ).run(row);
}

/** Puts a signed term in force. One that takes the place of another goes on with its counts, and the other ends. */
function signAgain(p: MandateParts, t: Tx, { term, signed, body }: Signed, now: number): void {
  const old =
    term.replaces === undefined
      ? undefined
      : t.prepare('SELECT * FROM grants WHERE id = ?').get([term.replaces]);
  if (term.replaces !== undefined && (old === undefined || old['state'] === 'revoked'))
    mismatch('a term that is gone');
  const line = old?.['line'];
  // What is left of a number of uses is that number of the new one, so nothing of it is counted twice.
  const uses = body.maxUses === undefined ? Number(old?.['uses'] ?? 0) : 0;
  const before =
    old === undefined ? null : { uses, line: typeof line === 'string' ? line : String(old['id']) };
  putGrant(t, p.audit, signed, body, now, before);
  if (term.replaces !== undefined) p.grants().end(t, term.replaces, 'revoked', 'renewed');
}

/** The mandate that a signed selection is for, for a check before its transaction. */
export const sheetIn = (s: MandateSelection): MandateBody => parseSignedBody(s.sheet.body, ['mandate']);
