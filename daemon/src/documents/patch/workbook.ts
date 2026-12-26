import { DocFault, broken, needsApp, tooLarge, wrong } from '../limits.ts';
import { type OneCell, mayName } from '../edits.ts';
import type { OwnersWord } from '../signed.ts';
import { type Moment, instantOf } from '../dates.ts';
import type { CellValue } from '../types.ts';
import type { Format } from '../formats.ts';
import { letterOf } from '../refs.ts';
import { Unsigned } from '../unsign/unsign.ts';
import { type WaysOut, waysOutOf } from './functions.ts';
import { notUpdatedOf } from './shown-elsewhere.ts';
import { type Area, type Names, type NamedTable, areaOf, dependants, holds } from './references.ts';
import { type Scanned, cellKey, prefixOf, scan } from './scan.ts';
import { formatsIn, is1904 } from './styles.ts';
import {
  type ChangedSpan,
  type Link,
  Parts,
  type Span,
  attribute,
  bytesOf,
  escaped,
  plain,
  replaceParts,
  utf8,
  writeSpans,
} from './zip.ts';

export type SpanKind =
  | 'cell'
  | 'cached_value'
  | 'calc_flag'
  | 'signature'
  /** Of an edit that adds rows: new rows, numbers of rows that went down, references and formulas that follow. */
  | 'row'
  | 'place'
  | 'range'
  | 'formula'
  /** Of a chart that reads other cells now: the points that it kept. Of a pivot table: that it is worked out anew. */
  | 'points'
  | 'refresh';
export type Put = (part: string, span: Span<SpanKind>) => void;

export interface Patched {
  bytes: Buffer;
  /** Everything outside these places is as it was, byte for byte. */
  manifest: ChangedSpan<SpanKind>[];
  /** Formula cells whose stored value was taken away. */
  derived: { sheet: string; ref: string }[];
  /** Charts and pivot tables that show old numbers until the app refreshes them. */
  notUpdated: string[];
  /** Texts that begin like a formula and were stored as texts. */
  asText: string[];
  /** Formulas that hand the new values to a service or a program when the app works them out. */
  sends: string[];
  /** What stands beside a changed cell and was left as it is: a link, a rule for its values. */
  notes: string[];
  /** Cells that a signature or its day has filled, with what is left of them, and one line for each signature. */
  emptied: OneCell[];
  takenOut: string[];
  /** Something in it may be a signature, and nobody can tell. */
  isUnsure: boolean;
}

/** What the workbook says of its sheets, names and tables. */
export interface Main {
  part: string;
  text: string;
  prefix: string;
  sheets: { name: string; link: Link | undefined }[];
  known: Names;
  blocked: { area: Area; why: string }[];
  waysOut: WaysOut;
}

const decoded = (tag: string, name: string): string => plain(utf8(attribute(tag, name) ?? ''));

export function readMain(parts: Parts): Main {
  const part = parts.links('').find((l) => l.type === 'officeDocument')?.part;
  if (part === undefined) throw broken('it is no Office file');
  const text = parts.text(part);
  const p = prefixOf(text, 'workbook');
  const links = parts.links(part);
  const sheets = [...text.matchAll(new RegExp(`<${p}sheet\\s([^>]*)>`, 'g'))].map(([, a = '']) => ({
    name: decoded(a, 'name'),
    link: links.find((l) => l.id === attribute(a, '[\\w]+:id')),
  }));
  const known: Names = {
    sheets: sheets.map((s) => s.name.toLowerCase()),
    ...{ names: new Map(), tables: new Map() },
  };
  for (const [, a = '', body = ''] of text.matchAll(
    new RegExp(`<${p}definedName\\s([^>]*)>([^<]*)</`, 'g'),
  )) {
    const scope = attribute(a, 'localSheetId');
    known.names.set(
      `${scope === undefined ? '' : `${scope}!`}${decoded(a, 'name').toLowerCase()}`,
      plain(utf8(body)),
    );
  }
  const texts = new Map<string, string>();
  for (const [id, said] of known.names) {
    const name = id.replace(/^\d+!/, '');
    texts.set(name, `${texts.get(name) ?? ''} ${said}`);
  }
  const waysOut = waysOutOf({ names: texts, programs: programsIn(parts, text, links) });
  const main: Main = { part, text, prefix: p, sheets, known, blocked: [], waysOut };
  sheets.forEach(({ link }, index) => {
    for (const l of link === undefined ? [] : parts.links(link.part)) {
      if (l.type === 'table') readTable(parts.text(l.part), index, main);
      else if (l.type === 'pivotTable') readPivot(parts.text(l.part), index, main);
    }
  });
  return main;
}

