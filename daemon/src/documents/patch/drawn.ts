import { needsApp } from '../limits.ts';
import { listed } from '../telling.ts';
import { type Value, a1, tagsIn, valueIn } from './around.ts';
import { type Area, meets, written } from './references.ts';
import { type Scanned, readsOf } from './scan.ts';
import { type Pivot, chartsIn, formulasOnPivots, pivotsIn, sourceOf } from './shown-elsewhere.ts';
import type { Main, Put } from './workbook.ts';
import { type Parts, attribute, bytesOf, escaped, utf8 } from './zip.ts';

/** What an edit of rows does to cells that a chart or a pivot table reads. All areas are those of the old file. */
export interface RowsMoved {
  /** A reference as it has to stand afterwards. Throws for one that cannot follow. */
  text: (formula: string, sheet: number, what: string) => string;
  rows: (area: Area, what: string) => readonly [top: number, bottom: number];
  /** Whether one that stays as it is would mean other cells. Null: nobody can say what it reads. */
  isTorn: (area: Area | null) => boolean;
  /** Whether rows of data in it go or come to stand elsewhere, and whether some go or are new. */
  isShuffled: (area: Area) => boolean;
  isRecounted: (area: Area) => boolean;
  /** Whether it ends with the old rows and does not take the new ones in. */
  isShort: (area: Area) => boolean;
  /** Whether some of its cells come to stand without a result. */
  isOpen: (area: Area) => boolean;
  /** The sentence for something that would be torn from its rows. */
  torn: (what: string) => string;
}
export interface Drawn {
  /** Pivot tables, which show old numbers until the app works them out. */
  notUpdated: string[];
  notes: string[];
}

