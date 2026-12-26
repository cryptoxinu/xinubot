import type { PDFDict, PDFDocument, PDFField, PDFObject, PDFTextField } from '@cantoo/pdf-lib';
import type { Library } from './library.ts';

/** What the scripts of a form say (rule 26). They are read here, and never run. */
export type Way = 'SUM' | 'PRD' | 'AVG' | 'MIN' | 'MAX';

const TEXT = String.raw`"(?:[^"\\\n]|\\(?:["'\\]|u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}))*"|'(?:[^'\\\n]|\\(?:["'\\]|u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}))*'`;
const TEXTS = String.raw`\s*(?:${TEXT})\s*(?:,\s*(?:${TEXT})\s*)*`;
/** The one kind of calculation that the menus of a program for forms write. */
const SIMPLE = new RegExp(
  String.raw`^\s*AFSimple_Calculate\s*\(\s*["'](SUM|PRD|AVG|MIN|MAX)["']\s*,\s*(?:new\s+Array\s*\((${TEXTS})\)|\[(${TEXTS})\]|(${TEXT}))\s*\)\s*;?\s*$`,
);
const NUMBER = new RegExp(
  String.raw`^\s*AFNumber_Format\s*\(\s*(\d{1,2})\s*,\s*([0-4])\s*,\s*([0-3])\s*,\s*\d\s*,\s*(${TEXT})\s*,\s*(true|false)\s*\)\s*;?\s*$`,
);
const PERCENT = /^\s*AFPercent_Format\s*\(\s*(\d{1,2})\s*,\s*([0-4])\s*(?:,[^()]*)?\)\s*;?\s*$/;
/** They look at one field alone: how it is shown, what may be typed into it, and between which numbers it lies. */
const OF_ONE_FIELD = new RegExp(
  String.raw`^\s*(?:AF[A-Z][a-z]+_(?:Format|Keystroke)(?:Ex)?|AFRange_Validate)\s*\((?:${TEXT}|true|false|[-\d.,\s])*\)\s*;?\s*$`,
);
const bare = (literal: string): string =>
  literal
    .slice(1, -1)
    .replaceAll(/\\(?:u([0-9a-fA-F]{4})|x([0-9a-fA-F]{2})|(.))/g, (_, u?: string, x?: string, sign = '') =>
      u === undefined && x === undefined ? String(sign) : String.fromCharCode(parseInt(u ?? x ?? '', 16)),
    );

export function simple(script: string): { way: Way; names: string[] } | null {
  const m = SIMPLE.exec(script);
  if (m === null) return null;
  const [, way, made, list, one] = m;
  const names =
    one === undefined
      ? ((made ?? list ?? '').match(new RegExp(TEXT, 'g')) ?? []).map(bare)
      : bare(one)
          .split(',')
          .map((n) => n.trim());
  return { way: way as Way, names };
}

/** The text of one script. Null: something else than one script. */
function textOf(l: Library, action: PDFObject | undefined): string | null {
  const at = (name: string): PDFObject | undefined =>
    action instanceof l.PDFDict ? action.lookup(l.PDFName.of(name)) : undefined;
  if (at('Next') !== undefined || String(at('S')) !== '/JavaScript') return null;
  return scriptIn(l, at('JS'));
}
/** The words of a script, which stand in a text or in a stream. */
export function scriptIn(l: Library, js: PDFObject | undefined): string | null {
  if (js instanceof l.PDFString || js instanceof l.PDFHexString) return js.decodeText();
  if (js instanceof l.PDFRawStream) return Buffer.from(l.decodePDFRawStream(js).decode()).toString('latin1');
  return null;
}
/** One that surely does nothing but work out, show or check its own field. */
export const isPlainScript = (script: string): boolean =>
  OF_ONE_FIELD.test(script) || simple(script) !== null || readsOf(script) !== null;
/** The field, its places on the pages, and what it stands under, from which programs take scripts as well. */
const partsOf = (field: PDFField): PDFDict[] => {
  const over: PDFDict[] = [];
  for (let up = field.acroField.getParent(); up !== undefined && over.length < DEEPEST; up = up.getParent())
    over.push(up.dict);
  return [field.acroField.dict, ...field.acroField.getWidgets().map((w) => w.dict), ...over];
};
const DEEPEST = 32;
/** What stands in a text field. Null: something that is no text, or that it takes from a field over it. */
export function textIn(l: Library, field: PDFTextField): string | null {
  const V = l.PDFName.of('V');
  const own = field.acroField.dict.lookup(V);
  if (own instanceof l.PDFString || own instanceof l.PDFHexString) return own.decodeText();
  if (own !== undefined && own !== l.PDFNull) return null;
  return partsOf(field).some((d) => (d.lookup(V) ?? l.PDFNull) !== l.PDFNull) ? null : '';
}
const inside = (l: Library, d: PDFDict, key: string): PDFDict | undefined => {
  const found = d.lookup(l.PDFName.of(key));
  return found instanceof l.PDFDict ? found : undefined;
};
/** The script of a field for one occasion: `C` to work it out, `F` to show it. Null: something else than one script. */
export function scriptOf(l: Library, field: PDFField, key: 'C' | 'F'): string | null | undefined {
  for (const dict of partsOf(field)) {
    const action = inside(l, dict, 'AA')?.lookup(l.PDFName.of(key));
    if (action !== undefined) return textOf(l, action);
  }
  return undefined;
}

