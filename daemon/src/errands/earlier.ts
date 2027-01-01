import type { Reader } from '../engine/rows.ts';
import { canonicalAddress, requestKeyOf } from './app-key.ts';
import { compare, decimalOf, isEmptyValue } from './canonical.ts';
import { plainLabel } from './map.ts';
import { errandsWhere, linesOf } from './store.ts';
import type { Earlier, Errand, KeptField, KeptPage } from './types.ts';

/** 180 days, after which the same request is a new one (rule 25). */
const SAME_FOR_MS = 180 * 24 * 60 * 60_000;

const placeOf = (address: string): string => {
  const u = URL.parse(address);
  return u === null ? address : `${u.origin}${u.pathname.replace(/\/+$/, '')}`;
};
/** Where its button sends this page. One that is sent to its own address says nothing by what a bot has put behind that. */
function targetsOf(page: KeptPage): string[] {
  const own = placeOf(page.url);
  const all = page.to.map((to) => {
    const at = to.slice(to.indexOf(' ') + 1);
    return placeOf(at) === own ? own : (canonicalAddress(at) ?? at);
  });
  return [...new Set(all.length === 0 ? [own] : all)].sort();
}
const questionOf = (f: KeptField): string => `${f.kind} ${plainLabel(f.label)}`;

/** The request that this first page makes: where it goes and what it asks. Null: no page has been read. */
export function keyOfPages(key: string, space: string, pages: readonly KeptPage[]): string | null {
  const first = pages.find((x) => x.page === 1 && x.isPart !== true);
  if (first === undefined) return null;
  return requestKeyOf(key, { space, to: targetsOf(first), asks: first.fields.map(questionOf).sort() });
}

/** The answers that are the owner's own, by the question. What a bot has worded makes no other request of it. */
function answersOf(r: Reader, e: Errand): Map<string, { kind: KeptField['kind']; value: string }> {
  const fields = new Map([...e.plan.pages, ...e.plan.more].flatMap((x) => x.fields).map((f) => [f.id, f]));
  return new Map(
    linesOf(r, e.id, e.signedRev ?? e.rev).flatMap((l) => {
      const f = fields.get(l.field);
      const isOwn = ['owner', 'answer', 'figure', 'file'].includes(l.source.kind);
      if (f === undefined || !isOwn || isEmptyValue(f.kind, l.value)) return [];
      const value = l.source.kind === 'file' ? l.source.sha256 : l.value;
      return [[questionOf(f), { kind: f.kind, value }]];
    }),
  );
}
/** Two answers say the same, however a number is written: the second request is not another one by a nought behind it. */
function isOther(kind: KeptField['kind'], value: string, other: string): boolean {
  if (kind === 'file') return value !== other;
  const [a, b] = kind === 'number' ? [decimalOf(value), decimalOf(other)] : [null, null];
  return a === null || b === null ? compare(kind, value, other) === 'differs' : a !== b;
}
function saysOtherwise(r: Reader, a: Errand, b: Errand): boolean {
  const there = answersOf(r, b);
  return [...answersOf(r, a)].some(([q, { kind, value }]) => {
    const other = there.get(q);
    return other !== undefined && isOther(kind, value, other.value);
  });
}

/** It has not sent anything of its own yet. */
export const isUnderWay = (x: Pick<Earlier, 'state'>): boolean =>
  x.state === 'running' || x.state === 'puzzle';

/**
 * Earlier ones with this very request that may have reached the site: one that runs, was taken, or of which nobody knows,
 * however long ago that was. The one that went out last comes first. One of which the owner has said that it did not
 * arrive is among them: that it goes out once more is theirs to say. One that never let anything out and has ended counts
 * for nothing. The same request is the form at the same address, or one that goes to the same place with the same
 * questions, unless the owner's own answers say something else there. What a bot calls it, and the row that it is for,
 * make no difference.
 */
export function earlierOf(r: Reader, e: Errand, now: number): Earlier[] {
  // Whoever writes to a desk once more makes no second request of it.
  if (e.plan.chat !== undefined) return [];
  return errandsWhere(
    r,
    `(app_key = ? OR (space = ? AND form_digest = ?)) AND id <> ? AND by IS NOT NULL AND (
       (state = 'unconfirmed' AND resolved IS NULL)
       OR state IN ('running', 'puzzle', 'pressed')
       OR (pressed_at > ? AND (state = 'accepted' OR resolved IS NOT NULL)))
     ORDER BY state IN ('running', 'puzzle'), ifnull(pressed_at, created_at) DESC, id DESC`,
    [e.appKey, e.space, e.formDigest, e.id, now - SAME_FOR_MS],
  )
    .filter((x) => x.plan.chat === undefined)
    .filter((x) => (x.formDigest !== '' && x.formDigest === e.formDigest) || !saysOtherwise(r, e, x))
    .slice(0, 20)
    .map((x) => ({
      ...{ errandId: x.id, at: x.pressedAt ?? x.createdAt, state: x.state },
      ...(x.resolved === undefined ? {} : { resolved: x.resolved === 'arrived' }),
    }));
}