/** Points that a chart keeps of the cells it reads, and the element that holds them beside their reference. */
const POINTS = /^(?:strCache|numCache|multiLvlStrCache|dlblRangeCache|dlblFieldTableCache)$/;
const AROUND = /^(?:strRef|numRef|multiLvlStrRef|datalabelsRange|dlblFTEntry)$/;
const TAG = /<!--[^]*?-->|<(\/?)(?:[\w.-]+:)?([\w.-]+)((?:"[^"]*"|'[^']*'|[^<>"'])*)>/g;
interface Source {
  references: Value[];
  points: { from: number; to: number }[];
}
/** The references of a chart, each with the points that were read there. */
export function sourcesOf(text: string): Source[] {
  const out: Source[] = [];
  const open: { name: string; from: number; head: number; source?: Source }[] = [];
  const nearest = (): Source => {
    const found = open.findLast((x) => x.source !== undefined)?.source;
    if (found !== undefined) return found;
    const alone: Source = { references: [], points: [] };
    out.push(alone);
    return alone;
  };
  for (const m of text.matchAll(TAG)) {
    const [all, end, name, attributes = ''] = m;
    if (name === undefined) continue;
    const to = m.index + all.length;
    if (end === '/') {
      const tag = open.pop();
      if (tag === undefined) break;
      if (POINTS.test(name)) nearest().points.push({ from: tag.from, to });
      if (name === 'f' || name === 'sqref')
        nearest().references.push({ from: tag.head, to: m.index, text: text.slice(tag.head, m.index) });
    } else if (attributes.endsWith('/')) {
      if (POINTS.test(name)) nearest().points.push({ from: m.index, to });
    } else {
      const source: Source | undefined = AROUND.test(name) ? { references: [], points: [] } : undefined;
      if (source !== undefined) out.push(source);
      open.push({ name, from: m.index, head: to, ...(source === undefined ? {} : { source }) });
    }
  }
  return out;
}

const elements = (text: string, name: string): string[] =>
  [...text.matchAll(new RegExp(`<((?:[\\w.-]+:)?${name})(?=[\\s>])[^>]*>([^]*?)</\\1>`, 'g'))].map(
    ([, , body = '']) => body,
  );
/** Whether somebody has typed a text to a single point. One that names a cell or the point itself is no such text. */
const hasTypedLabel = (text: string): boolean =>
  elements(text, 'dLbl')
    .flatMap((label) => elements(label, 'tx'))
    .some((tx) =>
      elements(tx.replaceAll(/<((?:[\w.-]+:)?fld)(?=[\s>])[^]*?<\/\1>/g, ''), 't').some((t) =>
        /[\p{L}\p{N}]/u.test(utf8(t)),
      ),
    );
const HAS_POINTS = /<(?:[\w.-]+:)?(?:dPt|dLbl)[\s>]/;

/**
 * Charts and pivot tables follow the rows that they read (rules 15a and 15b). Of a chart every reference is written anew
 * as that of a formula, and the points that may be others now go, so that the app draws them from the cells. The source of
 * a pivot table follows where the app surely works the table out when it opens the file.
 */
export function drawAnew(
  o: { parts: Parts; main: Main; sheets: readonly (Scanned | undefined)[]; put: Put },
  moved: RowsMoved,
): Drawn {
  const { parts, main } = o;
  const [anew, spotted, short] = [new Set<string>(), new Set<string>(), new Set<string>()];
  const old = new Set<string>();
  const isOld = (areas: readonly Area[] | null): boolean =>
    areas === null || areas.some((a) => moved.isRecounted(a) || moved.isOpen(a));
  checkTied(o, moved);
  for (const chart of chartsIn(parts, main)) {
    const { part, sheet, says, reads } = chart;
    if (chart.isNewer) {
      const areas = reads.map((f) => readsOf(f, sheet, main.known));
      if (areas.some((all) => (all ?? [null]).some(moved.isTorn)))
        throw needsApp(moved.torn(`${says}, of a kind that nobody can draw anew here,`));
      // It is left as it is, also where it could take new rows in.
      const isShort = areas.some((all) => all?.some(moved.isShort) === true);
      if (isShort || reads.some((f) => moved.text(f, sheet, says) !== f)) short.add(says);
      else if (areas.some(isOld)) old.add(says);
      continue;
    }
    const text = parts.text(part);
    for (const { references, points } of sourcesOf(text)) {
      let isOther = false;
      for (const value of references) {
        const said = written(value.text);
        // `[0]` is the workbook itself, before a name of it.
        const own = said.replaceAll('[0]!', '');
        const next = moved.text(own, sheet, says);
        if (next !== own) {
          if (own !== said) throw needsApp(`nobody can say which cells ${says} reads`);
          o.put(part, { from: value.from, to: value.to, text: bytesOf(escaped(next)), kind: 'formula' });
        }
        const areas = readsOf(own, sheet, main.known);
        if (areas?.some(moved.isShort) === true) short.add(says);
        if (isOld(areas) || areas?.some(moved.isShuffled) === true) isOther = true;
        if (areas?.some(moved.isShuffled) !== true) continue;
        if (hasTypedLabel(text))
          throw needsApp(moved.torn(`a label that somebody typed to a single point of ${says}`));
        if (HAS_POINTS.test(text)) spotted.add(says);
      }
      if (!isOther) continue;
      anew.add(says);
      for (const { from, to } of points) o.put(part, { from, to, text: '', kind: 'points' });
    }
  }
  const pivots = pivotsIn(parts, main);
  for (const pivot of pivots) {
    const state = follow(o, moved, pivot, isOld);
    if (state !== 'same') for (const says of pivot.says) (state === 'short' ? short : old).add(says);
  }
  if (pivots.some((p) => p.says.some((says) => old.has(says))))
    for (const says of formulasOnPivots(parts, main)) old.add(says);
  const notes: string[] = [];
  if (short.size > 0)
    notes.push(`the new rows are not in ${listed([...short])}: its cells end with the old rows`);
  if (anew.size > 0)
    notes.push(`drawn from the rows as they stand now, once the app opens the file: ${listed([...anew])}`);
  if (spotted.size > 0)
    notes.push(
      `a colour or a label of a single point stays at its place and does not go with its row: ${listed([...spotted])}`,
    );
  return { notUpdated: [...old], notes };
}

/** Writes the source of a pivot table anew, and has the app work the table out when it opens the file. */
function follow(
  o: Parameters<typeof drawAnew>[0],
  moved: RowsMoved,
  pivot: Pivot,
  isOld: (areas: readonly Area[] | null) => boolean,
): 'same' | 'old' | 'short' {
  const { parts, main, put } = o;
  const says = pivot.says[0] ?? 'a pivot table';
  for (const set of pivot.sets)
    if ((sourceOf(set, main) ?? [null]).some(moved.isTorn))
      throw needsApp(moved.torn(`the cells of ${says}, which has several sources,`));
  const { source, part } = pivot;
  if (source === undefined) return 'same';
  const areas = sourceOf(source, main);
  const isWritten = attribute(source, 'ref') !== undefined;
  const isTorn = (areas ?? [null]).some(moved.isTorn);
  const isOther = isOld(areas);
  const why = isOther ? whyNot(o, moved, pivot, areas) : null;
  if (why !== null) {
    if (isTorn)
      throw needsApp(
        `${says} reads rows that would change, and it is not sure that the app works it out anew when it opens the file: ${why}`,
      );
    return isWritten && areas?.some((a) => moved.isRecounted(a)) === true ? 'short' : 'old';
  }
  const text = parts.text(part);
  if (isWritten)
    for (const tag of tagsIn(text, 'worksheetSource')) {
      const value = valueIn(tag, 'ref');
      const [area] = areas ?? [];
      if (value === null || area === undefined) continue;
      const rows = moved.rows(area, says);
      if (rows[0] !== area.top || rows[1] !== area.bottom)
        put(part, { from: value.from, to: value.to, text: a1(area, rows), kind: 'range' });
    }
  if (!isOther) return areas?.some(moved.isShort) === true ? 'short' : 'same';
  const [head] = tagsIn(text, 'pivotCacheDefinition');
  if (head === undefined) return 'old';
  const flag = valueIn(head, 'refreshOnLoad');
  if (flag !== null) {
    if (!isOn(flag.text)) put(part, { from: flag.from, to: flag.to, text: '1', kind: 'refresh' });
  } else {
    const to = head.head - 1;
    put(part, { from: to, to, text: ' refreshOnLoad="1"', kind: 'refresh' });
  }
  return 'old';
}
const isOn = (value: string | undefined): boolean => value === '1' || value === 'true';

/** Why nobody can be sure that the app works a pivot table out rightly when it opens the file. */
function whyNot(
  { parts, main, sheets }: Parameters<typeof drawAnew>[0],
  { isOpen }: RowsMoved,
  { part, on }: Pivot,
  areas: readonly Area[] | null,
): string | null {
  if (areas === null) return 'nobody can say which cells it reads';
  const [head] = tagsIn(parts.text(part), 'pivotCacheDefinition');
  if (/^(?:0|false)$/.test(attribute(head?.attributes ?? '', 'enableRefresh') ?? '1'))
    return 'it is set not to be refreshed';
  for (const sheet of on) {
    const page = main.sheets[sheet];
    const text = page?.link === undefined ? '' : parts.text(page.link.part);
    if (/<(?:[\w.-]+:)?sheetProtection\s[^>]*\bsheet\s*=\s*["'](?:1|true)["']/.test(text))
      return `it stands on the protected sheet "${page?.name ?? ''}"`;
  }
  // The app may read them for the table before it has worked them out.
  const isEmpty = (sheet: Scanned): boolean =>
    sheet.formulas.some((f) => {
      if (!areas.some((a) => meets(a, f.out))) return false;
      const end = sheet.text.indexOf(`</${sheet.prefix}c>`, f.at.to);
      return !sheet.text.slice(f.at.to, end).includes(`<${sheet.prefix}v`);
    });
  if (areas.some(isOpen) || sheets.some((s) => s !== undefined && isEmpty(s)))
    return 'some of them have no result until the app has worked them out';
  return null;
}

/** Shapes and controls that show or choose cells by a reference of their own, on any sheet. */
function checkTied({ parts, main }: Parameters<typeof drawAnew>[0], moved: RowsMoved): void {
  main.sheets.forEach(({ name, link }, sheet) => {
    if (link === undefined) return;
    for (const { type, part } of parts.links(link.part)) {
      if (type !== 'drawing' && type !== 'ctrlProp') continue;
      for (const [, , a, b] of parts
        .text(part)
        .matchAll(/\s(textlink|cellRange|fmlaLink|fmlaRange|fmlaTxbx)\s*=\s*(?:"([^"]+)"|'([^']+)')/g)) {
        const areas = readsOf(written(a ?? b ?? '').replaceAll('[0]!', ''), sheet, main.known);
        if ((areas ?? [null]).some(moved.isTorn))
          throw needsApp(moved.torn(`the cells of a shape or a control on "${name}"`));
      }
    }
  });
}
