import { broken } from '../limits.ts';
import type { Format } from '../formats.ts';
import { formatOf } from '../formats.ts';
import { Grid, Room, type Shared } from '../grid.ts';
import type { OnlineSheet } from '../online/google.ts';
import type { Package } from '../package.ts';
import { type Range, parseRange } from '../refs.ts';
import type { Kept } from '../types.ts';
import { Gathered } from '../xml.ts';
import { readSheet } from './sheet.ts';

/** A table that the file itself names. Its range holds the header and the totals too. */
export interface NamedTable {
  name: string;
  sheet: string;
  range: Range;
  headerRows: number;
  totalsRows: number;
}
/** One sheet by what the workbook says of it, before its cells are read. */
export interface SheetEntry {
  name: string;
  /** Keep the workbook's distinction between hidden and veryHidden until the sheet is described. */
  visibility: string;
  part: string | null;
}
/** What is on a sheet beside its cells. */
export interface SheetFacts {
  protected: boolean;
  keeps: Set<Kept>;
  /** Some of its cells are links. */
  hasLinks?: true;
}
export interface Sheet {
  grid: Grid;
  facts: SheetFacts;
}

/** Everything that a reader asks of a workbook or of a CSV. A sheet is read when it is asked for, and once. */
export interface Book {
  kind: string;
  dates: '1900' | '1904';
  calc: 'auto' | 'manual';
  signed: boolean;
  /** The day on which the file is read, by which a year of two digits lies ahead or not. */
  today: string;
  entries: readonly SheetEntry[];
  tables: readonly NamedTable[];
  keeps: ReadonlySet<Kept>;
  /** Of a text file: the mark between its fields, and the bytes of a first line that only names it. */
  fields?: { mark: string; skip: number };
  /** Of a sheet online: what its service says of each of its sheets, by name. */
  online?: ReadonlyMap<string, OnlineSheet>;
  /** Of a sheet online: the ranges that have a name. */
  ranges?: readonly { name: string; sheetId: number; at: Range }[];
  /** Of a workbook that is changed at its service: how a formula hands on what it reads, also by a name or a link. */
  waysOut?: (formula: string) => string[];
  /** What was guessed about the file itself, and what is known of it. */
  doubts: readonly string[];
  notes: readonly string[];
  /** Null when there is no sheet of this name. */
  sheet(name: string): Promise<Sheet | null>;
}

