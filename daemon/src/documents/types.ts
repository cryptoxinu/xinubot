import type { Separator } from './csv/read.ts';
import type { Condition } from './query/conditions.ts';

/** `n`: the decimal digits as the file holds them. Never a number of the machine. */
export type CellValue = null | string | boolean | { n: string } | { date: string } | { datetime: string };

/** What is known of a value (L45, rule 9). */
export type Status = 'ok' | 'cached' | 'differs' | 'no_value' | 'unverified' | 'error';

export interface Cell {
  ref: string;
  value: CellValue;
  shown: string;
  formula?: string;
  status: Status;
}

export type ColumnType = 'text' | 'number' | 'date' | 'datetime' | 'bool' | 'percent' | 'mixed' | 'empty';
export type ColumnNote =
  | 'ambiguous_date'
  | 'ambiguous_decimal'
  | 'leading_zeros'
  | 'long_digits'
  | 'mixed_units'
  | 'numbers_as_text';

export interface ColumnInfo {
  name: string;
  letter: string;
  /** The share of the cells with content that are of this type. */
  share: number;
  formula: boolean;
  type: ColumnType;
  unit?: string;
  note?: ColumnNote;
  /** The first and the last year of its days: `1995-2031`. */
  years?: string;
}

export interface TableInfo {
  id: string;
  sheet: string;
  range: string;
  kind: 'named' | 'found';
  headerRows: number;
  /** `marked`: they are known and are left out. `maybe`: a question has to say. */
  totals: 'none' | 'marked' | 'maybe';
  totalsRef?: string;
  /** The rows of data, without the header and the totals that are proven. */
  rows: number;
  columns: ColumnInfo[];
}

export interface SheetInfo {
  name: string;
  hidden: boolean;
  protected: boolean;
  used: string;
  tables: TableInfo[];
  merges: number;
  hiddenRows: number;
  hiddenColumns: number;
  formulas: number;
  notOk: number;
}

export type Kept =
  | 'charts'
  | 'pivot_tables'
  | 'macros'
  | 'conditional_formats'
  | 'validations'
  | 'comments'
  | 'names'
  | 'images'
  | 'external_links'
  | 'slicers'
  | 'sparklines'
  | 'other';

export interface FileFacts {
  name: string;
  kind: string;
  /** The digest of the bytes that were read. */
  tag: string;
  size: number;
}

export interface WorkbookMap {
  file: FileFacts & { dates: '1900' | '1904'; calc: 'auto' | 'manual'; signed: boolean };
  sheets: SheetInfo[];
  keeps: Kept[];
  /** True when every cell was understood. Else the warnings say what was not. */
  exact: boolean;
  warnings: string[];
  next?: string;
}

/** A table by the id from the map, or the range when code found it wrong. */
export type TableRef = string | { sheet: string; range: string; headerRows: number };

export type MeasureFn = 'count' | 'sum' | 'avg' | 'min' | 'max' | 'count_distinct';
export interface Measure {
  fn: MeasureFn;
  column?: string;
  as: string;
}
export type DateOrder = 'dmy' | 'mdy' | 'ymd';
/** How the text of a column is to be read, where its values do not settle it. */
export interface Reading {
  column: string;
  decimal?: '.' | ',';
  dates?: DateOrder;
}
export interface Lookup {
  /** Another file with the table to look in. The first one, when it is missing. */
  source?: { path?: string; account?: string; fileId?: string };
  /** The mark between the fields of the other file, for a CSV that is read wrong. */
  separator?: Separator;
  table: TableRef;
  on: [string, string];
  take: string[];
  many?: boolean;
}

export interface SheetQuery {
  table: TableRef;
  where?: Condition[];
  totals?: 'leave_out' | 'keep';
  groupBy?: string[];
  measures?: Measure[];
  lookup?: Lookup;
  columns?: string[];
  sort?: { field: string; dir: 'asc' | 'desc' }[];
  visibleOnly?: boolean;
  read?: Reading[];
  limit?: number;
  after?: string;
}

export type Why = Status | 'not_a_number' | 'ambiguous';
export interface LeftOut {
  ref: string;
  why: Why;
}
export interface QueryResult {
  columns: string[];
  rows: CellValue[][];
  total: number;
  next?: string;
  /** True only when every row and every cell that went into the answer was understood. Else the notes say what was not. */
  exact: boolean;
  units: Record<string, string>;
  hiddenRowsIncluded: number;
  totalsLeftOut: string[];
  leftOut: { count: number; first: LeftOut[]; next?: string };
  /** What else a reader of the figures has to know. */
  notes: string[];
}

export interface FindHit extends Cell {
  sheet: string;
  column?: string;
  table?: string;
}

export interface DocResult {
  kind: string;
  tag: string;
  outline?: { level: number; text: string; at: string }[];
  text?: string;
  /** True when nothing of the part was left out or not understood. Else the notes say what. */
  exact: boolean;
  /** The places that the answer holds, to name a source. */
  locators: string[];
  nextOffset?: number;
  /** Pages without text. */
  scanned?: number[];
  /** Pages, slides or paragraphs in the whole file. */
  total?: number;
  notes?: string[];
}
