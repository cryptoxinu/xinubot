import type { JsonObject } from '@xinu/proto';
import { XinuError } from '../../errors.ts';
import { type Area, addressOf, fewAreas } from './blocks.ts';
import { type Line, type Moment, Stale } from './line.ts';
import { ANY_FORMULA, type Holds, type InBook, type Step } from './steps.ts';
import { type Taking, listOf, objectOf, textOf } from './types.ts';

const SHEETS = 'https://sheets.googleapis.com/v4/spreadsheets';
/** One program of Google beside Drive, which has to be switched on once in the project of the owner. */
export const SHEETS_API = 'sheets.googleapis.com';

/** What `documents/online/google.ts` reads of a sheet, and nothing else: no names of persons and no colours. */
const FIELDS = [
  'namedRanges(name,range)',
  `sheets(${[
    'properties(sheetId,title,sheetType,hidden,gridProperties(rowCount,columnCount))',
    ...['merges', 'charts(chartId)', 'slicers(slicerId)', 'conditionalFormats(ranges(sheetId))'],
    'protectedRanges(range,unprotectedRanges,warningOnly,requestingUserCanEdit)',
    'tables(name,range)',
    `data(${[
      'startRow,startColumn,rowMetadata(hiddenByUser,hiddenByFilter),columnMetadata(hiddenByUser)',
      `rowData(values(${[
        'userEnteredValue,effectiveValue,effectiveFormat(numberFormat(type,pattern))',
        // What a cell has beside its value, for an undo cannot put it back (rule 32).
        'pivotTable(source(sheetId)),note,hyperlink,textFormatRuns(startIndex)',
        'chipRuns(chip),dataValidation(condition)',
      ].join(',')}))`,
    ].join(',')})`,
  ].join(',')})`,
].join(',');

export const notSwitchedOn = (): XinuError =>
  new XinuError(
    'unsupported',
    `Google Sheets is not switched on in the project that the owner made at Google. It takes one press on “Enable” at https://console.cloud.google.com/flows/enableapi?apiid=${SHEETS_API} and a few minutes`,
    { notYet: 'sheets' },
  );

/** All cells of all its sheets with their formulas and values, in one answer and so of one moment. */
export function readSheet(line: Line, fileId: string, taking: Taking): Promise<void> {
  const url = new URL(`${SHEETS}/${fileId}`);
  for (const [k, v] of Object.entries({ includeGridData: 'true', prettyPrint: 'false', fields: FIELDS }))
    url.searchParams.set(k, v);
  return line.bytes(url, taking, { about: 'sheet' });
}

type Put = Extract<Step, { step: 'put' }>;
/** Raw, as the kind of value that it is, so the service makes no day and no formula of a text (rule 31). */
function valueOf(holds: Holds): JsonObject {
  if (holds === '') return {};
  const [kind, is] = [holds.slice(0, 2), holds.slice(2)];
  switch (kind) {
    case 'n:':
      return { numberValue: Number(is) };
    case 's:':
      return { stringValue: is };
    case 'b:':
      return { boolValue: is === 'true' };
    case 'f:':
      return { formulaValue: is };
    default:
      throw new XinuError('unsupported', 'the formula of another cell fills this one');
  }
}
/** Cells side by side go together. All of one request get a look, or none does: a missing one would be taken away. */
function putRequest(cells: readonly Put[]): JsonObject {
  const [first] = cells;
  const hasLook = first?.look !== undefined;
  return {
    updateCells: {
      start: {
        ...{ sheetId: first?.sheetId ?? 0, rowIndex: (first?.row ?? 1) - 1 },
        columnIndex: (first?.column ?? 1) - 1,
      },
      rows: [
        {
          values: cells.map(({ holds, look }) => ({
            userEnteredValue: valueOf(holds),
            ...(look === undefined ? {} : { userEnteredFormat: { numberFormat: { ...look } } }),
          })),
        },
      ],
      fields: hasLook ? 'userEnteredValue,userEnteredFormat.numberFormat' : 'userEnteredValue',
    },
  };
}
function structureRequest(s: Exclude<Step, Put>): JsonObject {
  // Only a workbook of Excel has it. Here new rows are put in and written.
  if (s.step === 'add') throw new XinuError('unsupported', 'a sheet of Google has no such step');
  if (s.step === 'sort')
    return {
      sortRange: {
        range: {
          ...{ sheetId: s.sheetId, startRowIndex: s.top - 1, endRowIndex: s.bottom },
          ...{ startColumnIndex: s.left - 1, endColumnIndex: s.right },
        },
        sortSpecs: s.by.map((b) => ({
          dimensionIndex: b.column - 1,
          sortOrder: b.isDown ? 'DESCENDING' : 'ASCENDING',
        })),
      },
    };
  const range = {
    ...{ sheetId: s.sheetId, dimension: 'ROWS' },
    ...{ startIndex: s.row - 1, endIndex: s.row - 1 + s.count },
  };
  return s.step === 'insert'
    ? { insertDimension: { range, inheritFromBefore: s.isLikeAbove } }
    : { deleteDimension: { range } };
}
export function requestsOf(steps: readonly Step[]): JsonObject[] {
  const out: JsonObject[] = [];
  let cells: Put[] = [];
  const flush = (): void => {
    if (cells.length > 0) out.push(putRequest(cells));
    cells = [];
  };
  for (const s of steps) {
    if (s.step !== 'put') {
      flush();
      out.push(structureRequest(s));
      continue;
    }
    const last = cells.at(-1);
    const isNext =
      last?.sheetId === s.sheetId &&
      last.row === s.row &&
      last.column + 1 === s.column &&
      (last.look === undefined) === (s.look === undefined);
    if (!isNext) flush();
    cells.push(s);
  }
  flush();
  return out;
}

