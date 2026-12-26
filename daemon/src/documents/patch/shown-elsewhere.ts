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

/** A chart on a sheet: what its formulas read, and how a person would find it. */
export interface Chart {
  sheet: number;
  reads: string[];
  says: string;
}
export function chartsIn(parts: Parts, main: Main): Chart[] {
  return main.sheets.flatMap(({ name, link }, sheet) => {
    if (link === undefined) return [];
    return [link.part, ...partsOf(parts, link.part, 'drawing')]
      .flatMap((p) => [...partsOf(parts, p, 'chart'), ...partsOf(parts, p, 'chartEx')])
      .map((part) => {
        const body = parts.text(part);
        const reads = [...body.matchAll(/<(?:\w+:)?f(?:\s[^>]*)?>([^<]+)<\/(?:\w+:)?f>/g)].map(([, f = '']) =>
          text(f),
        );
        const title = /<(?:\w+:)?title(?:\s[^>]*)?>([^]*?)<\/(?:\w+:)?title>/.exec(body)?.[1] ?? '';
        const words = [...title.matchAll(/<a:t>([^<]*)<\/a:t>/g)].map(([, t = '']) => t).join('');
        return {
          sheet,
          reads,
          says: `the chart ${words === '' ? '' : `"${text(words).slice(0, 80)}" `}on "${name}"`,
        };
      });
  });
}
/** A pivot table: the place of its source as the file writes it, or nothing for one from outside. */
export interface Pivot {
  source: string | undefined;
  says: string;
}
export function pivotsIn(parts: Parts, main: Main): Pivot[] {
  return main.sheets.flatMap(({ name, link }) =>
    (link === undefined ? [] : partsOf(parts, link.part, 'pivotTable')).map((part) => {
      const pivot = /<(?:\w+:)?pivotTableDefinition\s([^>]*)>/.exec(parts.text(part))?.[1] ?? '';
      const cache = partsOf(parts, part, 'pivotCacheDefinition')[0];
      return {
        source:
          cache === undefined
            ? undefined
            : /<(?:\w+:)?worksheetSource\s([^>]*)>/.exec(parts.text(cache))?.[1],
        says: `the pivot table "${text(attribute(pivot, 'name') ?? '')}" on "${name}"`,
      };
    }),
  );
}

/** Charts and pivot tables that keep a picture of a changed cell: they show old numbers until the app draws them anew. */
export function notUpdatedOf(parts: Parts, main: Main, changed: readonly Area[]): string[] {
  const out: string[] = [];
  let hasOldPivot = false;
  const isTouched = (areas: readonly Area[] | null): boolean =>
    areas === null || areas.some((a) => changed.some((c) => meets(a, c)));
  for (const { sheet, reads, says } of chartsIn(parts, main))
    if (reads.some((f) => isTouched(readsOf(f, sheet, main.known)))) out.push(says);
  for (const { source, says } of pivotsIn(parts, main)) {
    // From an outside source, or one that nobody can read here: our cells are not in it.
    if (source === undefined || !isTouched(sourceOf(source, main))) continue;
    hasOldPivot = true;
    out.push(says);
  }
  // They read what the pivot table shows, which is old until it is refreshed.
  if (hasOldPivot)
    for (const { name, link } of main.sheets)
      if (link !== undefined && /\bGETPIVOTDATA\(/i.test(parts.text(link.part)))
        out.push(`the formulas with GETPIVOTDATA on "${name}"`);
  return [...new Set(out)];
}

/** Null: nobody can say it, so it counts as touched. */
export function sourceOf(source: string, main: Main): Area[] | null {
  const [ref, sheet, name] = ['ref', 'sheet', 'name'].map((a) => attribute(source, a));
  if (ref === undefined) return name === undefined ? null : readsOf(text(name), 0, main.known);
  const area = areaOf(main.known.sheets.indexOf(text(sheet ?? '').toLowerCase()), ref);
  return area === null ? null : [area];
}
