import { trustedTime } from '../engine/periods.ts';
import { errandsWhere } from '../errands/store.ts';
import { hasTerm } from '../errands/term.ts';
import { inForce } from '../policy/mandates/rows.ts';
import type { Tx } from '../store/index.ts';

type Reader = Pick<Tx, 'prepare'>;

/** No owner is there. What the row says counts, and not what a caller says of the run. One that is not known is alone. */
export const isAlone = (r: Reader, runId: string): boolean =>
  r.prepare('SELECT attended FROM runs WHERE id = ?').get([runId])?.['attended'] !== 1;

/**
 * The files that a sheet of this run names by their digest, and under which name, for as long as the owner's signature on
 * it counts (L47, rule 16). The digest of the record that is signed covers each of them.
 */
export function signedFiles(r: Reader, runId: string): ReadonlyMap<string, string> {
  // The latest time that was written down. Each request to a model writes it, so in a run it is never old.
  const at = trustedTime(r);
  const signed = errandsWhere(r, "run_id = ? AND signed_rev = rev AND state IN ('running', 'puzzle')", [
    runId,
  ]).filter(
    ({ record, mandateId }) =>
      record !== undefined &&
      mandateId !== undefined &&
      record.limit.until > at &&
      inForce(r, mandateId, at) &&
      hasTerm(r, record),
  );
  return new Map(
    signed.flatMap(({ record }) =>
      (record?.lines ?? []).flatMap(({ source }): [string, string][] =>
        source.kind === 'file' ? [[source.sha256, source.name]] : [],
      ),
    ),
  );
}

/**
 * Whether a run without the owner has these bytes only because the owner once chose them for another run. A choice that is
 * stored is no permission: such a run asks on a card of its own, and waits for the tap.
 */
export function isOfOtherPick(
  r: Reader,
  digest: string,
  { runId, threadId }: { runId: string; threadId: string },
): boolean {
  if (!isAlone(r, runId)) return false;
  const row = r
    .prepare(
      `SELECT EXISTS (SELECT 1 FROM find_picks p WHERE p.picked ->> 'blob' = ?1 AND p.used_at IS NOT NULL
           AND p.space = h.space AND p.run_id <> ?2 AND p.picked ->> 'source' <> 'index') AS others,
         EXISTS (SELECT 1 FROM find_picks p WHERE p.picked ->> 'blob' = ?1 AND p.used_at IS NOT NULL
           AND p.run_id = ?2) AS own,
         EXISTS (SELECT 1 FROM file_refs f JOIN threads t ON t.id = f.thread_id
           WHERE f.sha256 = ?1 AND t.space = h.space) AS sent
       FROM threads h WHERE h.id = ?3`,
    )
    .get([digest, runId, threadId]);
  if (row?.['others'] !== 1 || row['own'] === 1 || row['sent'] === 1) return false;
  return !signedFiles(r, runId).has(digest);
}