export interface Look {
  places: number;
  /** The sign between thousands and the one before the fraction. */
  signs: readonly [string, '.' | ','];
  isPercent: boolean;
  brackets: boolean;
  /** Less than nothing may be shown in red alone, without any sign. */
  isRed: boolean;
  before: string;
  after: string;
}
const SIGNS = [
  [',', '.'],
  ['', '.'],
  ['.', ','],
  ['', ','],
  ["'", '.'],
] as const;
/** How a field shows its number. Null: a script does that which is not read here. Undefined: it shows what it holds. */
export function lookOf(script: string | null | undefined): Look | null | undefined {
  if (script === undefined) return undefined;
  const number = NUMBER.exec(script ?? '');
  const m = number ?? PERCENT.exec(script ?? '');
  if (m === null) return null;
  const currency = number === null ? '' : bare(number[4] ?? '""');
  const isBefore = number?.[5] === 'true';
  return {
    places: Number(m[1]),
    signs: SIGNS[Number(m[2])] ?? SIGNS[1],
    isPercent: number === null,
    brackets: number !== null && Number(number[3]) >= 2,
    isRed: number?.[3] === '1',
    ...{ before: isBefore ? currency : '', after: isBefore ? '' : currency },
  };
}

const TOKEN = new RegExp(
  String.raw`(\s+|//[^\r\n]*|/\*[\s\S]*?\*/)|(${TEXT})|([\p{L}_$][\p{L}\p{N}_$]*)|\d[\d.]*|>>>=|<<=|>>=|===|!==|[-+*/=!<>]=|&&|\|\||\+\+|--|[-+*/%=!<>?:;,.(){}]`,
  'uy',
);
const DECLARES = new Set(['var', 'let', 'const']);
const PLAIN = new Set(
  'event if else return true false null NaN Number String Math parseFloat parseInt isNaN AFMakeNumber'.split(
    ' ',
  ),
);
const PARTS = new Set('value valueAsString toFixed abs ceil floor round max min length'.split(' '));
const SETS = new Set(['=', '+=', '-=', '*=', '/=', '<<=', '>>=', '>>>=', '++', '--']);
/** Other ends of a line than those that are seen here, and the end of a remark in a page of the web. */
const HIDES = /[\u2028\u2029]|-->/;
/**
 * The fields that a script of another kind reads, where that can be told for sure: it knows no other words than those
 * above and its own, names each field by its whole name, and gives a value to nothing but its own field. Else null.
 */
