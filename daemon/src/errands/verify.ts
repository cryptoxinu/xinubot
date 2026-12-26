import { XinuError } from '../errors.ts';
import { compare, isEmptyValue, type Now } from './canonical.ts';
import type { LineRow } from './store.ts';
import type { ErrandRecord, Errand, Field, PageMap } from './types.ts';

const RANK = { none: 0, unknown: 1, payment: 2 } as const;
export interface FieldNow {
  field: string;
  now: Now;
}

const stop = (why: string): never => {
  throw new XinuError('approval_mismatch', why);
};
/** A file field shows a name, and what was attached is known by its digest: the name is what can be compared. */
const shownIn = (f: Field, l: LineRow): string =>
  l.source.kind === 'file' ? l.source.name : f.kind === 'check' && l.value === '' ? 'false' : l.value;

/** Each field of the page beside its line. One that has no line has to be empty (rule 10). */
export const stateOf = (map: PageMap, lines: readonly LineRow[]): FieldNow[] =>
  map.fields.map((f) => {
    const l = lines.find((x) => x.field === f.id);
    if (l !== undefined) return { field: f.id, now: compare(f.kind, shownIn(f, l), baseName(f)) };
    return { field: f.id, now: isEmptyValue(f.kind, f.value) ? 'matches' : 'differs' };
  });
/** A browser puts a folder that is none before the name of a file. */
const baseName = (f: Field): string => (f.kind === 'file' ? (f.value.split(/[\\/]/).at(-1) ?? '') : f.value);

/** The page asks for nothing beyond what was signed: whom it sends to, and what it binds the owner to. */
export function requireSamePlace(e: Errand, record: ErrandRecord, map: PageMap): void {
  const other = map.receives.find((o) => !record.receives.includes(o));
  if (other !== undefined) stop(`the page would send to ${other}, which is not on the sheet`);
  if (map.origin !== e.origin && !record.receives.includes(map.origin))
    stop('the page is of a site that is not on the sheet');
  if (RANK[map.obligation] > RANK[record.obligation])
    stop('the page speaks of money now, and it did not when the owner signed');
}

/**
 * The last look before something goes out, with nothing given to the page yet (rules 10, 17 and 20): each line stands in
 * its field, no other field holds anything, and the control does what it did.
 */
export function requireAsSigned(
  e: Errand,
  o: { record: ErrandRecord; map: PageMap; lines: readonly LineRow[]; ref: string; is: 'step' | 'final' },
): void {
  const { map, record } = o;
  requireSamePlace(e, record, map);
  if (map.puzzle !== 'none') stop('the page has a check that only the owner can do');
  const control = map.controls.find((c) => c.ref === o.ref);
  if (control?.class !== o.is) stop('this control is not what it was when the owner signed');
  const wrong = stateOf(map, o.lines).find((x) => x.now !== 'matches');
  if (wrong !== undefined) {
    const label = map.fields.find((f) => f.id === wrong.field)?.label ?? wrong.field;
    stop(`the field "${label.slice(0, 200)}" does not hold what is on the sheet`);
  }
  const gone = o.lines.find((l) => l.page === map.page && !map.fields.some((f) => f.id === l.field));
  if (gone !== undefined && gone.value !== '') stop(`the field "${gone.label}" is not on the page any more`);
}