/** The numbers of the links that lead to a running program and not to a file. */
function programsIn(parts: Parts, text: string, links: readonly Link[]): Set<number> {
  const out = new Set<number>();
  [...text.matchAll(/<(?:\w+:)?externalReference\s([^>]*)>/g)].forEach(([, a = ''], i) => {
    const link = links.find((l) => l.id === attribute(a, '[\\w]+:id'));
    if (link !== undefined && /<(?:\w+:)?(?:dde|ole)Link[\s>]/.test(parts.text(link.part))) out.add(i + 1);
  });
  return out;
}

function readTable(text: string, index: number, { known, blocked }: Main): void {
  const head = new RegExp(`<${prefixOf(text, 'table')}table\\s([^>]*)>`).exec(text)?.[1] ?? '';
  const at = areaOf(index, attribute(head, 'ref') ?? '');
  if (at === null) throw broken('a table has no sound range');
  const table: NamedTable = {
    ...at,
    ...{
      header: Number(attribute(head, 'headerRowCount') ?? 1),
      totals: Number(attribute(head, 'totalsRowCount') ?? 0),
    },
    columns: [...text.matchAll(/<(?:\w+:)?tableColumn\s([^>]*)>/g)].map(([, a = '']) =>
      decoded(a, 'name').toLowerCase(),
    ),
  };
  known.tables.set(decoded(head, 'displayName').toLowerCase(), table);
  const { top, bottom, header, totals } = table;
  if (header > 0)
    blocked.push({ area: { ...at, bottom: top + header - 1 }, why: 'it names a column of a table' });
  if (totals > 0)
    blocked.push({ area: { ...at, top: bottom - totals + 1 }, why: 'it is in the row of totals of a table' });
  blocked.push({
    area: { ...at, top: bottom + 1, bottom: bottom + 1 },
    why: 'it stands right under a table, which would have to grow',
  });
}

function readPivot(text: string, index: number, { blocked }: Main): void {
  const place = /<(?:\w+:)?location\s([^>]*)>/.exec(text)?.[1] ?? '';
  const at = areaOf(index, attribute(place, 'ref') ?? '');
  if (at === null) throw broken('a pivot table has no sound range');
  // The filters of a pivot table stand above it, with one empty row between.
  const filters = Number(attribute(place, 'rowPageCount') ?? 0);
  const top = Math.max(1, at.top - (filters > 0 ? filters + 1 : 0));
  blocked.push({ area: { ...at, top }, why: 'a pivot table fills it' });
}

const DAY_MS = 86_400_000;
/** The number of a day in one of the two systems. The system of 1900 has a 29 February in that year. */
export function serialOf(moment: Moment, from1904: boolean): string | null {
  const ms = instantOf(moment);
  if (Number.isNaN(ms)) return null;
  const day = Math.floor(ms / DAY_MS);
  const number = from1904 ? day + 24_107 : day + 25_569 - (day + 25_569 < 61 ? 1 : 0);
  if (number < (from1904 ? 0 : 1)) return null;
  const digits = String(Number((number + (ms - day * DAY_MS) / DAY_MS).toPrecision(15)));
  return digits.includes('e') ? null : digits;
}

const LONGEST = 32_767;
// eslint-disable-next-line no-control-regex -- signs that no XML can hold
const NO_XML = /[\0-\x08\x0b-\x1f\ufffe\uffff]/;

export function checkText(value: string, ref: string): void {
  // `_x0041_` stands for a letter in these files, so such a text would come back as another one.
  if (value.length > LONGEST || NO_XML.test(value) || /_x[0-9a-f]{4}_/i.test(value) || !value.isWellFormed())
    throw wrong(`the new text of ${ref} is longer than a cell can hold or has signs that no cell can hold`);
}