export function readsOf(script: string): string[] | null {
  if (HIDES.test(script)) return null;
  const tokens: string[] = [];
  TOKEN.lastIndex = 0;
  while (TOKEN.lastIndex < script.length) {
    const m = TOKEN.exec(script);
    if (m === null) return null;
    if (m[1] === undefined) tokens.push(m[0]);
  }
  const names: string[] = [];
  const own = new Set<string>();
  const isWord = (t = ''): boolean => /^[\p{L}_$]/u.test(t);
  for (const [i, t] of tokens.entries()) {
    const [before = '', next = ''] = [tokens[i - 1], tokens[i + 1]];
    if (SETS.has(t)) {
      const isOwnField = before === 'value' && tokens[i - 2] === '.' && tokens[i - 3] === 'event';
      const isOwnWord = own.has(before) && tokens[i - 2] !== '.';
      if (!isOwnField && !isOwnWord) return null;
      // On a line of its own it belongs to what follows.
      if ((t === '++' || t === '--') && (isWord(next) || next === '(')) return null;
    }
    // A pattern may hold signs that begin a text. Behind a number or a name of its own it can only divide.
    if (t === '/' && !/^\d/.test(before) && !own.has(before) && !(PARTS.has(before) && tokens[i - 2] === '.'))
      return null;
    if (!isWord(t)) continue;
    if (t === 'getField') {
      const [, open, name = '', close] = tokens.slice(i);
      if (open !== '(' || close !== ')' || !/^["']/.test(name)) return null;
      names.push(bare(name));
    } else if (t === 'this') {
      if (next !== '.' || tokens[i + 2] !== 'getField') return null;
    } else if (before === '.') {
      if (!PARTS.has(t)) return null;
    } else if (DECLARES.has(before)) {
      if (PLAIN.has(t) || PARTS.has(t)) return null;
      own.add(t);
    } else if (!DECLARES.has(t) && !PLAIN.has(t) && !own.has(t)) return null;
  }
  return names;
}

/** Scripts that Adobe's designer adds to a form. They speak of the older form alone. */
const OF_ADOBE = '!ADBE::';
/** What a script needs to give a value to a field. The name alone says nothing, as anybody can write it. */
const MAY_SET = /\bvalue\b|getField|resetForm|\beval\b|\bFunction\b|\[\s*["'`]|\\[ux]/;
/**
 * Whether the document, or one of these fields, runs a script that may give a value to another one. `touched`: those that
 * are changed, and those that a program would work out again after it, which runs their scripts also where the value stays.
 */
export function mayReach(l: Library, pdf: PDFDocument, touched: readonly PDFField[]): boolean {
  const N = (name: string) => l.PDFName.of(name);
  const isScript = (action: PDFObject | undefined): boolean =>
    action instanceof l.PDFDict && (action.has(N('Next')) || action.has(N('JS')));
  const anyIn = (d: PDFDict | undefined): boolean => d?.keys().some((k) => isScript(d.lookup(k))) ?? false;
  if (isScript(pdf.catalog.lookup(N('OpenAction'))) || anyIn(inside(l, pdf.catalog, 'AA'))) return true;
  if (pdf.getPages().some((p) => anyIn(inside(l, p.node, 'AA')))) return true;
  const names = inside(l, pdf.catalog, 'Names');
  const open = [names === undefined ? undefined : inside(l, names, 'JavaScript')];
  const seen = new Set<PDFDict>();
  for (let node = open.pop(); node !== undefined; node = open.pop()) {
    if (seen.has(node)) continue;
    seen.add(node);
    const [all, kids] = [node.lookup(N('Names')), node.lookup(N('Kids'))];
    if (all instanceof l.PDFArray)
      for (let i = 0; i < all.size(); i += 2) {
        const name = all.lookup(i);
        const isText = name instanceof l.PDFString || name instanceof l.PDFHexString;
        const isAdobes = isText && name.decodeText().startsWith(OF_ADOBE);
        const script = isAdobes ? textOf(l, all.lookup(i + 1)) : null;
        if (script === null || MAY_SET.test(script)) return true;
      }
    if (kids instanceof l.PDFArray)
      for (let i = 0; i < kids.size(); i++) {
        const kid = kids.lookup(i);
        if (kid instanceof l.PDFDict) open.push(kid);
      }
  }
  return touched.some((field) =>
    partsOf(field).some((d) => {
      const all = inside(l, d, 'AA');
      const others = all?.keys().filter((k) => String(k) !== '/C') ?? [];
      return (
        isScript(d.lookup(N('A'))) ||
        others.some((k) => isScript(all?.lookup(k)) && !OF_ONE_FIELD.test(textOf(l, all?.lookup(k)) ?? ''))
      );
    }),
  );
}

/** Occasions on which the older description runs a script after a value was given. What runs on opening is in most forms. */
const OCCASIONS =
  /<(?:[\w.-]+:)?event\b[^>]*\bactivity\s*=\s*["'](?:calculate|exit|change|validate)["'][^>]*>/g;
const CHECKS = /<(?:[\w.-]+:)?validate\b[^>]*>/g;
/** A script with something in it. */
const SCRIPT = /<(?:[\w.-]+:)?script\b(?:[^>]*[^>/])?>\s*(?!\s|<\/)/;
/** Whether the older description of the form (XFA) sets fields by scripts, of which this one says nothing. */
export function setsInXfa(l: Library, pdf: PDFDocument): boolean {
  const xfa = pdf.catalog.getAcroForm()?.dict.lookup(l.PDFName.of('XFA'));
  const parts = xfa instanceof l.PDFArray ? xfa.asArray().map((_, i) => xfa.lookup(i)) : [xfa];
  const text = parts
    .map((x) =>
      x instanceof l.PDFRawStream ? Buffer.from(l.decodePDFRawStream(x).decode()).toString('latin1') : '',
    )
    .join('')
    // In two bytes for each letter it is the same text.
    .replaceAll('\0', '');
  if (/<(?:[\w.-]+:)?calculate[\s>]/.test(text)) return true;
  return [...text.matchAll(OCCASIONS), ...text.matchAll(CHECKS)].some((m) => {
    if (m[0].endsWith('/>')) return false;
    const within = text.slice(m.index + m[0].length);
    const end = within.search(/<\/(?:[\w.-]+:)?(?:event|validate)\s*>/);
    return SCRIPT.test(end < 0 ? within : within.slice(0, end));
  });
}
