import type { Json, Labels, MandateCard, MandateOffer } from '@xinu/proto';
import type { Reader } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import type { Row, SqlValue, Tx } from '../../store/index.ts';
import { saysWithheld, threadOfRun } from '../../store/talks.ts';
import { sameJson } from '../case.ts';
import type { Want, Why } from './draw.ts';

/** A sheet that is offered and not signed. Its labels and its source stay those of whoever first asked (R-156). */
export interface Draft {
  id: string;
  mandateId: string;
  bot: string;
  space: string;
  why: Why;
  baseRevision: number;
  want: Want;
  offer: MandateOffer;
  labels: Labels;
  source?: string;
  untrusted: boolean;
  runId?: string;
  actionId?: string;
  cardId?: string;
  /** The device that asked for it, or changed it last. */
  deviceId?: string;
  state: string;
  /** When it was signed, put away or let go. */
  decidedAt?: number;
}

export function draftOf(row: Row): Draft {
  const { want, offer } = JSON.parse(String(row['draft'])) as Pick<Draft, 'want' | 'offer'>;
  type Name = 'source' | 'runId' | 'actionId' | 'cardId' | 'deviceId';
  const some = (name: Name, v: SqlValue | undefined): Partial<Draft> =>
    typeof v === 'string' ? { [name]: v } : {};
  return {
    ...{ id: String(row['id']), mandateId: String(row['mandate_id']), bot: String(row['bot']) },
    ...{ space: String(row['space']), why: row['why'] as Why, baseRevision: Number(row['base_revision']) },
    ...{
      want,
      offer,
      labels: JSON.parse(String(row['labels'])) as Labels,
      untrusted: row['untrusted'] === 1,
    },
    ...{ ...some('source', row['source']), ...some('runId', row['run_id']) },
    ...{ ...some('actionId', row['action_id']), ...some('cardId', row['card_id']) },
    ...some('deviceId', row['device_id']),
    state: String(row['state']),
    ...(typeof row['decided_at'] === 'number' ? { decidedAt: row['decided_at'] } : {}),
  };
}

export const draftsWhere = (r: Reader, where: string, p: readonly SqlValue[] = []): Draft[] =>
  r
    .prepare(`SELECT * FROM mandate_drafts WHERE ${where} ORDER BY rowid`)
    .all([...p])
    .map(draftOf);

/** The draft while it waits for a signature. */
export function openDraft(r: Reader, id: string): Draft {
  const [d] = draftsWhere(r, 'id = ?', [id]);
  if (d === undefined) throw new XinuError('not_found', 'no such sheet waits');
  if (d.state !== 'open') throw new XinuError('conflict', 'the sheet no longer waits', { state: d.state });
  return d;
}

export function putDraft(t: Tx, d: Omit<Draft, 'state'>, now: number): void {
  const given = { want: d.want, offer: d.offer };
  const draft = JSON.stringify(given);
  if (t.clean(draft, null) !== draft || saysWithheld(t, given as unknown as Json, threadOfRun(t, d.runId)))
    throw new XinuError('invalid_argument', 'a mandate holds no secret');
  t.prepare(
    `INSERT INTO mandate_drafts (id, mandate_id, bot, space, why, base_revision, draft, labels, source, untrusted, run_id,
       action_id, card_id, device_id, state, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?)
     ON CONFLICT (id) DO UPDATE SET mandate_id = excluded.mandate_id, base_revision = excluded.base_revision,
       why = excluded.why, draft = excluded.draft, card_id = excluded.card_id,
       device_id = ifnull(excluded.device_id, device_id)`,
  ).run([
    ...[d.id, d.mandateId, d.bot, d.space, d.why, d.baseRevision, draft, JSON.stringify(d.labels)],
    ...[d.source ?? null, d.untrusted ? 1 : 0, d.runId ?? null, d.actionId ?? null, d.cardId ?? null],
    ...[d.deviceId ?? null, now],
  ]);
}

export function closeDraft(
  t: Tx,
  id: string,
  state: 'accepted' | 'rejected' | 'lapsed',
  { by, at }: { by: string | null; at: number },
): void {
  t.prepare(
    "UPDATE mandate_drafts SET state = ?, decided_by = ?, decided_at = ? WHERE id = ? AND state = 'open'",
  ).run([state, by, at, id]);
}

/** The sheet on the card of an act goes with the question: nobody asked for it, and it was not answered. */
export function dropSheet(t: Tx, actionId: string): void {
  t.prepare("DELETE FROM mandate_drafts WHERE action_id = ? AND state <> 'accepted'").run([actionId]);
}

/** Brings a `mandate` card in line with the drafts that still wait on it, and closes it when none does. */
export function settleCard(t: Tx, cardId: string, by: string | null): void {
  const row = t.prepare("SELECT state, body FROM cards WHERE id = ? AND kind = 'mandate'").get([cardId]);
  if (row?.['state'] !== 'open') return;
  const offers = draftsWhere(t, "card_id = ? AND state = 'open'", [cardId]).map((d) => d.offer);
  if (offers.length === 0) {
    t.updateCard(cardId, by === null ? { state: 'superseded' } : { state: 'resolved', resolvedBy: by });
    return;
  }
  const { dueAt } = JSON.parse(String(row['body'])) as MandateCard;
  const body: MandateCard = { offers, ...(dueAt === undefined ? {} : { dueAt }) };
  if (!sameJson(body, JSON.parse(String(row['body'])))) t.updateCard(cardId, { body });
}
