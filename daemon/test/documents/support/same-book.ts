import { Package } from '../../../src/documents/package.ts';
import { placeText, refOf } from '../../../src/documents/refs.ts';
import type { Attributes } from '../../../src/documents/xml.ts';
import { openBook } from './books.ts';

/** What a workbook says, each thing under its own name: `Data!B3 value`, `table Sales`. */
export type Said = Map<string, string>;
const ALL = { top: 1, left: 1, bottom: 1_048_576, right: 16_384 };
const NOT_WORKED_OUT = 'not worked out';
const isOn = (value: string | undefined): boolean => !['0', 'false'].includes(value ?? '1');

/** Programs write names in capitals or not, and a simple name of a sheet with quotes or without. */
const formulaText = (formula: string): string =>
  formula.replaceAll(/"(?:[^"]|"")*"|[^"]+/g, (piece) =>
    piece.startsWith('"') ? piece : piece.replaceAll(/'(\w+)'!/g, '$1!').toUpperCase(),
  );
const formatText = (code: string): string => code.replaceAll(/[\\"]/g, '').replace(/^General$/i, '');

/** Of each look of the file: whether it is bold, and the colour behind the cell. */
async function looksOf(p: Package): Promise<string[]> {
  const fonts: string[] = [];
  const fills: string[] = [];
  const looks: string[] = [];
  const path: string[] = [];
  let isSolid = false;
  await p.xml('xl/styles.xml', {
    open: (name, a) => {
      path.push(name);
      const list = path[1];
      if (list === 'fonts' && path.length === 3) fonts.push('');
      if (list === 'fonts' && name === 'b' && isOn(a['val'])) fonts[fonts.length - 1] = 'bold';
      if (list === 'fills' && path.length === 3) fills.push('');
      if (name === 'patternFill') isSolid = a['patternType'] === 'solid';
      if (list === 'fills' && name === 'fgColor' && isSolid) fills[fills.length - 1] = a['rgb'] ?? 'a colour';
      if (list === 'cellXfs' && name === 'xf')
        looks.push(`${fonts[Number(a['fontId'])] ?? ''} ${fills[Number(a['fillId'])] ?? ''}`.trim());
    },
    close: () => path.pop(),
  });
  return looks;
}

/** The rules of a sheet for formats and for what may be typed. What is left at its default is not said. */
function ruleText(name: string, sqref: string, a: Attributes, formulas: readonly string[]): string {
  const operator = ['cellIs', 'decimal', 'whole', 'date', 'textLength'].includes(a['type'] ?? '')
    ? (a['operator'] ?? 'between')
    : '';
  // LibreOffice writes a second bound of 0 where there is none.
  const said = formulas.filter((f, i) => i === 0 || f !== '0').map(formulaText);
  return `${name} ${sqref} ${a['type'] ?? ''} ${operator} ${said.join(' ; ')}`;
}

/** Reads the values, formulas, formats, tables, names, merged cells, rules and charts of a workbook. */
export async function saidIn(bytes: Buffer): Promise<Said> {
  const said: Said = new Map();
  const [book, p] = [await openBook(bytes), await Package.open(bytes)];
  const looks = await looksOf(p);
  for (const { name: sheet, part } of book.entries) {
    const grid = (await book.sheet(sheet))?.grid;
    if (grid === undefined || part === null) continue;
    const styles = new Map<string, string>();
    const formulas: string[] = [];
    let rule: { sqref: string; a: Attributes } = { sqref: '', a: {} };
    let text = '';
    await p.xml(part, {
      open: (name, a) => {
        text = '';
        if (name === 'c') styles.set(a['r'] ?? '', looks[Number(a['s'] ?? 0)] ?? '');
        if (name === 'mergeCell') said.set(`merged ${placeText(sheet, a['ref'] ?? '')}`, 'yes');
        if (name === 'conditionalFormatting') rule = { sqref: a['sqref'] ?? '', a: {} };
        if (name === 'cfRule') rule = { ...rule, a };
        if (name === 'dataValidation') rule = { sqref: a['sqref'] ?? '', a };
      },
      text: (t) => (text += t),
      close: (name) => {
        if (/^formula\d?$/.test(name)) formulas.push(text);
        if (name === 'cfRule' || name === 'dataValidation')
          said.set(`${sheet}: ${ruleText(name, rule.sqref, rule.a, formulas.splice(0))}`, 'yes');
      },
    });
    grid.each(ALL, (cell, row, column) => {
      const ref = refOf(row, column);
      const [at, { kind, text: value }] = [`${sheet}!${ref}`, grid.value(cell)];
      const formula = formulaText(grid.formulas.get(cell) ?? '');
      if (formula === '' && kind === 'empty') return;
      const digits = grid.digits(cell);
      const isMissing = grid.status(cell) === 'no_value';
      said.set(
        `${at} value`,
        isMissing ? NOT_WORKED_OUT : digits !== null ? `number ${digits}` : `${kind} ${value}`,
      );
      // LibreOffice writes a plain truth value as a formula.
      if (formula !== '' && !/^(?:TRUE|FALSE)\(\)$/.test(formula)) said.set(`${at} formula`, formula);
      said.set(`${at} format`, formatText(grid.format(cell).code));
      said.set(`${at} look`, styles.get(ref) ?? '');
    });
  }
  for (const t of book.tables) {
    const { top, left, bottom, right } = t.range;
    const range = `${refOf(top, left)}:${refOf(bottom, right)}`;
    said.set(`table ${t.name}`, `${placeText(t.sheet, range)}, ${t.headerRows} above, ${t.totalsRows} below`);
  }
  let [name, text] = ['', ''];
  await p.xml('xl/workbook.xml', {
    open: (tag, a) => {
      text = '';
      if (tag === 'definedName') name = `name ${a['name'] ?? ''} ${a['localSheetId'] ?? ''}`.trim();
    },
    text: (t) => (text += t),
    // The one that each program makes for itself where a table has a filter.
    close: (tag) => {
      if (tag === 'definedName' && !name.includes('_FilterDatabase')) said.set(name, formulaText(text));
    },
  });
  for (const chart of p.names.filter((n) => /^xl\/charts\/chart\d+\.xml$/.test(n))) {
    const read: string[] = [];
    await p.xml(chart, {
      open: () => (text = ''),
      text: (t) => (text += t),
      close: (tag) => {
        if (tag === 'f') read.push(formulaText(text));
      },
    });
    said.set(`chart ${chart}`, read.join(' ; '));
  }
  const cache = 'xl/pivotCache/pivotCacheDefinition1.xml';
  if (p.names.includes(cache))
    await p.xml(cache, {
      open: (name, a) => {
        if (name === 'worksheetSource') said.set('source of the pivot table', `${a['sheet']}!${a['ref']}`);
      },
    });
  return said;
}

/** Two programs keep a number to about 15 digits, and not to the same last one. */
function isSame(a: string | undefined, b: string | undefined): boolean {
  const [x, y] = [a, b].map((v) => (v?.startsWith('number ') === true ? Number(v.slice(7)) : NaN)) as [
    number,
    number,
  ];
  return a === b || Math.abs(x - y) <= 1e-13 * Math.max(Math.abs(x), Math.abs(y));
}
export type Worked = Record<string, number | string | boolean>;
const valueText = (v: number | string | boolean): string =>
  typeof v === 'number'
    ? `number ${v}`
    : typeof v === 'boolean'
      ? `bool ${v}`
      : `${v.startsWith('#') ? 'bad' : 'text'} ${v}`;

/**
 * What a workbook says otherwise once the second program has worked it out and saved it. `worked` holds the value of each
 * formula that hangs on the edit, worked out by hand; a formula that we left without a value and that is not among them is
 * told as well. `without`: names of things that no two programs can agree on.
 */
export function differences(
  ours: Said,
  theirs: Said,
  o: { worked?: Worked; without?: RegExp } = {},
): string[] {
  const wanted = new Map(ours);
  for (const [at, value] of Object.entries(o.worked ?? {})) {
    const left = ours.get(`${at} value`);
    if (left === NOT_WORKED_OUT || left === undefined) wanted.set(`${at} value`, valueText(value));
    else if (!isSame(left, valueText(value))) return [`${at}: we left ${left}, and it is ${value}`];
  }
  return (
    [...new Set([...wanted.keys(), ...theirs.keys()])]
      .filter((key) => o.without?.test(key) !== true && !isSame(wanted.get(key), theirs.get(key)))
      // A cell that an array formula fills is not in our file until its value is worked out.
      .filter((key) => ours.has(key) || theirs.get(key) !== '' || !/ (?:format|look)$/.test(key))
      .map((key) => `${key}: ${wanted.get(key) ?? 'nothing'} > ${theirs.get(key) ?? 'nothing'}`)
  );
}
