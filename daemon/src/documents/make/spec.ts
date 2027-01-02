import type { CellValue } from '../types.ts';

export type NewType = 'text' | 'number' | 'percent' | 'date' | 'datetime' | 'bool';
export type TotalFn = 'sum' | 'average' | 'count' | 'min' | 'max';
export interface NewColumn {
  name: string;
  /** Read from the values where it is missing. */
  type?: NewType;
  /** Of a number: a currency or another word that stands behind each one. */
  unit?: string;
  decimals?: number;
  /** A row at the foot of the table, which the app keeps up to date. */
  total?: TotalFn;
}
export type NewCell = CellValue | { formula: string };
export interface NewSheet {
  name: string;
  columns: NewColumn[];
  rows: NewCell[][];
}
export interface NewSlide {
  title: string;
  /** Under the title of a slide that opens the deck or a part of it. */
  subtitle?: string;
  /** Two blanks at the front of a line for each level under the first. */
  bullets?: string[];
  /** The first row is the header. */
  table?: string[][];
  notes?: string;
}

/** What a new file is made of (L45, rule 24). */
export type NewFile =
  | { kind: 'xlsx' | 'csv'; sheets: NewSheet[] }
  /** `pictures`: so many come with the text of a PDF, which names each by its number. */
  | { kind: 'docx' | 'pdf'; markdown: string; pictures?: number }
  | { kind: 'pptx'; slides: NewSlide[] };

export const MOST_NEW_CELLS = 200_000;
export const MOST_SLIDES = 100;
