import { isRun } from '../../tools/files/formulas.ts';
import { type Decimal, ZERO, add, average, compare, format, parse, scaled } from '../decimal.ts';
import { isMoment } from '../dates.ts';
import { wrong } from '../limits.ts';
import { digitsOf } from '../digits.ts';
import { checkText, serialOf } from '../patch/workbook.ts';
import { escaped, writeZip } from '../patch/zip.ts';
import { letterOf, refOf } from '../refs.ts';
import type { CellValue } from '../types.ts';
import { checkFormula } from './formula.ts';
import { MOST_NEW_CELLS, type NewCell, type NewColumn, type NewSheet, type NewType } from './spec.ts';

const MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const RELS = 'http://schemas.openxmlformats.org/package/2006/relationships';
const DOC = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
export const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
/** One relation of a part to another one of the same package. */
export const relsOf = (list: readonly (readonly [id: string, type: string, target: string])[]): string =>
  `${XML}<Relationships xmlns="${RELS}">${list
    .map(([id, type, target]) => `<Relationship Id="${id}" Type="${DOC}/${type}" Target="${target}"/>`)
    .join('')}</Relationships>`;
export const typesOf = (list: readonly (readonly [part: string, type: string])[]): string =>
  `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${list
    .map(
      ([part, type]) =>
        `<Override PartName="/${part}" ContentType="application/vnd.openxmlformats-officedocument.${type}+xml"/>`,
    )
    .join('')}</Types>`;
export const inTag = (text: string): string => escaped(text).replaceAll('"', '&quot;');

/** The number for `SUBTOTAL` that leaves out what a filter hides, by the name that the table keeps. */
const TOTALS = {
  sum: [109, 'sum'],
  average: [101, 'average'],
  count: [103, 'count'],
  min: [105, 'min'],
  max: [104, 'max'],
} as const;

const isFormula = (v: NewCell): v is { formula: string } =>
  typeof v === 'object' && v !== null && 'formula' in v;
const kindOf = (v: CellValue): NewType | null =>
  v === null
    ? null
    : typeof v === 'string'
      ? 'text'
      : typeof v === 'boolean'
        ? 'bool'
        : 'n' in v
          ? 'number'
          : 'date' in v
            ? 'date'
            : 'datetime';

/** A column with all that is known of it, once every value has been looked at. */
interface Made extends NewColumn {
  type: NewType;
  decimals: number;
  code: string;
  width: number;
}

/** Numbers that name something and count nothing: no mark stands between their thousands. */
const NAMES = /\b(?:year|jahr|id|nr|no|number|nummer|code|zip|plz|postcode|phone|tel|sku|isbn|iban)\b/i;
const digitsAfter = (n: string): number => /\.(\d+)$/.exec(n)?.[1]?.length ?? 0;

