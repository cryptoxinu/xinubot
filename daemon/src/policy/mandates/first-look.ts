import type { TermDraft } from '@xinu/proto';
import { metaOf, putMeta } from '../../backup/claim.ts';
import { audienceOfAutomation } from '../../engine/automation-visibility.ts';
import type { Reader } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import type { Tx } from '../../store/index.ts';
import { readGrant } from '../grants.ts';
import { type For, forRun, isThere, talkFor } from './audience.ts';
import { type Draft, draftsWhere } from './drafts.ts';
import type { MandateParts } from './parts.ts';
import { termOf } from './own.ts';
import { raise } from './revisions.ts';
import { type Mandate, mandateOf, tellMandate } from './rows.ts';
import { draw } from './stage.ts';

/** Set by migration 0167, also in a backup of before it that is restored: `whose`, then `terms`, then nothing. */
const DUE = 'mandates_first_look';
export const isFirstLookDue = (r: Reader): boolean => metaOf(r, DUE) !== null;

const allOf = (r: Reader): Mandate[] =>
  r.prepare('SELECT * FROM mandates ORDER BY created_at, id').all().map(mandateOf);
const signedOf = (r: Reader, { id }: Mandate): Draft[] =>
  draftsWhere(r, "mandate_id = ? AND state = 'accepted'", [id]);
const isOpen = ({ state }: Mandate): boolean => state === 'in_force' || state === 'suspended';

/**
 * Once after the update, before anything works or is told: for whom each mandate is that was signed before that was kept.
 * One that a private talk had asked for is for its device, unless shared work stands on it.
 */
export function lookWhose(t: Tx): void {
  if (metaOf(t, DUE) !== 'whose') return;
  for (const m of allOf(t)) {
    // Of these a private talk had one of its own from the first.
    if (m.everyday) continue;
    const whose = madeFor(t, m, signedOf(t, m));
    if (whose === (m.privateTo ?? null)) continue;
    t.prepare('UPDATE mandates SET private_to = ? WHERE id = ?').run([whose, m.id]);
    if (isOpen(m)) tellMandate(t, m.id);
  }
  putMeta(t, DUE, 'terms', 0);
}

/**
 * Once after that, when the bots are there: what a private talk had added to a shared mandate ends on it, for every device
 * could read it, and is offered in that talk to be signed again.
 */
export function lookAtTerms(p: MandateParts, t: Tx): void {
  if (metaOf(t, DUE) !== 'terms' || p.bots.active(t).length === 0) return;
  for (const m of allOf(t)) if (m.privateTo === undefined && isOpen(m)) moveTerms(p, t, m, signedOf(t, m));
  putMeta(t, DUE, null, 0);
}

const askedFor = (r: Reader, { runId }: Draft): For => (runId === undefined ? null : forRun(r, runId));

function madeFor(r: Reader, { id }: Mandate, [first]: readonly Draft[]): For {
  const whose = first === undefined ? null : askedFor(r, first);
  return whose === null || standsShared(r, id) ? null : whose;
}
/** Whether work that every device sees stands under it. */
export const standsShared = (r: Reader, mandateId: string): boolean =>
  r
    .prepare('SELECT bot, slug FROM automations WHERE mandate_id = ?')
    .all([mandateId])
    .some((a) => audienceOfAutomation(r, { bot: String(a['bot']), slug: String(a['slug']) }) === 'space');

function moveTerms(p: MandateParts, t: Tx, m: Mandate, signed: readonly Draft[]): void {
  const byDevice = new Map<string, { from: Draft; add: TermDraft[] }>();
  // The sheet that made the mandate says what the shared work is, whoever had asked for it.
  for (const d of m.everyday ? signed : signed.slice(1)) {
    const whose = askedFor(t, d);
    if (whose === null) continue;
    // One that took the place of a term went on from what every device knew.
    const ids = d.offer.terms.flatMap((x) =>
      x.digest === undefined && x.replaces === undefined ? [x.grant.grantId] : [],
    );
    const rows = t
      .prepare(
        `SELECT * FROM grants WHERE mandate_id = ?1 AND state IN ('in_force', 'suspended')
           AND (id IN (SELECT value FROM json_each(?2)) OR line IN (SELECT value FROM json_each(?2))) ORDER BY rowid`,
      )
      .all([m.id, JSON.stringify(ids)]);
    for (const row of rows) {
      const at = byDevice.get(whose) ?? { from: d, add: [] };
      byDevice.set(whose, at);
      at.add.push(...draftOfRow(row));
      p.grants().end(t, String(row['id']), 'revoked', 'removed');
    }
  }
  if (byDevice.size === 0) return;
  raise(p, t, m.id, { act: 'removed' });
  for (const [whose, { from, add }] of byDevice)
    if (add.length > 0 && isThere(t, whose)) offer(p, t, m, whose, { from, add });
}
function draftOfRow(row: Parameters<typeof readGrant>[0]): TermDraft[] {
  try {
    const g = readGrant(row);
    return g.body.errand === undefined && g.body.maxUses === undefined ? [termOf(g)] : [];
  } catch {
    return []; // a row that says something else than was signed is not offered again
  }
}

/** On one card of its own talk. Where nothing of it can be signed any more, the bot asks when it needs it. */
function offer(
  p: MandateParts,
  t: Tx,
  m: Mandate,
  whose: string,
  { from, add }: { from: Draft; add: TermDraft[] },
): void {
  const { bot, space } = m;
  const threadId = talkFor(t, { privateTo: whose, bot, space });
  if (threadId === null || from.runId === undefined) return;
  const [id, cardId] = [p.newId('prp'), p.newId('crd')];
  const { labels, untrusted, runId } = from;
  try {
    t.savepoint(() => {
      const made = draw(p, t, {
        ...{ id, why: 'new', labels, bot, space, untrusted, runId, cardId },
        want: { bot, space, add, ...(m.everyday ? { everyday: true } : { mandateId: m.id }) },
      });
      t.putCard({
        ...{
          id: cardId,
          kind: 'mandate',
          threadId,
          createdBy: 'engine',
          labels,
          body: { offers: [made.offer] },
        },
      });
    });
  } catch (e) {
    if (!(e instanceof XinuError)) throw e;
  }
}
