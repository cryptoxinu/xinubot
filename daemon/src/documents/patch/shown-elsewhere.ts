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

/** A chart on a sheet: its part, what its formulas read, and how a person would find it. */
export interface Chart {
  part: string;
  sheet: number;
  reads: string[];
  says: string;
  /** One of the kinds that came after 2013, such as a waterfall, which are written in another way. */
  isNewer: boolean;
}
export function chartsIn(parts: Parts, main: Main): Chart[] {
  return main.sheets.flatMap(({ name, link }, sheet) => {
    if (link === undefined) return [];
    const from = [link.part, ...partsOf(parts, link.part, 'drawing')];
    return ['chart', 'chartEx'].flatMap((type) =>
      from
        .flatMap((p) => partsOf(parts, p, type))
        .map((part) => {
          const body = parts.text(part);
          const reads = [
            ...body.matchAll(/<(?:[\w.-]+:)?(f|sqref)(?:\s[^>]*)?>([^<]+)<\/(?:[\w.-]+:)?\1>/g),
          ].map(([, , f = '']) => text(f));
          const title = /<(?:\w+:)?title(?:\s[^>]*)?>([^]*?)<\/(?:\w+:)?title>/.exec(body)?.[1] ?? '';
          const words = [...title.matchAll(/<a:t>([^<]*)<\/a:t>/g)].map(([, t = '']) => t).join('');
          return {
            ...{ part, sheet, reads, isNewer: type === 'chartEx' },
            says: `the chart ${words === '' ? '' : `"${text(words).slice(0, 80)}" `}on "${name}"`,
          };
        }),
    );
  });
}
/** What pivot tables are worked out from, and those that are. */
export interface Pivot {
  part: string;
  /** The place of the source as the file writes it, or nothing for one from outside. */
  source: string | undefined;
  /** The places of one that has several. */
  sets: string[];
  says: string[];
  /** The sheets on which they stand. */
  on: number[];
}
export function pivotsIn(parts: Parts, main: Main): Pivot[] {
  const all = new Map<string, Pivot>();
  const cacheOf = (part: string): Pivot => {
    const body = parts.text(part);
    const [source] = placesIn(body, 'worksheetSource');
    const cache = all.get(part) ?? { part, source, sets: placesIn(body, 'rangeSet'), says: [], on: [] };
    all.set(part, cache);
    return cache;
  };
  partsOf(parts, main.part, 'pivotCacheDefinition').forEach(cacheOf);
  main.sheets.forEach(({ name, link }, sheet) => {
    for (const part of link === undefined ? [] : partsOf(parts, link.part, 'pivotTable')) {
      const pivot = /<(?:\w+:)?pivotTableDefinition\s([^>]*)>/.exec(parts.text(part))?.[1] ?? '';
      for (const cache of partsOf(parts, part, 'pivotCacheDefinition').map(cacheOf)) {
        cache.says.push(`the pivot table "${text(attribute(pivot, 'name') ?? '')}" on "${name}"`);
        cache.on.push(sheet);
      }
    }
  });
  return [...all.values()];
}
const placesIn = (body: string, name: string): string[] =>
  [...body.matchAll(new RegExp(`<(?:\\w+:)?${name}\\s([^>]*)>`, 'g'))].map(([, a = '']) => a);

/** Charts and pivot tables that keep a picture of a changed cell: they show old numbers until the app draws them anew. */
export function notUpdatedOf(parts: Parts, main: Main, changed: readonly Area[]): string[] {
  const isTouched = (areas: readonly Area[] | null): boolean =>
    areas === null || areas.some((a) => changed.some((c) => meets(a, c)));
  const charts = chartsIn(parts, main).filter(({ sheet, reads }) =>
    reads.some((f) => isTouched(readsOf(f, sheet, main.known))),
  );
  // From an outside source, or one that nobody can read here: our cells are not in it.
  const pivots = pivotsIn(parts, main).filter(
    ({ source }) => source !== undefined && isTouched(sourceOf(source, main)),
  );
  return [
    ...new Set([
      ...charts.map((c) => c.says),
      ...pivots.flatMap((p) => p.says),
      ...(pivots.length === 0 ? [] : formulasOnPivots(parts, main)),
    ]),
  ];
}
/** They read what a pivot table shows, which is old until that is refreshed. */
export const formulasOnPivots = (parts: Parts, main: Main): string[] =>
  main.sheets
    .filter(({ link }) => link !== undefined && /\bGETPIVOTDATA\(/i.test(parts.text(link.part)))
    .map(({ name }) => `the formulas with GETPIVOTDATA on "${name}"`);

/** Null: nobody can say it, so it counts as touched. */
export function sourceOf(source: string, main: Main): Area[] | null {
  const [ref, sheet, name] = ['ref', 'sheet', 'name'].map((a) => attribute(source, a));
  if (ref === undefined) return name === undefined ? null : readsOf(text(name), 0, main.known);
  const area = areaOf(main.known.sheets.indexOf(text(sheet ?? '').toLowerCase()), ref);
  return area === null ? null : [area];
}
