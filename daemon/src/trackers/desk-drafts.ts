import type { JsonObject } from '@xinu/proto';
import { canonicalJson, sha256Hex } from '@xinu/proto/signing';
import { threadOfRef } from '../connectors/mail/waiting.ts';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { Tx } from '../store/index.ts';
import type { DraftArgs } from '../voices/pipeline.ts';
import { BOOKING } from './booking-gate.ts';
import { type Desk, desksToTell, draftFor, noteTold } from './desks.ts';
import type { SourceItem } from './items.ts';

// A booking is extracted once. Only the desks without a draft are handed out again, from the current
// rows and the original authenticated mail. No words or addresses go in the list.
interface Pending {
  car: string;
  key: Desk['key'];
  request: string;
}
interface By {
  space: string;
  runId: string;
}

const digest = (runId: string, args: DraftArgs, { car, flight }: Desk): string =>
  sha256Hex(
    canonicalJson({
      runId,
      args: args as unknown as JsonObject,
      carRev: car.rev,
      flight: flight.id,
      flightRev: flight.rev,
    }),
  );

function requestFor(r: Reader, space: string, key: string) {
  return r
    .prepare(
      `SELECT i.ref, i.pending_desks FROM extracted_items i, json_each(i.pending_desks) d
     WHERE i.space = ? AND i.extractor = ? AND i.state = 'open' AND d.value ->> 'key' = ?`,
    )
    .get([space, BOOKING, key]);
}

/** Null means that this item has no outstanding handoff. An empty list means it no longer applies. */
export function waitingDesks(r: Reader, space: string, ref: string, now: number): Desk[] | null {
  const row = r
    .prepare(
      `SELECT pending_desks, account_id FROM extracted_items WHERE space = ? AND extractor = ? AND ref = ?
       AND state = 'open' AND pending_desks <> '[]'`,
    )
    .get([space, BOOKING, ref]);
  if (row === undefined) return null;
  const pending = JSON.parse(String(row['pending_desks'])) as Pending[];
  const cars = new Set(pending.map((p) => p.car));
  return desksToTell(r, space, now, cars).filter(
    (d) => threadOfRef(d.mail.ref)?.account === row['account_id'] && pending.some((p) => p.key === d.key),
  );
}

function setPending(
  t: Tx,
  space: string,
  ref: string,
  pending: Pending[],
  now: number,
  content?: string,
): void {
  t.prepare(
    `UPDATE extracted_items SET pending_desks = :pending, created_at = :now, content = coalesce(:content, content),
       state = CASE WHEN :pending = '[]' THEN 'done' ELSE 'open' END,
       pending_handles = CASE WHEN :pending = '[]' THEN '[]' ELSE pending_handles END
     WHERE space = :space AND extractor = :extractor AND ref = :ref AND state = 'open'`,
  ).run({ pending: JSON.stringify(pending), now, space, extractor: BOOKING, ref, content: content ?? null });
}

/** A second mail concerning the same landing must leave the first one's outstanding request alone. */
export function offerDeskDrafts(
  t: Tx,
  by: By,
  item: Pick<SourceItem, 'ref' | 'accountId'> & { content?: string },
  now: number,
  desks: readonly Desk[],
  mails: ReadonlyMap<string, SourceItem>,
): (JsonObject & DraftArgs)[] {
  const pending: Pending[] = [];
  const drafts: (JsonObject & DraftArgs)[] = [];
  for (const desk of desks) {
    const mail = mails.get(desk.mail.ref);
    if (mail === undefined || mail.accountId !== item.accountId || mail.content !== desk.mail.digest)
      continue;
    const draft = draftFor(desk, mail);
    if (draft === null) continue;
    const other = requestFor(t, by.space, desk.key);
    if (other !== undefined && other['ref'] !== item.ref) continue;
    pending.push({ car: desk.car.id, key: desk.key, request: digest(by.runId, draft, desk) });
    drafts.push(draft);
  }
  if (pending.length > 0 || item.content === undefined)
    setPending(t, by.space, item.ref, pending, now, item.content);
  return drafts;
}

/** Check again after composition. A stale run, a different request or a second step cannot claim this draft. */
export function requireDeskDraft(
  r: Reader,
  by: By,
  args: DraftArgs,
  now: number,
): {
  ref: string;
  desk: Desk;
  rest: Pending[];
} {
  const row = requestFor(r, by.space, args.desk ?? '');
  const pending = JSON.parse(String(row?.['pending_desks'] ?? '[]')) as Pending[];
  const job = pending.find((p) => p.key === args.desk);
  if (row !== undefined && job !== undefined && args.intent === 'review') {
    const desk = desksToTell(r, by.space, now, new Set([job.car])).find((d) => d.key === job.key);
    if (desk !== undefined && digest(by.runId, args, desk) === job.request)
      return { ref: String(row['ref']), desk, rest: pending.filter((p) => p.key !== job.key) };
  }
  throw new XinuError('conflict', 'This rental draft is no longer due or differs from the request.');
}

/** In the transaction that adds the draft and its card. A failure rolls all three back. */
export function saveDeskDraft(t: Tx, by: By, args: DraftArgs, now: number): void {
  const { ref, desk, rest } = requireDeskDraft(t, by, args, now);
  noteTold(t, desk, now);
  setPending(t, by.space, ref, rest, now);
}
