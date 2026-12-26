import { XinuError } from '../errors.ts';
import { isEmptyValue } from './canonical.ts';
import { keptOf } from './map.ts';
import { knownLine } from './meaning.ts';
import type { ErrandParts } from './parts.ts';
import { type SourceParts, valueOf } from './sources.ts';
import type { ErrandTabs, Look } from './tab.ts';
import type { Errand, KeptPage, PageMap, Plan, PlanLine } from './types.ts';
import { MOST_PAGES } from './types.ts';

const ends = (m: PageMap): boolean =>
  m.controls.some((c) => c.class === 'final' || c.class === 'order') &&
  !m.controls.some((c) => c.class === 'step');

/** Every page that can be read before anything is typed: this one, and those behind plain links to its steps (rule 5). */
export async function readPages(
  p: ErrandParts,
  tabs: ErrandTabs,
  e: Errand,
  signal: AbortSignal,
): Promise<{ look: Look; pages: KeptPage[]; isWhole: boolean }> {
  const first = await tabs.look(e, 1);
  const seen = new Map<number, PageMap>([[first.map.page, first.map]]);
  const own = first.map.url;
  const steps = first.map.steps.filter((u) => u !== own).slice(0, MOST_PAGES - 1);
  for (const url of steps) {
    if (signal.aborted) throw new XinuError('timeout', 'there was no time left to read every page');
    await p.browser().open(tabs.lease(e), url);
    const { map } = await tabs.look(e, seen.size + 1);
    // A site that lets nobody ahead shows the page that is open.
    if (!seen.has(map.page)) seen.set(map.page, map);
  }
  let look = first;
  if (steps.length > 0) {
    await p.browser().open(tabs.lease(e), e.address);
    look = await tabs.look(e, first.map.page);
  }
  const all = [...seen.values()].sort((a, b) => a.page - b.page);
  const told = Math.max(...all.map((m) => m.pagesKnown ?? 0));
  const last = all.at(-1);
  const isWhole = last !== undefined && ends(last) && (told === 0 || all.length >= told);
  return { look, pages: all.map(keptOf), isWhole };
}

/** A page is known by its fields, for its number is only the word of the site. */
export const isSamePage = (a: Pick<KeptPage, 'fields'>, b: Pick<KeptPage, 'fields'>): boolean => {
  const ids = (x: Pick<KeptPage, 'fields'>): string =>
    x.fields
      .map((f) => f.id)
      .sort()
      .join(' ');
  return ids(a) === ids(b);
};

/**
 * The lines for a page that nobody had read when the sheet was signed (rule 14). Null: it asks for something new, so the
 * owner sees it first.
 */
export function coveredLines(p: SourceParts, e: Errand, page: KeptPage): PlanLine[] | null {
  const { record } = e;
  if (record === undefined || page.receives.some((o) => !record.receives.includes(o))) return null;
  if (page.puzzle !== 'none' || page.obligation !== 'none' || page.wants !== undefined) return null;
  const lines: PlanLine[] = [];
  const files = [...record.later.files];
  for (const f of page.fields) {
    if (f.consent === 'opt_in') {
      if (f.value === 'true') lines.push({ field: f.id, source: { kind: 'blank', field: f.id } });
      continue;
    }
    if (f.kind === 'file' && files.length === 1 && files[0] !== undefined) {
      const line: PlanLine = { field: f.id, source: { kind: 'file', ...files[0], bytes: 0 } };
      if ('why' in valueOf(p, f, line)) return null;
      lines.push(line);
      files.pop();
      continue;
    }
    const known = knownLine(p, f);
    if (known !== null) lines.push(known);
    else if (f.required || !isEmptyValue(f.kind, f.value)) return null;
  }
  return lines;
}
/** Takes a page that has come up into the plan, at its place. */
export function withPage(
  p: SourceParts,
  e: Errand,
  map: PageMap,
): { plan: Plan; is: 'known' | 'covered' | 'new' } {
  const page = keptOf(map);
  const { plan } = e;
  const at = page.page;
  if ([...plan.pages, ...plan.more].some((x) => isSamePage(x, page)))
    return { plan: { ...plan, at }, is: 'known' };
  if (plan.pages.length + plan.more.length >= MOST_PAGES)
    throw new XinuError('unsupported', `a form of more than ${MOST_PAGES} pages is the owner's`);
  const lines = coveredLines(p, e, page);
  const isWhole = plan.isWhole || ends(map);
  if (lines === null) return { plan: { ...plan, at, isWhole, pages: [...plan.pages, page] }, is: 'new' };
  // It stays off the sheet, and what is known of the end of the form does too: the record was signed without it.
  return {
    plan: { ...plan, at, more: [...plan.more, page], lines: [...plan.lines, ...lines] },
    is: 'covered',
  };
}
