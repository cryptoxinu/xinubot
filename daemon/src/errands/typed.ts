import type { Reader } from '../engine/rows.ts';
import { requireSigned, sourcesIn } from './flow.ts';
import type { ErrandParts } from './parts.ts';
import { fieldsOf, sheetOf } from './sheet.ts';
import { digestOfValue, valueOf } from './sources.ts';
import type { LineRow } from './store.ts';
import type { Errand } from './types.ts';

/**
 * What may stand on a page, worked out anew from the sources at this moment (rule 7): the lines of the signed sheet, and
 * those that a page of rule 14 got since.
 */
export function linesNow(p: ErrandParts, r: Reader, e: Errand): LineRow[] {
  const parts = sourcesIn(p, r, e);
  const { values } = sheetOf(parts, e, e.rev, { isLaidOut: true });
  const signed = new Map((e.record?.lines ?? []).map((l) => [l.field, l]));
  const own = fieldsOf(e.plan).flatMap(({ page, field: f }): LineRow[] => {
    const [value, line] = [values.get(f.id), signed.get(f.id)];
    if (value === undefined || line?.digest !== digestOfValue(f.kind, value)) return [];
    return [{ ...{ field: f.id, page, label: f.label, value }, source: line.source, state: 'planned' }];
  });
  const later = fieldsOf({ pages: e.plan.more }).flatMap(({ page, field: f }): LineRow[] => {
    const line = e.plan.lines.find((l) => l.field === f.id);
    const v = line === undefined ? null : valueOf(parts, f, line);
    if (v === null || 'why' in v) return [];
    // Without a sheet only what is not held goes there, and a file that the sheet names.
    if (v.held && v.source.kind !== 'file') return [];
    return [{ ...{ field: f.id, page, label: f.label, value: v.value }, source: v.source, state: 'planned' }];
  });
  return [...own, ...later];
}
/** The lines for the page at which the form stands, by the words of what is signed for it. */
export function signedLines(
  p: ErrandParts,
  r: Reader,
  id: string,
  target: Record<string, unknown>,
): { e: Errand; lines: LineRow[] } {
  // Its own dispatch has made it `pressed`, by what was signed.
  const e = requireSigned(p, r, id, target, ['running', 'pressed']);
  return { e, lines: linesNow(p, r, e) };
}
/** Of each line in a release the digest of its value, which is all that the ledger keeps. */
export const digestsOf = (lines: readonly LineRow[]): Record<string, string> =>
  Object.fromEntries(
    lines.map((l) => [l.field, digestOfValue(l.source.kind === 'file' ? 'file' : 'text', l.value)]),
  );