/** Whether a cell holds what it held. What the formula of another cell puts there follows by itself. */
function isStill(holds: Holds, cell: JsonObject): boolean {
  const [entered, is] = [objectOf(cell['userEnteredValue']), objectOf(cell['effectiveValue'])];
  const [kind, value] = [holds.slice(0, 2), holds.slice(2)];
  const formula = textOf(entered['formulaValue']);
  if (kind === 'w:') return true;
  if (holds === ANY_FORMULA) return formula !== '';
  if (kind === 'f:') return formula === value;
  if (formula !== '') return false;
  if (holds === '') return Object.keys(is).length === 0 || is['stringValue'] === '';
  if (kind === 'n:') return entered['numberValue'] === Number(value);
  return kind === 'b:' ? entered['boolValue'] === (value === 'true') : entered['stringValue'] === value;
}
/** So many places are named in one address. */
const MOST_RANGES = 40;
const MOST_BYTES = 50 * 1024 * 1024;
const CELLS = 'startRow,startColumn,rowData(values(userEnteredValue,effectiveValue))';

/**
 * Reads the rows once more that a change is about, right before it goes out. The service finds places by their numbers
 * alone, so a row that somebody has put in above them would send every value into the row beside its own.
 */
async function checkRows(
  line: Line,
  fileId: string,
  { sheets, rows }: InBook,
  moment: Moment,
): Promise<void> {
  const areas = fewAreas(rows, MOST_RANGES);
  if (areas.length === 0) return;
  const names = new Map(sheets.map((s) => [s.id, s.name]));
  const url = new URL(`${SHEETS}/${fileId}`);
  for (const [k, v] of Object.entries({
    ...{ includeGridData: 'true', prettyPrint: 'false' },
    fields: `sheets(properties(sheetId,title),data(${CELLS}))`,
  }))
    url.searchParams.set(k, v);
  for (const a of areas) {
    const name = names.get(a.sheetId);
    if (name === undefined) throw new XinuError('tool_failed', 'a step names no sheet of the file');
    url.searchParams.append('ranges', `'${name.replaceAll("'", "''")}'!${addressOf(a)}`);
  }
  const parts: Buffer[] = [];
  try {
    const taking = { maxBytes: MOST_BYTES, into: (part: Buffer): void => void parts.push(part) };
    await line.bytes(url, taking, { about: 'sheet', moment });
  } catch (e) {
    // A sheet has another name by now, or fewer rows.
    if (e instanceof XinuError && e.code === 'tool_failed') throw new Stale();
    throw e;
  }
  const told = listOf(objectOf(JSON.parse(Buffer.concat(parts).toString('utf8')) as JsonObject)['sheets']);
  const cellsOf = (a: Area): ((row: number, column: number) => JsonObject) => {
    const sheet = told.find((s) => Number(objectOf(s['properties'])['sheetId'] ?? 0) === a.sheetId);
    if (textOf(objectOf(sheet?.['properties'])['title']) !== names.get(a.sheetId)) throw new Stale();
    const part = listOf(sheet?.['data']).find(
      (d) => Number(d['startRow'] ?? 0) === a.top - 1 && Number(d['startColumn'] ?? 0) === a.left - 1,
    );
    if (part === undefined) throw new Stale();
    const all = listOf(part['rowData']).map((r) => listOf(r['values']));
    return (row, column) => all[row - a.top]?.[column - a.left] ?? {};
  };
  for (const a of areas) {
    const at = cellsOf(a);
    for (const r of rows)
      if (r.sheetId === a.sheetId && r.row >= a.top && r.row <= a.bottom)
        if (!r.holds.every((h, i) => isStill(h, at(r.row, r.left + i)))) throw new Stale();
  }
}

/** All steps in one batch, which the service carries out as a whole or not at all. */
export async function changeSheet(
  line: Line,
  fileId: string,
  { steps, book, mayGo }: { steps: readonly Step[]; book: InBook; mayGo: () => void },
): Promise<void> {
  const moment = line.moment(book.rows);
  await checkRows(line, fileId, book, moment);
  const url = new URL(`${SHEETS}/${fileId}:batchUpdate`);
  url.searchParams.set('fields', 'spreadsheetId');
  await line.send(url, { requests: requestsOf(steps) }, { about: 'sheet', mayGo: moment.within(mayGo) });
}
