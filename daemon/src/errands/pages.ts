import { canonicalJson } from '@xinu/proto/signing';
import { XinuError } from '../errors.ts';
import { isOnSheet, isSeenAlong, keptAlong, nameIn } from './along.ts';
import { isEmptyValue } from './canonical.ts';
import { goesBy, keptOf } from './map.ts';
import { knownLine } from './meaning.ts';
import type { ErrandParts } from './parts.ts';
import { type SourceParts, valueOf } from './sources.ts';
import type { ErrandTabs, Look } from './tab.ts';
import type { Button, Errand, ErrandRecord, KeptField, KeptPage, PageMap, Plan, PlanLine } from './types.ts';
import { MOST_PAGES } from './types.ts';
import { RANK, buttonOn, keptOn } from './verify.ts';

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

/** The button says its value too, and not only its name. */
const saysValue = (sends: string): boolean => nameIn(sends) !== sends;
const buttonsIn = (record: ErrandRecord) => record.carries?.buttons ?? [];
/** The plan with this button as one of its page, and as the one that is pressed there. */
export function withButton(plan: Plan, page: number, b: Button, o: { isPressed: boolean }): Plan {
  const last = keptOn(plan, page).at(-1);
  const put = (k: KeptPage): KeptPage => {
    if (k !== last) return k;
    const buttons = [...k.buttons.filter((x) => x.id !== b.id), b];
    return { ...k, buttons, ...(o.isPressed ? { button: b, ...goesBy(k, b) } : {}) };
  };
  return { ...plan, pages: plan.pages.map(put), more: plan.more.map(put) };
}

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
  // Nothing is sent along that the owner has not read, and a page that they have seen goes nowhere else without them.
  if (!isOnSheet(page, record.carries?.names ?? [])) return null;
  if (page.isPart === true && page.to.length + page.buttons.length > 0) return null;
  // Its one button is known, and adds nothing but what the sheet says of another one already.
  if (page.button === undefined && page.buttons.length > 0) return null;
  if (page.button?.class === 'order') return null;
  const { sends } = page.button ?? {};
  if (sends !== undefined && !(saysValue(sends) && buttonsIn(record).some((b) => b.sends === sends)))
    return null;
  const lines: PlanLine[] = [];
  const files = [...record.later.files];
  for (const f of page.fields) {
    if (f.refused !== undefined) return null;
    const there = e.plan.lines.find((l) => l.field === f.id);
    if (there !== undefined) {
      // The page asks it otherwise now. What the owner has signed for it stays when it still says the same there.
      const [v, was] = [valueOf(p, f, there), record.lines.find((l) => l.field === f.id)];
      if ('why' in v || (was !== undefined && was.shown !== v.shown)) return null;
      continue;
    }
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
/** All that a line for it depends on: a page can come to want an answer, or to offer another one. */
const asks = (f: KeptField): string =>
  canonicalJson([
    ...[f.label, f.required, f.consent ?? '', f.link ?? '', f.mark ?? '', f.refused ?? ''],
    ...[f.maxChars ?? 0, f.pattern ?? '', f.accept ?? []],
    (f.options ?? []).map((o) => [o.value, o.text]),
  ]);
/**
 * Another button would be pressed than the one that was read. One that is only away for now is no other one: a page can
 * close it until everything is filled in, and it is not pressed as long as it is away.
 */
function isOtherButton(
  kept: readonly KeptPage[],
  now: { button: Button | undefined; buttons: readonly Button[] },
): boolean {
  const was = buttonOn(kept)?.id;
  if (now.button !== undefined) return now.button.id !== was;
  if (now.buttons.some((b) => b.id === was)) return false;
  const known = new Set(kept.flatMap((k) => k.buttons.map((b) => b.id)));
  return now.buttons.some((b) => !known.has(b.id));
}
/**
 * What has come up on the page at which the form stands since it was read: an answer can bring further questions. Null:
 * nothing has. `new`: the owner has to see it first.
 */
export function withNew(
  p: SourceParts,
  e: Errand,
  map: PageMap,
  /** What the owner has signed for this page. */
  values: readonly string[],
): { plan: Plan; is: 'covered' | 'new'; fields: string[] } | null {
  const kept = keptOn(e.plan, map.page);
  const { button, buttons, ...now } = keptOf(map);
  const isThere = (of: (k: KeptPage) => readonly string[], x: string): boolean =>
    kept.some((k) => of(k).includes(x));
  const fields = now.fields.flatMap((f): KeptField[] => {
    const was = kept.flatMap((k) => k.fields).findLast((x) => x.id === f.id);
    if (was === undefined) return [f];
    // What stands in it is known by now, and belongs on no page that is kept.
    return asks(was) === asks(f) ? [] : [{ ...f, value: was.value }];
  });
  const isOther = isOtherButton(kept, { button, buttons });
  const page: KeptPage = {
    ...now,
    buttons: isOther ? buttons : [],
    ...(isOther && button !== undefined ? { button } : {}),
    held: [],
    ...keptAlong(map.along.filter((a) => !isSeenAlong(a, kept, values))),
    ...{ isPart: true, fields },
    to: now.to.filter((n) => !isThere((k) => k.to, n)),
  };
  const saysMore = now.money.count > 0 && !kept.some((k) => k.money.digest === now.money.digest);
  const reaches = now.receives.some((o) => !(e.record?.receives ?? []).includes(o));
  const binds = RANK[now.obligation] > RANK[e.record?.obligation ?? 'none'];
  const count = page.fields.length + page.names.length + page.to.length + page.buttons.length;
  if (count === 0 && !saysMore && !reaches && !binds) return null;
  return {
    ...taken(p, e, { page, at: e.plan.at, isWhole: e.plan.isWhole }),
    fields: page.fields.map((f) => f.id),
  };
}