/** The type and the inside of a cell with this value. */
export function contentOf(
  value: CellValue,
  o: { ref: string; prefix: string; format: Format; from1904: boolean; formulasAsText: boolean },
): { type: string; body: string } {
  const { ref, prefix: p, format } = o;
  const number = (digits: string): { type: string; body: string } => ({
    type: '',
    body: `<${p}v>${digits}</${p}v>`,
  });
  const isDay = format.kind === 'date' || format.kind === 'datetime';
  if (value === null) return { type: '', body: '' };
  if (typeof value === 'boolean') return { type: ' t="b"', body: `<${p}v>${value ? 1 : 0}</${p}v>` };
  if (typeof value === 'object') {
    if ('n' in value) {
      if (isDay) throw wrong(`${ref} shows a day. Give {date: "2026-03-31"} and no number`);
      return number(digitsOf(value.n, ref));
    }
    if (!isDay) throw needsApp(`${ref} has no format for a day, so a day would be seen there as a number`);
    const serial = serialOf(value, o.from1904);
    if (serial === null) throw wrong(`${ref}: there is no such day or time in this workbook`);
    return number(serial);
  }
  if (value.startsWith('=') && !o.formulasAsText)
    throw needsApp(`the new value of ${ref} is a formula, and only the app can work one out`);
  checkText(value, ref);
  return {
    type: ' t="inlineStr"',
    body: `<${p}is><${p}t xml:space="preserve">${escaped(value)}</${p}t></${p}is>`,
  };
}
export function digitsOf(n: string, ref: string): string {
  if (!/^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(n) || !Number.isFinite(Number(n)))
    throw wrong(`the new value of ${ref} is no number`);
  if (
    n
      .replace(/[eE].*$/, '')
      .replaceAll(/[-.]/g, '')
      .replace(/^0+/, '').length > 15
  )
    throw wrong(`the new number of ${ref} has more than the 15 digits that a workbook keeps`);
  return n;
}

