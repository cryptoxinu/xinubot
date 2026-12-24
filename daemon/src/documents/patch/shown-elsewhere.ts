import { type Area, areaOf, meets } from './references.ts';
import { readsOf } from './scan.ts';
import type { Main } from './workbook.ts';
import { type Parts, attribute, plain, utf8 } from './zip.ts';

const partsOf = (parts: Parts, from: string, type: string): string[] =>
  parts
    .links(from)
    .filter((l) => l.type === type && parts.names.includes(l.part))
    .map((l) => l.part);
const text = (raw: string): string => plain(utf8(raw)).replaceAll(/\s+/g, ' ').trim();

/** Charts and pivot tables that keep a picture of a changed cell: they show old numbers until the app draws them anew. */
export function notUpdatedOf(parts: Parts, main: Main, changed: readonly Area[]): string[] {
  const out: string[] = [];
  let hasOldPivot = false;
  const isTouched = (areas: readonly Area[] | null): boolean =>
    areas === null || areas.some((a) => changed.some((c) => meets(a, c)));
  main.sheets.forEach(({ name, link }, index) => {
    if (link === undefined) return;
    const charts = [link.part, ...partsOf(parts, link.part, 'drawing')].flatMap((p) => [
      ...partsOf(parts, p, 'chart'),
      ...partsOf(parts, p, 'chartEx'),
    ]);
    for (const part of charts) {
      const body = parts.text(part);
      const reads = [...body.matchAll(/<(?:\w+:)?f(?:\s[^>]*)?>([^<]+)<\/(?:\w+:)?f>/g)].map(([, f = '']) =>
        readsOf(text(f), index, main.known),
      );
      if (!reads.some(isTouched)) continue;
      const title = /<(?:\w+:)?title(?:\s[^>]*)?>([^]*?)<\/(?:\w+:)?title>/.exec(body)?.[1] ?? '';
      const words = [...title.matchAll(/<a:t>([^<]*)<\/a:t>/g)].map(([, t = '']) => t).join('');
      out.push(`the chart ${words === '' ? '' : `"${text(words).slice(0, 80)}" `}on "${name}"`);
    }
    for (const part of partsOf(parts, link.part, 'pivotTable')) {
      const pivot = /<(?:\w+:)?pivotTableDefinition\s([^>]*)>/.exec(parts.text(part))?.[1] ?? '';
      const cache = partsOf(parts, part, 'pivotCacheDefinition')[0];
      const source =
        cache === undefined ? undefined : /<(?:\w+:)?worksheetSource\s([^>]*)>/.exec(parts.text(cache))?.[1];
      // From an outside source, or one that nobody can read here: our cells are not in it.
      if (source === undefined) continue;
      if (!isTouched(sourceOf(source, main))) continue;
      hasOldPivot = true;
      out.push(`the pivot table "${text(attribute(pivot, 'name') ?? '')}" on "${name}"`);
    }
  });
  // They read what the pivot table shows, which is old until it is refreshed.
  if (hasOldPivot)
    for (const { name, link } of main.sheets)
      if (link !== undefined && /\bGETPIVOTDATA\(/i.test(parts.text(link.part)))
        out.push(`the formulas with GETPIVOTDATA on "${name}"`);
  return [...new Set(out)];
}

/** Null: nobody can say it, so it counts as touched. */
function sourceOf(source: string, main: Main): Area[] | null {
  const [ref, sheet, name] = ['ref', 'sheet', 'name'].map((a) => attribute(source, a));
  if (ref === undefined) return name === undefined ? null : readsOf(text(name), 0, main.known);
  const area = areaOf(main.known.sheets.indexOf(text(sheet ?? '').toLowerCase()), ref);
  return area === null ? null : [area];
}
