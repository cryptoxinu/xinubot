import type { Labels, MandateDraft, MandateOffer } from '@xinu/proto';
import { XinuError } from '../../errors.ts';
import type { Tx } from '../../store/index.ts';
import { sameJson } from '../case.ts';
import { type Draft, closeDraft, draftsWhere, openDraft, putDraft, settleCard } from './drafts.ts';
import { type Want, type Why, drawOffer } from './draw.ts';
import { forRun } from './audience.ts';
import { ownWant } from './own.ts';
import type { MandateParts } from './parts.ts';
import { noteDrawn, withGroups } from './groups.ts';
import { type Mandate, everydayOf, findMandate } from './rows.ts';

/** Who asks for a sheet, and what stood around it. A bot asks; only the owner gives (R-156, point 1). */
export interface StagedFrom {
  labels: Labels;
  why?: Why;
  /** Set for a wish of a bot: what the sheet says of where it came from. */
  source?: string;
  runId?: string;
  /** The act on whose card "From now on" stands. */
  actionId?: string;
  /** The device that asks, or that changes one that waits. */
  deviceId?: string;
}

/** What the draft starts from: the mandate that it names, or the everyday one of the bot here. `runId`: whose wish it is. */
function baseOf(t: Tx, want: Want, runId?: string): Mandate | null {
  const whose = runId === undefined ? undefined : forRun(t, runId);
  const named = want.mandateId === undefined ? null : findMandate(t, want.mandateId);
  const base = named ?? (want.everyday === true ? everydayOf(t, want.bot, want.space, whose) : null);
  // Of one that is private no other talk is told, not even that there is one. The everyday one of others is not changed.
  const isOthers = whose !== undefined && named !== null && whose !== (named.privateTo ?? null);
  const isHidden = isOthers && (named.privateTo !== undefined || named.everyday);
  if (want.mandateId !== undefined && (named === null || isHidden))
    throw new XinuError('not_found', 'no such mandate');
  if (base === null) return null;
  if (base.bot !== want.bot || base.space !== want.space)
    throw new XinuError('invalid_argument', 'a mandate stays with its bot and its space');
  if (base.state === 'stopped' || base.state === 'ended')
    throw new XinuError('conflict', 'this mandate has ended', { state: base.state });
  return base;
}

/**
 * Rule 18: checks what is asked for, draws the complete sheet that would result, and keeps it until the owner signs it. An
 * edit goes the same way, under the id of the draft that it changes, and never changes where that came from.
 */
export function stage(p: MandateParts, t: Tx, draft: Want, from: StagedFrom): MandateOffer {
  const { pendingId, ...rest } = groupsNamed(t, draft);
  const before = pendingId === undefined ? null : openDraft(t, pendingId);
  const isSameWork = before === null || (before.bot === rest.bot && before.space === rest.space);
  if (!isSameWork) throw new XinuError('invalid_argument', 'a sheet stays with its bot and its space');
  // An edit names the mandate only when there is one; the draft knows it.
  const want: Want = before === null ? rest : edited(before, rest);
  const id = before?.id ?? p.newId('prp');
  const made = draw(p, t, {
    ...{ id, want, why: before?.why ?? from.why ?? 'new', labels: before?.labels ?? from.labels },
    ...{ bot: want.bot, space: want.space, untrusted: before?.untrusted ?? from.labels.untrusted },
    ...some(before ?? from),
    ...(before === null ? {} : { offer: before.offer }),
    ...(from.deviceId === undefined ? {} : { deviceId: from.deviceId }),
  });
  if (made.cardId !== undefined) settleCard(t, made.cardId, null);
  if (made.actionId !== undefined && before !== null) p.redrawAction(t, made.actionId);
  return made.offer;
}
const some = (x: StagedFrom | Draft): Partial<Draft> => ({
  ...(x.source === undefined ? {} : { source: x.source }),
  ...(x.runId === undefined ? {} : { runId: x.runId }),
  ...(x.actionId === undefined ? {} : { actionId: x.actionId }),
  ...('cardId' in x && x.cardId !== undefined ? { cardId: x.cardId } : {}),
});
/** What an edit does not name stays as it was drawn, so that one number can be changed alone. */
function edited(before: Draft, { mandateId: named, ...rest }: MandateDraft): Want {
  const { again, purposeBy, ...kept } = before.want;
  if (named !== undefined && named !== before.mandateId)
    throw new XinuError('invalid_argument', 'a sheet stays with its mandate');
  const isOwn = rest.purpose !== undefined && rest.purpose !== kept.purpose;
  return {
    ...kept,
    ...rest,
    ...(again === undefined ? {} : { again: again.filter((id) => rest.remove?.includes(id) !== true) }),
    ...(kept.everyday === undefined ? {} : { everyday: kept.everyday }),
    ...(isOwn || purposeBy === undefined ? {} : { purposeBy }),
  };
}

/** A term about a group stands on a sheet only while the address book says who is in it. */
export const groupsNamed = <W extends Want>(t: Tx, want: W): W =>
  want.add === undefined ? want : { ...want, add: withGroups(t, want.add) };

type ToDraw = Omit<Draft, 'offer' | 'state' | 'mandateId' | 'baseRevision'> & { offer?: MandateOffer };
/** Draws a draft over the mandate of now and writes it. */
export function draw(p: MandateParts, t: Tx, given: ToDraw): Omit<Draft, 'state'> {
  const now = p.clock.now();
  const want = ownWant(t, given.want, { ...given, now });
  const why = want.from !== undefined && given.why === 'more' ? 'new' : given.why;
  const d = { ...given, want, why };
  p.bots.require(t, d.bot, d.space);
  const base = baseOf(t, d.want, d.runId);
  // The id that was shown stays, unless a mandate had it that has ended since.
  const shown = d.offer?.sheet.mandateId;
  const isFree = shown !== undefined && findMandate(t, shown) === null;
  const mandateId = base?.id ?? (isFree ? shown : p.newId('mnd'));
  const offer = drawOffer(t, {
    ...{ pendingId: d.id, why: d.why, want: d.want, base, mandateId, untrusted: d.untrusted, now },
    ...{ last: d.offer ?? null, newId: p.newId },
    ...(d.source === undefined ? {} : { source: d.source }),
  });
  const made = { ...d, mandateId, baseRevision: offer.baseRevision, offer };
  putDraft(t, made, now);
  noteDrawn(t, offer, now);
  return made;
}

/** Rule 20: after a mandate has changed, whatever was drawn from what it was is drawn again, or lapses. */
export function redrawFor(
  p: MandateParts,
  t: Tx,
  m: { id: string; bot: string; space: string; everyday: boolean },
): void {
  const cards = new Set<string>();
  const waiting = draftsWhere(
    t,
    "state = 'open' AND (mandate_id = ? OR (bot = ? AND space = ? AND ifnull(json_extract(draft, '$.want.everyday'), 0)))",
    [m.id, m.bot, m.space],
  ).filter((d) => d.mandateId === m.id || m.everyday);
  for (const d of waiting) {
    if (d.cardId !== undefined) cards.add(d.cardId);
    try {
      const again = t.savepoint(() => draw(p, t, d));
      if (sameJson(again.offer, d.offer)) continue;
    } catch (e) {
      if (!(e instanceof XinuError)) throw e;
      closeDraft(t, d.id, 'lapsed', { by: null, at: p.clock.now() });
    }
    if (d.actionId !== undefined) p.redrawAction(t, d.actionId);
  }
  for (const id of cards) settleCard(t, id, null);
}