const withoutType = (attributes: string): string =>
  attributes
    .replace(/\/$/, '')
    .replace(/\s+t\s*=\s*(?:"[^"]*"|'[^']*')/, '')
    .trimEnd();

interface Target extends OneCell {
  at: Area;
}
function targetsOf(main: Main, cells: readonly OneCell[]): Target[] {
  const targets = cells.map((c): Target => {
    const index = main.known.sheets.indexOf(c.sheet.toLowerCase());
    if (index < 0)
      throw new DocFault(
        'not_found',
        `there is no sheet "${c.sheet}". There is: ${main.sheets.map((s) => `"${s.name}"`).join(', ')}`,
      );
    const at = /^[A-Za-z]{1,3}[1-9]\d{0,6}$/.test(c.ref) ? areaOf(index, c.ref) : null;
    if (at === null) throw wrong(`"${c.ref}" is no cell. Give one as B4`);
    return { ...c, ref: c.ref.toUpperCase(), at };
  });
  // Two new cells at one place go in order.
  return targets.sort((a, b) => a.at.top - b.at.top || a.at.left - b.at.left);
}

/**
 * Sets literal values in cells, takes away the stored value of every formula that hangs on them, and asks the app for a
 * full calculation (rules 15 to 17). It works out no formula. What it cannot do without a loss it refuses, before
 * anything is written.
 */
export function patchWorkbook(
  bytes: Buffer,
  cells: readonly OneCell[],
  o: { formulasAsText: boolean; onSigned?: OwnersWord },
): Patched {
  const parts = new Parts(bytes);
  const unsigned = new Unsigned(parts, o.onSigned);
  const main = readMain(parts);
  const all = unsigned.cells(cells);
  const targets = targetsOf(main, all);
  const sheets = main.sheets.map(({ name, link }, index) => {
    if (link?.type !== 'worksheet') return undefined;
    const rows = new Set(targets.filter((t) => t.at.sheet === index).map((t) => t.at.top));
    return scan(
      { index, name, part: link.part, text: parts.text(link.part) },
      main.known,
      rows,
      main.waysOut,
    );
  });

  const spans = new Map<string, Span<SpanKind>[]>();
  const put: Put = (part, span) => {
    const list = spans.get(part);
    if (list === undefined) spans.set(part, [span]);
    else list.push(span);
  };
  const from1904 = is1904(main.text);
  const set = { formats: formatsIn(parts, main.part), from1904, formulasAsText: o.formulasAsText };
  for (const t of targets) {
    const sheet = sheets[t.at.sheet];
    if (sheet === undefined) throw needsApp(`"${t.sheet}" is no sheet of cells`);
    setCell(sheet, t, main, set, put);
  }

  const found = dependants(
    sheets.flatMap((s) => s?.formulas ?? []),
    targets.map((t) => t.at),
  );
  if (found === null)
    throw tooLarge('too many formulas hang on each other in this workbook to be followed here');
  const calc = new RegExp(`<${main.prefix}calcPr(?=[\\s/>])([^>]*?)(/?)>`).exec(main.text);
  if (found.size > 0 && attribute(calc?.[1] ?? '', 'calcMode') === 'manual')
    throw needsApp(
      'the workbook calculates only by hand, and formulas hang on these cells: nobody would see that their results are old',
    );
  const derived: Patched['derived'] = [];
  for (const sheet of sheets) {
    if (sheet === undefined) continue;
    const areas = [...found].filter((f) => f.sheet === sheet.index).map((f) => f.out);
    if (areas.length > 0) clear(sheet, areas, put, derived);
  }
  const notUpdated = notUpdatedOf(parts, main, [
    ...targets.map((t) => t.at),
    ...[...found].map((f) => f.out),
  ]);
  if (found.size > 0 || notUpdated.length > 0) flag(main, calc, (span) => put(main.part, span));

  const manifest: ChangedSpan<SpanKind>[] = [];
  const next = new Map<string, Buffer>();
  for (const part of new Set([...spans.keys(), ...unsigned.touched])) {
    const text =
      part === main.part ? main.text : (sheets.find((s) => s?.part === part)?.text ?? parts.text(part));
    const made = writeSpans(part, text, unsigned.spans(part, spans.get(part) ?? []));
    manifest.push(...made.manifest);
    next.set(part, made.bytes);
  }
  const made = replaceParts(parts.zip, next, unsigned.parts);
  const { notes, takenOut, isUnsure } = unsigned.done(
    made,
    cells.some((c) => mayName(c.value)),
  );
  return {
    ...{ bytes: made, manifest, derived, emptied: all.slice(cells.length), takenOut, isUnsure },
    notUpdated,
    sends: [...found]
      .sort((a, b) => a.sheet - b.sheet || a.row - b.row || a.column - b.column)
      .flatMap(({ sheet, row, column, waysOut }) =>
        waysOut.map((way) => `${main.sheets[sheet]?.name ?? ''}!${letterOf(column)}${row} (${way})`),
      ),
    notes: [...notes, ...targets.flatMap((t) => besideCell(sheets[t.at.sheet], t))],
    asText: targets.flatMap((t) =>
      typeof t.value === 'string' && t.value.startsWith('=') ? [`${t.sheet}!${t.ref}`] : [],
    ),
  };
}

function setCell(
  sheet: Scanned,
  t: Target,
  main: Main,
  o: { formats: (style: string | undefined) => Format; from1904: boolean; formulasAsText: boolean },
  put: Put,
): void {
  const { sheet: index, top: row, left: column } = t.at;
  const { prefix: p, text } = sheet;
  const ref = `${sheet.name}!${t.ref}`;
  if (isProtected(sheet)) throw needsApp(`the sheet "${sheet.name}" is protected`);
  if (!holds(sheet.used, index, row, column))
    throw needsApp(`${ref} lies outside the cells that the sheet uses`);
  for (const b of main.blocked)
    if (holds(b.area, index, row, column)) throw needsApp(`${ref} cannot be set here: ${b.why}`);
  if (sheet.arrays.some((a) => holds(a, index, row, column)))
    throw needsApp(`a formula that fills several cells fills ${ref}`);
  if (sheet.formulas.some((f) => f.row === row && f.column === column))
    throw needsApp(`${ref} holds a formula, and a value in its place would end it`);
  for (const [, a = ''] of text.matchAll(new RegExp(`<${p}mergeCell\\s([^>]*)>`, 'g'))) {
    const range = attribute(a, 'ref') ?? '';
    const m = areaOf(index, range);
    if (m !== null && holds(m, index, row, column) && (m.top !== row || m.left !== column))
      throw needsApp(`${ref} is part of the merged cells ${range}. Set ${letterOf(m.left)}${m.top}`);
  }
  const content = (style: string | undefined): { type: string; body: string } =>
    contentOf(t.value, { ...o, ref, prefix: p, format: o.formats(style) });

  const cell = sheet.cells.get(cellKey(row, column));
  if (cell !== undefined) {
    if (/\s(?:vm|cm)\s*=/.test(cell.attributes))
      throw needsApp(`${ref} holds more than a value, such as a picture or a data type`);
    const { type, body } = content(attribute(cell.attributes, 's'));
    const start = `<${p}c${withoutType(cell.attributes)}${type}`;
    const now = body === '' ? `${start}/>` : `${start}>${bytesOf(body)}</${p}c>`;
    put(sheet.part, { from: cell.from, to: cell.to, text: now, kind: 'cell' });
    return;
  }
  // The cell is empty and has no element yet. It takes the format of its row, or else of its column.
  const line = sheet.rows.get(row);
  if (line === undefined) throw needsApp(`the file holds no row ${row} on "${sheet.name}"`);
  const reach = (attribute(line.attributes, 'spans') ?? `${column}:${column}`).split(/[\s:]+/).map(Number);
  if (column < Math.min(...reach) || column > Math.max(...reach))
    throw needsApp(`${ref} lies outside the cells that its row uses`);
  const style = styleAt(sheet, line, column);
  const { type, body } = content(style);
  if (body === '') return;
  const from = line.cells.find((c) => c.column > column)?.from ?? line.end;
  const made = `<${p}c r="${t.ref}"${style === undefined ? '' : ` s="${style}"`}${type}>${body}</${p}c>`;
  put(sheet.part, { from, to: from, text: bytesOf(made), kind: 'cell' });
}

/** The format that an empty cell of this row has: that of the row, or else of its column. */
export function styleAt(
  { text, prefix: p }: Pick<Scanned, 'text' | 'prefix'>,
  line: { attributes: string },
  column: number,
): string | undefined {
  if (attribute(line.attributes, 'customFormat') === '1') return attribute(line.attributes, 's');
  const columns = [...text.matchAll(new RegExp(`<${p}col\\s([^>]*)>`, 'g'))].map((m) => m[1] ?? '');
  const own = columns.find(
    (c) => Number(attribute(c, 'min')) <= column && Number(attribute(c, 'max')) >= column,
  );
  return attribute(own ?? '', 'style');
}
export const isProtected = ({ text, prefix: p }: Pick<Scanned, 'text' | 'prefix'>): boolean =>
  new RegExp(`<${p}sheetProtection\\s[^>]*\\bsheet\\s*=\\s*["'](?:1|true)["']`).test(text);

/** What the sheet holds for this cell beside its value. It stays as it is, and whoever asked may not know of it. */
function besideCell(sheet: Scanned | undefined, { at, ref }: Target): string[] {
  if (sheet === undefined) return [];
  const { text, name, index } = sheet;
  const isIn = (ranges: string): boolean =>
    ranges
      .trim()
      .split(/\s+/)
      .some((r) => {
        const area = areaOf(index, r);
        return area !== null && holds(area, index, at.top, at.left);
      });
  const out: string[] = [];
  const rules = [
    ...[...text.matchAll(/<(?:\w+:)?dataValidation\s([^>]*)>/g)].map(
      ([, a = '']) => attribute(a, 'sqref') ?? '',
    ),
    // Newer rules stand at the end of the sheet and have their cells in an element.
    ...[
      ...text.matchAll(
        /<(?:\w+:)?dataValidation\s[^>]*>(?:(?!<\/(?:\w+:)?dataValidation>)[^])*?<(?:\w+:)?sqref>([^<]*)</g,
      ),
    ].map(([, cells = '']) => cells),
  ];
  if (rules.some(isIn))
    out.push(`${name}!${ref} has a rule for what may stand in it, and the new value was not held against it`);
  const links = [...text.matchAll(/<(?:\w+:)?hyperlink\s([^>]*)>/g)].map(
    ([, a = '']) => attribute(a, 'ref') ?? '',
  );
  if (links.some(isIn)) out.push(`${name}!${ref} is a link and still leads to where it led before`);
  return out;
}

/** Takes away the stored value and its type from the cells of these areas. The formula and the format stay. */
export function clear(sheet: Scanned, areas: readonly Area[], put: Put, derived: Patched['derived']): void {
  const { prefix: p, text, index } = sheet;
  const isOne = (a: Area): boolean => a.top === a.bottom && a.left === a.right;
  const single = new Set(areas.filter(isOne).map((a) => cellKey(a.top, a.left)));
  const wide = areas.filter((a) => !isOne(a));
  const tag = new RegExp(`<${p}(row|c)(?=[\\s/>])([^>]*)>`, 'g');
  tag.lastIndex = text.indexOf(`<${p}sheetData`);
  const value = new RegExp(`<${p}v(?:\\s[^>]*)?(?:/>|>[^<]*</${p}v>)`);
  const close = `</${p}c>`;
  let [row, column] = [0, 0];
  for (let m = tag.exec(text); m !== null; m = tag.exec(text)) {
    const attributes = m[2] ?? '';
    if (m[1] === 'row') {
      row = Number(attribute(attributes, 'r') ?? row + 1);
      column = 0;
      continue;
    }
    const given = /(?:^|\s)r\s*=\s*["']([A-Z]+)/.exec(attributes);
    column = given === null ? column + 1 : (areaOf(index, `${given[1]}1`)?.left ?? 0);
    const head = tag.lastIndex;
    if (attributes.endsWith('/')) continue;
    const to = text.indexOf(close, head) + close.length;
    tag.lastIndex = to;
    if (!single.has(cellKey(row, column)) && !wide.some((a) => holds(a, index, row, column))) continue;
    const stored = value.exec(text.slice(head, to));
    if (stored === null) continue;
    const type = /\s+t\s*=\s*(?:"[^"]*"|'[^']*')/.exec(attributes);
    if (type !== null) {
      const from = m.index + `<${p}c`.length + type.index;
      put(sheet.part, { from, to: from + type[0].length, text: '', kind: 'cached_value' });
    }
    const from = head + stored.index;
    put(sheet.part, { from, to: from + stored[0].length, text: '', kind: 'cached_value' });
    derived.push({ sheet: sheet.name, ref: `${letterOf(column)}${row}` });
  }
}

/** Asks the app to work out everything when it opens the file. */
export function flag(
  { text, prefix: p }: Main,
  calc: RegExpExecArray | null,
  put: (span: Span<SpanKind>) => void,
): void {
  const kind = 'calc_flag';
  if (calc !== null) {
    const attributes = calc[1] ?? '';
    const old = /\s+fullCalcOnLoad\s*=\s*(?:"([^"]*)"|'([^']*)')/.exec(attributes);
    if (old !== null && ['1', 'true'].includes(old[1] ?? old[2] ?? '')) return;
    const base = calc.index + `<${p}calcPr`.length;
    const from = old === null ? base + attributes.trimEnd().length : base + old.index;
    put({ from, to: old === null ? from : from + old[0].length, text: ' fullCalcOnLoad="1"', kind });
    return;
  }
  const after = ['definedNames', 'externalReferences', 'functionGroups', 'sheets']
    .map((n) => `</${p}${n}>`)
    .find((n) => text.includes(n));
  if (after === undefined) throw broken('its main part has no list of sheets');
  const from = text.indexOf(after) + after.length;
  put({ from, to: from, text: `<${p}calcPr fullCalcOnLoad="1"/>`, kind });
}
