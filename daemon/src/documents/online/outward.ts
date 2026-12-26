import { handsOn, plainNameOf, readsWhatItNames } from '../patch/functions.ts';
import { placeText } from '../refs.ts';
import type { Page, Pages } from './spots.ts';

/** Functions of Google that hand what they read to an address on the web. */
const OUTWARD = new Set(['IMPORTDATA', 'IMPORTHTML', 'IMPORTXML', 'IMPORTFEED', 'IMAGE']);
/**
 * Functions that Google has beside those of Excel and that ask nobody but Google. Any other name is one that somebody
 * has written in a script, which can send what it gets anywhere.
 */
const OWN = new Set(
  `ADD AI ARRAYFORMULA ARRAY_CONSTRAIN AVERAGE.WEIGHTED CELL CONCAT COUNTUNIQUE COUNTUNIQUEIFS DETECTLANGUAGE DIVIDE
  EPOCHTODATE EQ ERFC.PRECISE FLATTEN GEMINI GOOGLEFINANCE GOOGLETRANSLATE GT GTE IMCOTH IMLOG IMPORTRANGE IMTANH
  INDIRECT INFO ISBETWEEN ISDATE ISEMAIL ISURL JOIN LT LTE MARGINOFERROR MINUS MULTIPLY NE OFFSET PIVOT POW QUERY
  REGEXMATCH SORTN SPARKLINE SPLIT SUMSQ TO_DATE TO_DOLLARS TO_PERCENT TO_PURE_NUMBER TO_TEXT UMINUS UNARY_PERCENT
  UPLUS`.split(/\s+/),
);
const TEXTS = /"(?:[^"]|"")*"/g;
const CALLS = /([\p{L}_][\p{L}\p{N}_.]*)\s*\(/gu;
/** A sheet, a cell or a name; a number and `TRUE` are none. */
const READS = /'(?:[^']|'')*'!|\$?[A-Z]{1,3}\$?\d|[\p{L}_]{2,}/iu;

/** The functions of a formula that hand a value of the sheet to somebody outside of Google. */
export function handsOut(formula: string): string[] {
  const bare = formula.replaceAll(TEXTS, '""');
  const rest = bare.replaceAll(CALLS, '(').replaceAll(/\b(?:TRUE|FALSE)\b/gi, '');
  if (!READS.test(rest) && !/\bINDIRECT\s*\(/i.test(bare)) return [];
  const names = [...bare.matchAll(CALLS)].map(([, name = '']) => plainNameOf(name));
  return [...new Set(names)].filter(
    (n) => OUTWARD.has(n) || !(OWN.has(n) || (readsWhatItNames(n) && !handsOn(n))),
  );
}

const MOST = 20;
/** Every formula of the file that does, as nobody here follows which of them reads the cells of an edit. */
export function sendsOf(pages: Pages, waysOut: (formula: string) => string[] = handsOut): string[] {
  const out: string[] = [];
  for (const page of pages.values())
    for (const [cell, formula] of page.grid.formulas) {
      const by = waysOut(formula);
      if (by.length > 0) out.push(`${placeOf(page, cell)} (${by.join(', ')})`);
      if (out.length >= MOST) return out;
    }
  return out;
}
const placeOf = (page: Page, cell: number): string => placeText(page.name, page.grid.refOf(cell));
