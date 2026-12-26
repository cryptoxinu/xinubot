import { XinuError } from '../errors.ts';
import { isEmptyValue } from './canonical.ts';
import { keptOf } from './map.ts';
import { knownLine } from './meaning.ts';
import type { ErrandParts } from './parts.ts';
import { type SourceParts, valueOf } from './sources.ts';
import type { ErrandTabs, Look } from './tab.ts';
import type { Errand, KeptPage, PageMap, Plan, PlanLine } from './types.ts';
import { MOST_PAGES } from './types.ts';
import { RANK, keptOn } from './verify.ts';

const ends = (m: PageMap): boolean =>
  m.controls.some((c) => c.class === 'final' || c.class === 'order') &&
  !m.controls.some((c) => c.class === 'step');

/** Every page that can be read before anything is typed: this one, and those behind plain links to its steps (rule 5). */
export async function readPages(
  p: ErrandParts,
  tabs: ErrandTabs,
  e: Errand,
  signal: AbortSignal,
): Promise<{ look: Look; pages: KeptPage[]; isWhole: boolean; maps: PageMap[] }> {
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
  return { look, pages: all.map(keptOf), isWhole, maps: all };
}

/** A page is known by its fields, for its number is only the word of the site. */
export const isSamePage = (
  a: { fields: readonly { id: string }[] },
  b: { fields: readonly { id: string }[] },
): boolean => {
  const ids = (x: { fields: readonly { id: string }[] }): string =>
    [...new Set(x.fields.map((f) => f.id))].sort().join(' ');
  return ids(a) === ids(b);
};

/**
 * The lines for a page that nobody had read when the sheet was signed (rule 14). Null: it asks for something new, so the
 * owner sees it first.
 */
export function coveredLines(p: SourceParts, e: Errand, page: KeptPage): PlanLine[] | null {
  const { record } = e;
  if (record === undefined || page.receives.some((o) => !record.receives.includes(o))) return null;
  if (page.puzzle !== 'none' || page.wants !== undefined) return null;
  // Of money it says nothing but what stands on the sheet, and it binds the owner to no more.
  if (page.obligation === 'payment' || RANK[page.obligation] > RANK[record.obligation]) return null;
  if (
    page.money.said.some((l) => !(record.money?.said ?? []).includes(l)) ||
    page.money.count > page.money.said.length
  )
    return null;
  // On a page that the owner has seen, nothing more is sent along or sent elsewhere without them.
  if (page.isPart === true && (page.to.length > 0 || page.names.length > 0)) return null;
  const lines: PlanLine[] = [];
  const files = [...record.later.files];
  for (const f of page.fields) {
    if (f.refused !== undefined) return null;
    if (f.consent === 'opt_in' || (f.kind === 'check' && !f.required && f.consent === undefined)) {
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
  const all = [...plan.pages, ...plan.more];
  // What has come up on a page stands beside it, and both together are the page as it is.
  if (all.some((x) => isSamePage({ fields: keptOn(plan, x.page).flatMap((k) => k.fields) }, page)))
    return { plan: { ...plan, at }, is: 'known' };
  if (new Set(all.filter((x) => x.isPart !== true)).size >= MOST_PAGES)
    throw new XinuError('unsupported', `a form of more than ${MOST_PAGES} pages is the owner's`);
  return taken(p, e, { page, at, isWhole: plan.isWhole || ends(map) });
}
function taken(
  p: SourceParts,
  e: Errand,
  { page, at, isWhole }: { page: KeptPage; at: number; isWhole: boolean },
): { plan: Plan; is: 'covered' | 'new' } {
  const { plan } = e;
  const lines = coveredLines(p, e, page);
  if (lines === null) return { plan: { ...plan, at, isWhole, pages: [...plan.pages, page] }, is: 'new' };
  // It stays off the sheet, and what is known of the end of the form does too: the record was signed without it.
  return {
    plan: { ...plan, at, more: [...plan.more, page], lines: [...plan.lines, ...lines] },
    is: 'covered',
  };
}
/**
 * What has come up on the page at which the form stands since it was read: an answer can bring further questions. Null:
 * nothing has. `new`: the owner has to see it first.
 */
export function withNew(
  p: SourceParts,
  e: Errand,
  map: PageMap,
): { plan: Plan; is: 'covered' | 'new'; fields: string[] } | null {
  const kept = keptOn(e.plan, map.page);
  const now = keptOf(map);
  const isThere = (of: (k: KeptPage) => readonly string[], x: string): boolean =>
    kept.some((k) => of(k).includes(x));
  const page: KeptPage = {
    ...now,
    isPart: true,
    fields: now.fields.filter((f) => !isThere((k) => k.fields.map((x) => x.id), f.id)),
    names: now.names.filter((n) => !isThere((k) => k.names, n)),
    to: now.to.filter((n) => !isThere((k) => k.to, n)),
  };
  const saysMore = now.money.count > 0 && !kept.some((k) => k.money.digest === now.money.digest);
  const reaches = now.receives.some((o) => !(e.record?.receives ?? []).includes(o));
  const binds = RANK[now.obligation] > RANK[e.record?.obligation ?? 'none'];
  if (page.fields.length + page.names.length + page.to.length === 0 && !saysMore && !reaches && !binds)
    return null;
  return {
    ...taken(p, e, { page, at: e.plan.at, isWhole: e.plan.isWhole }),
    fields: page.fields.map((f) => f.id),
  };
}
