import type { JsonObject } from '@xinu/proto';
import { XinuError } from '../../errors.ts';
import type { Line } from './line.ts';
import type { Holds, Step } from './steps.ts';
import type { Taking } from './types.ts';

const SHEETS = 'https://sheets.googleapis.com/v4/spreadsheets';
/** One program of Google beside Drive, which has to be switched on once in the project of the owner. */
export const SHEETS_API = 'sheets.googleapis.com';

/** What `documents/online/google.ts` reads of a sheet, and nothing else: no text of a person's name and no look. */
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
        'pivotTable(source(sheetId))',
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

/** All steps in one batch, which the service carries out as a whole or not at all. */
export async function changeSheet(
  line: Line,
  fileId: string,
  { steps, mayGo }: { steps: readonly Step[]; mayGo: () => void },
): Promise<void> {
  const url = new URL(`${SHEETS}/${fileId}:batchUpdate`);
  url.searchParams.set('fields', 'spreadsheetId');
  await line.send(url, { requests: requestsOf(steps) }, { about: 'sheet', mayGo });
}