function columnOf(c: NewColumn, cells: readonly NewCell[], at: string): Made {
  const plain = cells.filter((v): v is CellValue => v !== null && !isFormula(v) && v !== '');
  const kinds = new Set(plain.map(kindOf));
  const read = kinds.size === 1 ? [...kinds][0] : kinds.size === 0 ? undefined : 'text';
  const type =
    c.type ??
    (cells.some(isFormula) && kinds.size === 0
      ? 'number'
      : kinds.has('datetime') && !kinds.has('text')
        ? 'datetime'
        : (read ?? 'text'));
  const isNumber = type === 'number' || type === 'percent';
  for (const v of plain) {
    const kind = kindOf(v);
    if (typeof v === 'object' && v !== null && !('n' in v) && !isMoment(v))
      throw wrong(
        `${at}: the column "${c.name}" has a day or a time that there is not (${JSON.stringify(v)})`,
      );
    const fits = isNumber
      ? kind === 'number'
      : type === 'datetime'
        ? kind === 'date' || kind === 'datetime'
        : kind === type;
    // A word in a column of numbers would be left out of its sum without a sound.
    if (!fits)
      throw wrong(
        `${at}: the column "${c.name}" holds ${type === 'text' ? 'texts' : `${type}s`}, and one of its values is another kind (${JSON.stringify(v).slice(0, 60)}). Give all of them alike, or type: "text"`,
      );
  }
  if (!isNumber && (c.unit !== undefined || c.decimals !== undefined))
    throw wrong(`${at}: unit and decimals belong to a column of numbers, and "${c.name}" is none`);
  if (c.total !== undefined && c.total !== 'count' && !isNumber)
    throw wrong(`${at}: there is no ${c.total} of "${c.name}", which is no column of numbers`);
  const numbers = plain.flatMap((v) => (typeof v === 'object' && v !== null && 'n' in v ? [v.n] : []));
  const shift = type === 'percent' ? 2 : 0;
  const most = Math.max(0, ...numbers.map((n) => digitsAfter(format(parse(n) ?? ZERO)) - shift));
  const decimals = c.decimals ?? (c.unit === undefined ? Math.min(most, 6) : Math.min(Math.max(most, 2), 6));
  const isName =
    NAMES.test(c.name) || (numbers.length > 0 && numbers.every((n) => /^(?:19|20)\d\d$/.test(n)));
  const made = { ...c, type, decimals };
  const code = codeOf(made, isName && c.unit === undefined);
  const longest = Math.max(
    headerWidth(c.name),
    ...plain.slice(0, 2_000).map((v) => lengthOf(v, made)),
    // A sum is longer than what it adds up.
    c.total === 'sum' ? Math.max(0, ...numbers.map((n) => lengthOf({ n }, made))) + 2 : 0,
  );
  return { ...made, code, width: Math.min(60, Math.max(8, longest + 2)) };
}
/** Room for the button of the filter beside the name. */
const headerWidth = (name: string): number => Math.min(name.length, 30) + 2;
function lengthOf(v: CellValue, c: { type: NewType; decimals: number; unit?: string }): number {
  if (typeof v === 'string') return Math.max(...v.split('\n').map((l) => l.length));
  if (typeof v !== 'object' || v === null) return 6;
  if (!('n' in v)) return 'date' in v ? 10 : 16;
  const whole = v.n.replace(/\..*$/, '').length;
  const unit = c.unit === undefined ? 0 : c.unit.length + 1;
  return (
    whole +
    Math.floor(whole / 3) +
    (c.decimals > 0 ? c.decimals + 1 : 0) +
    unit +
    (c.type === 'percent' ? 1 : 0)
  );
}
function codeOf(c: { type: NewType; decimals: number; unit?: string }, isName: boolean): string {
  const after = c.decimals > 0 ? `.${'0'.repeat(c.decimals)}` : '';
  switch (c.type) {
    case 'number':
      return `${isName ? '0' : '#,##0'}${after}${c.unit === undefined ? '' : `\\ "${c.unit}"`}`;
    case 'percent':
      return `0${after}%`;
    case 'date':
      return 'yyyy\\-mm\\-dd';
    case 'datetime':
      return 'yyyy\\-mm\\-dd\\ hh:mm';
    case 'text':
    case 'bool':
      return 'General';
  }
}

/** Styles by the format and the place that a cell takes. The first two belong to every workbook. */
class Styles {
  readonly #codes: string[] = [];
  readonly #cells: string[] = ['<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'];
  readonly #known = new Map<string, number>();

  of(code: string, o: { look: 'cell' | 'header' | 'total'; isRight: boolean; wraps: boolean }): number {
    const key = JSON.stringify([code, o]);
    const known = this.#known.get(key);
    if (known !== undefined) return known;
    let id = 0;
    if (code !== 'General') {
      if (!this.#codes.includes(code)) this.#codes.push(code);
      id = FIRST_OWN + this.#codes.indexOf(code);
    }
    const [font, fill, border] = o.look === 'header' ? [1, 2, 1] : o.look === 'total' ? [2, 0, 2] : [0, 0, 0];
    const alignment = `<alignment vertical="${o.look === 'header' ? 'center' : 'top'}"${o.isRight ? ' horizontal="right"' : ''}${o.wraps ? ' wrapText="1"' : ''}/>`;
    this.#cells.push(
      `<xf numFmtId="${id}" fontId="${font}" fillId="${fill}" borderId="${border}" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1">${alignment}</xf>`,
    );
    this.#known.set(key, this.#cells.length - 1);
    return this.#cells.length - 1;
  }

