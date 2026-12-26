import type { ErrandRecord, MandateDraft, TermDraft } from '@xinu/proto';
import { readRun } from '../engine/rows.ts';
import type { Reader } from '../engine/rows.ts';
import type { Tx } from '../store/index.ts';
import type { ErrandParts } from './parts.ts';
import { TOOL } from './parts.ts';
import { digestOfRecord } from './sheet.ts';
import type { Errand } from './types.ts';

/**
 * The permission for this one record (R-154): to type its lines, to send its pages on, and to press the last control once
 * when the owner has ticked the box. It names a digest and no site, so it is good for nothing else.
 */
export function termsFor(record: ErrandRecord): TermDraft[] {
  const digest = digestOfRecord(record);
  const term = (operation: string, submits: 0 | 1): TermDraft => ({
    ...{ tool: TOOL, operation, subject: { kind: 'errand', digest } },
    ...(submits === 1 ? { covers: ['errand'] } : {}),
    errand: { digest, notAfter: record.limit.until, submits },
    // The page is always the words of others. What the owner signs here is the exact text for it.
    coversTainted: true,
  });
  return [
    term('fill', 0),
    ...(record.releases.steps > 0 ? [term('step', 0)] : []),
    ...(record.releases.submit ? [term('submit', 1)] : []),
  ];
}

const grantsOf = (r: Reader, digest: string): string[] =>
  r
    .prepare(
      `SELECT id FROM grants WHERE state = 'in_force' AND json_extract(subject, '$.kind') = 'errand'
         AND json_extract(subject, '$.digest') = ?`,
    )
    .all([digest])
    .map((row) => String(row['id']));
export const hasTerm = (r: Reader, record: ErrandRecord): boolean =>
  grantsOf(r, digestOfRecord(record)).length > 0;

/** Takes back what was signed for a record, so that never two of them allow a press for one errand. */
export function endTerms(p: ErrandParts, t: Tx, record: ErrandRecord | undefined, reason: string): void {
  if (record === undefined) return;
  for (const id of grantsOf(t, digestOfRecord(record))) p.grants().revoke(t, id, reason);
}

const isWaiting = (r: Reader, pendingId: string): boolean =>
  r.prepare("SELECT 1 AS n FROM mandate_drafts WHERE id = ? AND state = 'open'").get([pendingId]) !==
  undefined;

/** Lays the terms for this record before the owner, on the sheet that this work stands under. Answers the offer's id. */
export function stageTerms(p: ErrandParts, t: Tx, e: Errand, record: ErrandRecord): string {
  const { mandate } = readRun(t, e.runId);
  const draft: MandateDraft = {
    ...{ bot: e.bot, space: e.space, add: termsFor(record) },
    ...(mandate === undefined ? { everyday: true } : { mandateId: mandate }),
    ...(e.pendingId !== undefined && isWaiting(t, e.pendingId) ? { pendingId: e.pendingId } : {}),
  };
  return p.mandates().stage(t, draft, { labels: e.labels }).pendingId;
}
export const isSigned = (r: Reader, pendingId: string): string | null => {
  const row = r
    .prepare("SELECT mandate_id FROM mandate_drafts WHERE id = ? AND state = 'accepted'")
    .get([pendingId]);
  return row === undefined ? null : String(row['mandate_id']);
};