const KEEPS: [RegExp, Kept][] = [
  [/^xl\/charts\//, 'charts'],
  [/^xl\/pivottables\//, 'pivot_tables'],
  [/\/vbaproject\.bin$|^xl\/macrosheets\//, 'macros'],
  [/^xl\/(?:threadedcomments\/|comments)/, 'comments'],
  [/^xl\/media\//, 'images'],
  [/^xl\/externallinks\//, 'external_links'],
  [/^xl\/slicers\//, 'slicers'],
  [
    /^xl\/(?:embeddings|activex|ctrlprops|querytables|model|timelines)\/|^xl\/connections\.xml$|^customxml\//,
    'other',
  ],
];

export async function readStrings(p: Package, part: string | null): Promise<string[]> {
  const strings: string[] = [];
  if (part === null || !p.has(part)) return strings;
  const text = new Gathered();
  let [inText, phonetic] = [false, false];
  await p.xml(part, {
    open: (tag) => {
      if (tag === 't') inText = true;
      else if (tag === 'rPh') phonetic = true;
    },
    text: (t) => {
      if (inText && !phonetic) text.add(t);
    },
    close: (tag) => {
      if (tag === 't') inText = false;
      else if (tag === 'rPh') phonetic = false;
      else if (tag === 'si') strings.push(own(unescaped(text.take())));
    },
  });
  return strings;
}

/** A piece of a long text keeps all of it in memory; this one stands alone. */
export const own = (text: string): string => (text.length < 13 ? text : Buffer.from(text).toString());
/** `_x000D_` stands for a sign that XML cannot hold. */
export const unescaped = (text: string): string =>
  text.includes('_x')
    ? text.replaceAll(/_x([0-9A-Fa-f]{4})_/g, (_, code: string) => String.fromCharCode(parseInt(code, 16)))
    : text;

async function readFormats(p: Package, part: string | null): Promise<Format[]> {
  const own = new Map<number, string>();
  const ids: number[] = [];
  if (part === null || !p.has(part)) return [];
  let inCells = false;
  await p.xml(part, {
    open: (tag, a) => {
      if (tag === 'numFmt') own.set(Number(a['numFmtId']), a['formatCode'] ?? 'General');
      else if (tag === 'cellXfs') inCells = true;
      else if (tag === 'xf' && inCells) ids.push(Number(a['numFmtId'] ?? 0));
    },
    close: (tag) => {
      if (tag === 'cellXfs') inCells = false;
    },
  });
  const known = new Map<number, Format>();
  return ids.map((id) => {
    const format = known.get(id) ?? formatOf(id, own);
    known.set(id, format);
    return format;
  });
}

const isTrue = (v: string | undefined): boolean => v === '1' || v === 'true';

interface Main {
  sheets: { name: string; state: string; rel: string }[];
  from1904: boolean;
  manual: boolean;
  /** It asks for a full calculation when it is opened. */
  onLoad: boolean;
  recalculate: boolean;
  names: number;
}
async function readMain(p: Package, part: string): Promise<Main> {
  const main: Main = {
    sheets: [],
    from1904: false,
    manual: false,
    onLoad: false,
    recalculate: false,
    names: 0,
  };
  let first = true;
  await p.xml(part, {
    open: (tag, a) => {
      if (first && tag !== 'workbook') throw broken('its main part is no workbook');
      first = false;
      if (tag === 'workbookPr') main.from1904 = isTrue(a['date1904']);
      else if (tag === 'sheet')
        main.sheets.push({ name: a['name'] ?? '', state: a['state'] ?? 'visible', rel: a['id'] ?? '' });
      else if (tag === 'calcPr') {
        main.manual = a['calcMode'] === 'manual';
        const isDone = a['calcCompleted'] === undefined || isTrue(a['calcCompleted']);
        main.onLoad = isTrue(a['fullCalcOnLoad']);
        main.recalculate = isTrue(a['forceFullCalc']) || !isDone;
      } else if (tag === 'definedName' && !(a['name'] ?? '').startsWith('_xlnm.')) main.names++;
    },
  });
  return main;
}

async function readTable(p: Package, part: string, sheet: string): Promise<NamedTable | null> {
  let made: NamedTable | null = null;
  await p.xml(part, {
    open: (tag, a) => {
      const range = tag === 'table' && made === null ? parseRange(a['ref'] ?? '') : null;
      if (range === null) return;
      made = {
        ...{ name: a['displayName'] ?? a['name'] ?? '', sheet, range },
        headerRows: Number(a['headerRowCount'] ?? 1),
        totalsRows: Number(a['totalsRowCount'] ?? 0),
      };
    },
  });
  return made;
}

/** `hasOwnFlag`: an edit of ours asked for the full calculation, so what the app stored before it holds still, unless the file gives another reason to doubt it (rule 9). */
export async function openWorkbook(
  p: Package,
  main: string,
  { today, hasOwnFlag }: { today: string; hasOwnFlag: boolean },
): Promise<Book> {
  const said = await readMain(p, main);
  const facts = { ...said, recalculate: said.recalculate || (said.onLoad && !hasOwnFlag) };
  if (facts.sheets.length === 0) throw broken('it has no sheet');
  const parts = new Map(p.relations(main).map((r) => [r.id, r]));
  const entries = facts.sheets.map(({ name, state, rel }): SheetEntry => {
    const to = parts.get(rel);
    // A sheet that holds only a chart, or an old macro sheet, has no cells to read.
    return { name, visibility: state, part: to?.type === 'worksheet' ? to.part : null };
  });
  if (new Set(entries.map((e) => e.name.toLowerCase())).size !== entries.length)
    throw broken('two sheets have one name');
  const tables: NamedTable[] = [];
  for (const e of entries)
    for (const r of e.part === null ? [] : p.relations(e.part)) {
      const table = r.type === 'table' && r.part !== null ? await readTable(p, r.part, e.name) : null;
      if (table !== null) tables.push(table);
    }
  const names = p.names.map((n) => n.toLowerCase());
  const keeps = new Set(KEEPS.filter(([at]) => names.some((n) => at.test(n))).map(([, kept]) => kept));
  if (facts.names > 0) keeps.add('names');
  const [strings, formats] = [
    await readStrings(p, p.related(main, 'sharedStrings')),
    await readFormats(p, p.related(main, 'styles')),
  ];
  const unverified = facts.manual || facts.recalculate;
  const shared: Shared = { strings, formats, from1904: facts.from1904, unverified };
  const room = new Room();
  const read = new Map<string, Promise<Sheet>>();
  return {
    kind: keeps.has('macros') ? 'xlsm' : 'xlsx',
    today,
    dates: facts.from1904 ? '1904' : '1900',
    calc: facts.manual ? 'manual' : 'auto',
    signed: names.some((n) => n.startsWith('_xmlsignatures/')),
    ...{ entries, tables, keeps },
    doubts: [],
    notes: [
      ...(facts.manual ? ['The workbook calculates by hand, so a stored result can be old.'] : []),
      ...(facts.recalculate
        ? ['The workbook was not calculated to its end or asks for it anew, so a stored result can be old.']
        : []),
    ],
    sheet(name) {
      const entry = entries.find((e) => e.name.toLowerCase() === name.toLowerCase());
      if (entry === undefined) return Promise.resolve(null);
      let sheet = read.get(entry.name);
      if (sheet === undefined) {
        const grid = new Grid(entry.name, shared, room);
        sheet =
          entry.part === null
            ? Promise.resolve({ grid, facts: { protected: false, keeps: new Set<Kept>() } })
            : readSheet(p, entry.part, grid).then((f) => ({ grid, facts: f }));
        read.set(entry.name, sheet);
      }
      return sheet;
    },
  };
}
