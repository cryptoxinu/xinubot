import type { Json } from '@xinu/proto';
import { SEPARATORS } from '../../documents/csv/read.ts';
import { OPS } from '../../documents/query/conditions.ts';
import type { SheetAsk, Workbooks } from '../../documents/reader.ts';
import type { JSONSchema } from '../../models/types.ts';
import { SOURCE, documentTool } from '../files/document-tool.ts';
import type { FileParts } from '../files/parts.ts';
import type { Tool } from '../types.ts';

const object = (properties: Record<string, Json>, required: string[]): JSONSchema => ({
  ...{ type: 'object', properties, required, additionalProperties: false },
});
const name = (maxLength = 300): Json => ({ type: 'string', minLength: 1, maxLength });
const list = (items: Json, maxItems: number, minItems = 1): Json => ({
  type: 'array',
  items,
  minItems,
  maxItems,
});
const flag: Json = { type: 'boolean' };
const separator: Json = {
  type: 'string',
  enum: Object.keys(SEPARATORS),
  description: 'of a CSV file read wrong',
};

const after = name(100);
const plain: Json = { type: ['string', 'number', 'boolean'], maxLength: 500 };
/** A table by its id, or the cells themselves when code took the wrong ones for it. */
const table: Json = {
  anyOf: [
    name(400),
    object({ sheet: name(), range: name(40), headerRows: { type: 'integer', minimum: 0, maximum: 5 } }, [
      ...['sheet', 'range', 'headerRows'],
    ]),
  ],
  description: 'id of a table from describe, or {sheet, range: "B4:F90", headerRows}',
};
const condition = object(
  {
    field: name(),
    op: { type: 'string', enum: [...OPS] },
    value: { anyOf: [plain, list(plain, 200)] },
  },
  ['field', 'op'],
);
const measure = object(
  {
    fn: { type: 'string', enum: ['count', 'sum', 'avg', 'min', 'max', 'count_distinct'] },
    column: name(),
    as: name(100),
  },
  ['fn', 'as'],
);
const query = object(
  {
    table,
    where: list(condition, 20),
    totals: { type: 'string', enum: ['leave_out', 'keep'] },
    groupBy: list(name(), 5),
    measures: list(measure, 20),
    lookup: object({ table, on: list(name(), 2, 2), take: list(name(), 20), many: flag }, [
      'table',
      'on',
      'take',
    ]),
    columns: list(name(), 100),
    sort: list(
      object({ field: name(), dir: { type: 'string', enum: ['asc', 'desc'] } }, ['field', 'dir']),
      5,
    ),
    visibleOnly: flag,
    read: list(
      object(
        {
          column: name(),
          decimal: { type: 'string', enum: ['.', ','] },
          dates: { type: 'string', enum: ['dmy', 'mdy', 'ymd'] },
        },
        ['column'],
      ),
      20,
    ),
    limit: { type: 'integer', minimum: 1, maximum: 200 },
    after,
  },
  ['table'],
);

/** Answers about the tables of a workbook or a CSV file. Every figure is worked out by code (L45, rules 4 to 10). */
export const sheetTool = (o: { files: () => FileParts; workbooks: Workbooks }): Tool =>
  documentTool({
    files: o.files,
    name: 'sheet',
    description:
      'Read workbooks and CSV files (.xlsx, .xlsm, .csv, .tsv): `describe` for sheets, tables and columns, then `query` to filter, group, join and add up, `find` for a word or value, `sample` for some rows. Never add up yourself: state only figures from a result, with their unit. With `exact: false` say to the owner what `notes` say was left out or guessed. When the owner asks for a total and a note says that a row equals the rows beside it or may hold others, say so with the other figure. Rows that are totals are left out unless `totals` is "keep". In a query fields may end in .year, .quarter, .month, .day or .unit; `lookup` adds columns of a second table; `read` says how a text column is meant. It cannot change a file yet.',
    schemas: {
      describe: object({ source: SOURCE, separator, after }, ['source']),
      sample: object(
        {
          ...{ source: SOURCE, separator, table, rows: { type: 'string', enum: ['head', 'tail', 'spread'] } },
          ...{ count: { type: 'integer', minimum: 1, maximum: 20 }, columns: list(name(), 100) },
        },
        ['source', 'table'],
      ),
      query: object({ source: SOURCE, separator, query }, ['source', 'query']),
      find: object(
        {
          ...{ source: SOURCE, separator, text: name(500), value: plain, table },
          limit: { type: 'integer', minimum: 1, maximum: 50 },
        },
        ['source'],
      ),
    },
    summary: 'Reading a table',
    // The schema of the operation has been checked.
    read: (op, path, args, ctx) => o.workbooks.ask(path, { op, ...args } as unknown as SheetAsk, ctx),
  });