  xml(): string {
    const font = (more: string): string =>
      `<font>${more}<sz val="11"/><color rgb="FF1F2933"/><name val="Arial"/><family val="2"/></font>`;
    const line = (side: string, style: string, color: string): string =>
      `<${side} style="${style}"><color rgb="${color}"/></${side}>`;
    const edge = (top: string, bottom: string): string =>
      `<border><left/><right/>${top === '' ? '<top/>' : top}${bottom === '' ? '<bottom/>' : bottom}<diagonal/></border>`;
    const formats = this.#codes.map(
      (c, i) => `<numFmt numFmtId="${FIRST_OWN + i}" formatCode="${inTag(c)}"/>`,
    );
    return `${XML}<styleSheet xmlns="${MAIN}">${formats.length === 0 ? '' : `<numFmts count="${formats.length}">${formats.join('')}</numFmts>`}<fonts count="3">${font('')}${font('<b/>')}${font('<b/>')}</fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFE8EDF3"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="3">${edge('', '')}${edge('', line('bottom', 'medium', 'FF5B7083'))}${edge(line('top', 'thin', 'FF5B7083'), '')}</borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="${this.#cells.length}">${this.#cells.join('')}</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles><dxfs count="0"/><tableStyles count="0" defaultTableStyle="TableStyleMedium2" defaultPivotStyle="PivotStyleLight16"/></styleSheet>`;
  }
}
/** Each text once. */
class Strings {
  readonly #known = new Map<string, number>();
  #count = 0;
  of(text: string): number {
    this.#count++;
    const known = this.#known.get(text) ?? this.#known.size;
    this.#known.set(text, known);
    return known;
  }
  xml(): string {
    const items = [...this.#known.keys()].map((t) => `<si><t xml:space="preserve">${escaped(t)}</t></si>`);
    return `${XML}<sst xmlns="${MAIN}" count="${this.#count}" uniqueCount="${items.length}">${items.join('')}</sst>`;
  }
}
const FIRST_OWN = 164;
/** Above so many signs a text goes over several lines. */
const WRAPS = 58;

/** The value of a total, worked out here so that every viewer shows it. Null where a formula stands in the column. */
function totalOf(fn: NonNullable<NewColumn['total']>, cells: readonly NewCell[]): Decimal | null {
  if (cells.some(isFormula)) return null;
  const filled = cells.filter((v) => v !== null && v !== '');
  if (fn === 'count') return parse(String(filled.length));
  const numbers = filled.flatMap((v) => {
    const n = typeof v === 'object' && v !== null && 'n' in v ? parse(v.n) : null;
    return n === null ? [] : [n];
  });
  const [first] = numbers;
  if (first === undefined) return fn === 'sum' ? ZERO : null;
  if (fn === 'sum') return numbers.reduce(add, ZERO);
  if (fn === 'average') return average(numbers.reduce(add, ZERO), numbers.length);
  return numbers.reduce((a, b) => ((fn === 'min' ? compare(a, b) <= 0 : compare(a, b) >= 0) ? a : b), first);
}
/** A sheet keeps 15 digits. */
const kept = (d: Decimal): string => {
  const n = Number(format(d));
  return format(parse(String(Number(n.toPrecision(15)))) ?? scaled(ZERO, 0));
};

function checkSheets(sheets: readonly NewSheet[]): void {
  if (sheets.length === 0) throw wrong('a workbook needs at least one sheet');
  const names = sheets.map((s) => s.name.toLowerCase());
  sheets.forEach(({ name, columns, rows }, i) => {
    if (name.length > 31 || /[\\/?*[\]:]|^'|'$/.test(name) || name.trim() === '' || /^history$/i.test(name))
      throw wrong(`"${name}" cannot be the name of a sheet: at most 31 signs, none of \\ / ? * [ ] :`);
    if (names.indexOf(name.toLowerCase()) !== i) throw wrong(`two sheets have the name "${name}"`);
    checkText(name, 'the name of a sheet');
    if (columns.length === 0) throw wrong(`"${name}" has no column`);
    const headers = columns.map((c) => c.name.trim().toLowerCase());
    headers.forEach((h, k) => {
      if (h === '') throw wrong(`"${name}": a column has no name`);
      if (headers.indexOf(h) !== k) throw wrong(`"${name}": two columns have the name "${columns[k]?.name}"`);
    });
    const odd = rows.findIndex((r) => r.length !== columns.length);
    if (odd >= 0)
      throw wrong(`"${name}": row ${odd + 1} has ${rows[odd]?.length} values for ${columns.length} columns`);
  });
  if (sheets.reduce((n, s) => n + s.rows.length * s.columns.length, 0) > MOST_NEW_CELLS)
    throw wrong(`more than ${MOST_NEW_CELLS} cells cannot be written in one call`);
}

export interface MadeBook {
  bytes: Buffer;
  /** Cells with a formula whose value an app has to work out first. */
  open: number;
}

/** A workbook with typed cells, one named table a sheet and a header that stays in view (L45, rule 24). */
export function makeBook(sheets: readonly NewSheet[], o: { formulasAsText: boolean }): MadeBook {
  checkSheets(sheets);
  const styles = new Styles();
  const strings = new Strings();
  let open = 0;
  const parts: [string, string][] = [];
  const tables: string[] = [];
  sheets.forEach((s, index) => {
    const columns = s.columns.map((c, i) =>
      columnOf(
        c,
        s.rows.map((r) => r[i] ?? null),
        s.name,
      ),
    );
    const isRight = (c: Made): boolean => c.type !== 'text' && c.type !== 'bool';
    const style = (c: Made, look: 'cell' | 'header' | 'total', code = c.code): number =>
      styles.of(look === 'header' ? 'General' : code, {
        ...{ look, isRight: isRight(c) },
        wraps:
          look === 'header' ? c.name.length > 28 : c.type === 'text' && look === 'cell' && c.width >= WRAPS,
      });
    const text = (ref: string, id: number, value: string): string => {
      checkText(value, ref);
      return `<c r="${ref}" s="${id}" t="s"><v>${strings.of(value)}</v></c>`;
    };
    const cell = (v: NewCell, row: number, i: number): string => {
      const c = columns[i] as Made;
      const ref = refOf(row, i + 1);
      const at = `${s.name}!${ref}`;
      const id = style(c, 'cell');
      if (v === null || v === '') return `<c r="${ref}" s="${id}"/>`;
      if (isFormula(v)) {
        open++;
        return `<c r="${ref}" s="${id}"><f>${escaped(checkFormula(v.formula, { sheet: index, row, column: i + 1, sheets }))}</f></c>`;
      }
      if (typeof v === 'string') {
        if (v.startsWith('=') && !o.formulasAsText)
          throw wrong(`${at}: give {formula: "=…"} for a formula, or another text`);
        return text(ref, id, v);
      }
      if (typeof v === 'boolean') return `<c r="${ref}" s="${id}" t="b"><v>${v ? 1 : 0}</v></c>`;
      if ('n' in v) return `<c r="${ref}" s="${id}"><v>${digitsOf(v.n, at)}</v></c>`;
      const serial = serialOf(v, false);
      if (serial === null) throw wrong(`${at}: there is no such day in a workbook`);
      return `<c r="${ref}" s="${id}"><v>${serial}</v></c>`;
    };
    const rows = [
      `<row r="1" ht="22" customHeight="1">${columns.map((c, i) => text(refOf(1, i + 1), style(c, 'header'), c.name.trim())).join('')}</row>`,
      ...s.rows.map((r, k) => `<row r="${k + 2}">${r.map((v, i) => cell(v, k + 2, i)).join('')}</row>`),
    ];
    // A table without a row of data is none for Excel.
    if (s.rows.length === 0)
      rows.push(
        `<row r="2">${columns.map((c, i) => `<c r="${refOf(2, i + 1)}" s="${style(c, 'cell')}"/>`).join('')}</row>`,
      );
    const last = Math.max(2, s.rows.length + 1);
    const hasTotals = columns.some((c) => c.total !== undefined);
    const label = columns.findIndex((c) => c.total === undefined && c.type === 'text');
    if (hasTotals)
      rows.push(
        `<row r="${last + 1}">${columns
          .map((c, i) => {
            const ref = refOf(last + 1, i + 1);
            if (c.total === undefined)
              return i === label
                ? text(ref, style(c, 'total', 'General'), 'Total')
                : `<c r="${ref}" s="${style(c, 'total', 'General')}"/>`;
            const value = totalOf(
              c.total,
              s.rows.map((r) => r[i] ?? null),
            );
            if (value === null) open++;
            const id = style(c, 'total', c.total === 'count' ? '#,##0' : c.code);
            const range = `${letterOf(i + 1)}2:${letterOf(i + 1)}${last}`;
            return `<c r="${ref}" s="${id}"><f>SUBTOTAL(${TOTALS[c.total][0]},${range})</f>${value === null ? '' : `<v>${kept(value)}</v>`}</c>`;
          })
          .join('')}</row>`,
      );
    const right = letterOf(columns.length);
    const whole = `A1:${right}${hasTotals ? last + 1 : last}`;
    const id = index + 1;
    const wide = columns.reduce((n, c) => n + c.width, 0) > 90;
    parts.push([
      `xl/worksheets/sheet${id}.xml`,
      `${XML}<worksheet xmlns="${MAIN}" xmlns:r="${DOC}"><sheetPr><pageSetUpPr fitToPage="1"/></sheetPr><dimension ref="${whole}"/><sheetViews><sheetView${index === 0 ? ' tabSelected="1"' : ''} showGridLines="0" workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="A2" sqref="A2"/></sheetView></sheetViews><sheetFormatPr defaultRowHeight="15"/><cols>${columns.map((c, i) => `<col min="${i + 1}" max="${i + 1}" width="${c.width}" customWidth="1"/>`).join('')}</cols><sheetData>${rows.join('')}</sheetData><pageMargins left="0.5" right="0.5" top="0.6" bottom="0.6" header="0.3" footer="0.3"/><pageSetup orientation="${wide ? 'landscape' : 'portrait'}" fitToWidth="1" fitToHeight="0"/><tableParts count="1"><tablePart r:id="t"/></tableParts></worksheet>`,
    ]);
    parts.push([
      `xl/worksheets/_rels/sheet${id}.xml.rels`,
      relsOf([['t', 'table', `../tables/table${id}.xml`]]),
    ]);
    const name = `Table${id}`;
    const list = columns.map((c, i) => {
      const own = `<tableColumn id="${i + 1}" name="${inTag(c.name.trim())}"`;
      return c.total !== undefined
        ? `${own} totalsRowFunction="${c.total === 'count' ? 'count' : TOTALS[c.total][1]}"/>`
        : `${own}${hasTotals && i === label ? ' totalsRowLabel="Total"' : ''}/>`;
    });
    tables.push(
      `${XML}<table xmlns="${MAIN}" id="${id}" name="${name}" displayName="${name}" ref="${whole}"${hasTotals ? ' totalsRowCount="1"' : ' totalsRowShown="0"'}><autoFilter ref="A1:${right}${last}"/><tableColumns count="${columns.length}">${list.join('')}</tableColumns><tableStyleInfo name="TableStyleLight1" showFirstColumn="0" showLastColumn="0" showRowStripes="1" showColumnStripes="0"/></table>`,
    );
  });
  const titles = sheets.map(
    (s, i) =>
      `<definedName name="_xlnm.Print_Titles" localSheetId="${i}">'${escaped(s.name.replaceAll("'", "''"))}'!$1:$1</definedName>`,
  );
  const workbook = `${XML}<workbook xmlns="${MAIN}" xmlns:r="${DOC}"><bookViews><workbookView xWindow="0" yWindow="0" windowWidth="28800" windowHeight="17000"/></bookViews><sheets>${sheets
    .map((s, i) => `<sheet name="${inTag(s.name)}" sheetId="${i + 1}" r:id="s${i + 1}"/>`)
    .join(
      '',
    )}</sheets><definedNames>${titles.join('')}</definedNames><calcPr calcId="191029"${open > 0 ? ' fullCalcOnLoad="1"' : ''}/></workbook>`;
  const bytes = writeZip([
    [
      '[Content_Types].xml',
      typesOf([
        ['xl/workbook.xml', 'spreadsheetml.sheet.main'],
        ...sheets.map((_, i) => [`xl/worksheets/sheet${i + 1}.xml`, 'spreadsheetml.worksheet'] as const),
        ...tables.map((_, i) => [`xl/tables/table${i + 1}.xml`, 'spreadsheetml.table'] as const),
        ['xl/styles.xml', 'spreadsheetml.styles'],
        ['xl/sharedStrings.xml', 'spreadsheetml.sharedStrings'],
      ]),
    ],
    ['_rels/.rels', relsOf([['r1', 'officeDocument', 'xl/workbook.xml']])],
    ['xl/workbook.xml', workbook],
    [
      'xl/_rels/workbook.xml.rels',
      relsOf([
        ...sheets.map((_, i) => [`s${i + 1}`, 'worksheet', `worksheets/sheet${i + 1}.xml`] as const),
        ['st', 'styles', 'styles.xml'],
        ['ss', 'sharedStrings', 'sharedStrings.xml'],
      ]),
    ],
    ['xl/styles.xml', styles.xml()],
    ['xl/sharedStrings.xml', strings.xml()],
    ...parts,
    ...tables.map((xml, i) => [`xl/tables/table${i + 1}.xml`, xml] as const),
  ]);
  return { bytes, open };
}

const plainOf = (v: CellValue): string =>
  v === null
    ? ''
    : typeof v === 'string'
      ? v
      : typeof v === 'boolean'
        ? v
          ? 'TRUE'
          : 'FALSE'
        : 'n' in v
          ? v.n
          : 'date' in v
            ? v.date
            : v.datetime.replace('T', ' ');

/** One sheet as text in UTF-8. The mark at the front is there when a letter needs it, as Excel guesses without it. */
export function makeCsv(sheets: readonly NewSheet[], o: { isUntrusted: boolean }): MadeBook {
  checkSheets(sheets);
  const [sheet, second] = sheets;
  if (sheet === undefined || second !== undefined) throw wrong('a CSV file holds one sheet');
  const lost = sheet.columns.find((c) => c.unit !== undefined || c.total !== undefined);
  if (lost !== undefined)
    throw wrong(
      `"${lost.name}" has a ${lost.unit !== undefined ? 'unit' : 'total'}, and a CSV file holds names and values alone. Put the unit into the name of the column and the total into a row of its own, or make an .xlsx`,
    );
  sheet.columns.forEach((c, i) =>
    columnOf(
      c,
      sheet.rows.map((r) => r[i] ?? null),
      sheet.name,
    ),
  );
  const field = (v: NewCell): string => {
    if (isFormula(v)) throw wrong('a CSV file holds no formula');
    if (typeof v === 'object' && v !== null && 'n' in v) return digitsOf(v.n, sheet.name);
    let text = plainOf(v);
    if (typeof v === 'string') {
      checkText(v, sheet.name);
      if (o.isUntrusted && isRun(v)) text = `'${v}`;
      else if (v.startsWith('=')) throw wrong('a CSV file holds no formula');
    }
    return /[",\r\n]|^\s|\s$/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
  };
  const lines = [sheet.columns.map((c) => c.name.trim()), ...sheet.rows].map((r) => r.map(field).join(','));
  const text = `${lines.join('\r\n')}\r\n`;
  return { bytes: Buffer.from(`${/[^\0-\x7f]/.test(text) ? '\ufeff' : ''}${text}`), open: 0 };
}
