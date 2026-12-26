import { XinuError } from '../../errors.ts';
import type { Line } from './line.ts';
import type { Taking } from './types.ts';

const SHEETS = 'https://sheets.googleapis.com/v4/spreadsheets';
/** One program of Google beside Drive, which has to be switched on once in the project of the owner. */
export const SHEETS_API = 'sheets.googleapis.com';

/** What `documents/online/google.ts` reads of a sheet, and nothing else: no text of a person's name and no look. */
const FIELDS = [
  'namedRanges(name)',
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
  );

/** All cells of all its sheets with their formulas and values, in one answer and so of one moment. */
export function readSheet(line: Line, fileId: string, taking: Taking): Promise<void> {
  const url = new URL(`${SHEETS}/${fileId}`);
  for (const [k, v] of Object.entries({ includeGridData: 'true', prettyPrint: 'false', fields: FIELDS }))
    url.searchParams.set(k, v);
  return line.bytes(url, taking, { about: 'sheet' });
}
