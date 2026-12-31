import type { Json } from '@xinu/proto';
import { SEPARATORS, type Separator } from '../../documents/csv/read.ts';
import {
  type CellChange,
  type LocalChange,
  MOST_CELLS,
  typedChanges,
  typedValue,
  valuesOf,
} from '../../documents/edits.ts';
import type { DocumentEditor } from '../../documents/editor.ts';
import type { NewCell, NewSheet } from '../../documents/make/spec.ts';
import { OPS } from '../../documents/query/conditions.ts';
import type { SheetAsk, Workbooks } from '../../documents/reader.ts';
import type { OwnersWord } from '../../documents/signed.ts';
import { XinuError } from '../../errors.ts';
import type { JSONSchema } from '../../models/types.ts';
import { type Given, sourceOf } from '../../documents/source-of.ts';
import type { OnlineEditor } from '../../documents/online/editor.ts';
import { AGAIN, SIGNED, SIGNS, SOURCE, documentTool } from '../files/document-tool.ts';
import type { WriteOperation } from '../files/document-writes.ts';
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
/** A number of rules for the order of rows, the first one first. */
const sort = list(
  object({ field: name(), dir: { type: 'string', enum: ['asc', 'desc'] } }, ['field', 'dir']),
  5,
);
const query = object(
  {
    table,
    where: list(condition, 20),
    totals: { type: 'string', enum: ['leave_out', 'keep'] },
    groupBy: list(name(), 5),
    measures: list(measure, 20),
    lookup: object(
      { source: SOURCE, separator, table, on: list(name(), 2, 2), take: list(name(), 20), many: flag },
      ['table', 'on', 'take'],
    ),
    columns: list(name(), 100),
    sort,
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

const tag: Json = { type: 'string', pattern: '^[0-9a-f]{64}$', description: '`file.tag` in describe' };
const cell: Json = {
  description:
    'a text (with \' before it if it begins with =), true or false, {"n": "12.50"} for a number, {"date": "2027-01-31"} for a day, null to empty it',
  anyOf: [
    { type: ['string', 'boolean', 'null'], maxLength: 32_767 },
    object({ n: { type: 'string', pattern: '^-?\\d+(\\.\\d+)?([eE][+-]?\\d{1,3})?$', maxLength: 60 } }, [
      'n',
    ]),
    object({ date: { type: 'string', pattern: '^\\d{4}-\\d\\d-\\d\\d$' } }, ['date']),
    object({ datetime: { type: 'string', pattern: '^\\d{4}-\\d\\d-\\d\\dT\\d\\d:\\d\\d(:\\d\\d)?$' } }, [
      'datetime',
    ]),
  ],
};
/**
 * `set` has a sheet and cells, `append` a table and rows and maybe `after`, `arrange` a table with `remove`, `sort` or
 * both, `structure` a kind, a sheet and rows. `changesOf` holds them to it: a model follows one flat shape better.
 */
const changes = list(
  object(
    {
      ...{ op: { type: 'string', enum: ['set', 'append', 'arrange', 'structure'] }, sheet: name() },
      cells: list(object({ ref: name(12), value: cell }, ['ref', 'value']), MOST_CELLS),
      ...{ table, rows: list({ type: 'object', minProperties: 1, additionalProperties: cell }, MOST_CELLS) },
      after: { type: 'integer', minimum: 1 },
      ...{ remove: list(condition, 20), sort },
      ...{ kind: { type: 'string', enum: ['insert_rows', 'delete_rows'] }, at: name(20) },
    },
    ['op'],
  ),
  50,
);
/** What each kind has, and of which it has at least one. */
const OF_CHANGE: Record<CellChange['op'], { all: string[]; some?: string[]; may?: string }> = {
  set: { all: ['sheet', 'cells'] },
  append: { all: ['table', 'rows'], may: 'after' },
  arrange: { all: ['table'], some: ['remove', 'sort'] },
  structure: { all: ['kind', 'sheet', 'at'] },
};
function changesOf(all: readonly CellChange[]): CellChange[] {
  for (const c of all) {
    const names = Object.keys(c).filter((n) => n !== 'op');
    const { all: needed, some, may } = OF_CHANGE[c.op];
    const isWhole =
      needed.every((n) => names.includes(n)) &&
      names.every((n) => n === may || needed.includes(n) || some?.includes(n) === true) &&
      (some === undefined || some.some((n) => names.includes(n)));
    if (!isWhole)
      throw new XinuError(
        'invalid_argument',
        `a change with op "${c.op}" has ${needed.join(' and ')}${some === undefined ? '' : `, with ${some.join(' or ')} or both`}${may === undefined ? '' : `, and may have ${may}`}`,
      );
  }
  if (localIn(all).reduce((n, c) => n + valuesOf(c).length, 0) > MOST_CELLS)
    throw new XinuError('invalid_argument', `one edit names at most ${MOST_CELLS} cells`);
  return typedChanges(all);
}
const localIn = (all: readonly CellChange[]): LocalChange[] => all.filter((c) => c.op !== 'structure');
const newCell: Json = {
  anyOf: [...(cell['anyOf'] as Json[]), object({ formula: name(4_000) }, ['formula'])],
};
const sheets = list(
  object(
    {
      name: name(31),
      columns: list(
        object(
          {
            ...{ name: name(255), unit: name(20), decimals: { type: 'integer', minimum: 0, maximum: 8 } },
            type: { type: 'string', enum: ['text', 'number', 'percent', 'date', 'datetime', 'bool'] },
            total: { type: 'string', enum: ['sum', 'average', 'count', 'min', 'max'] },
          },
          ['name'],
        ),
        200,
      ),
      rows: list(list(newCell, 200, 0), 50_000, 0),
    },
    ['name', 'columns', 'rows'],
  ),
  50,
);
const path: Json = {
  ...{ type: 'string', minLength: 1, maxLength: 4096 },
  description: 'of the new file, which must not be there yet',
};

const WRITES: Record<string, WriteOperation> = {
  edit: {
    schema: object(
      {
        source: SOURCE,
        separator,
        baseTag: tag,
        changes,
        to: { type: 'string', enum: ['in_place', 'copy'] },
        ...{ signed: SIGNED, signs: SIGNS, again: AGAIN },
      },
      ['source', 'baseTag', 'changes'],
    ),
    ask(args) {
      const a = args as unknown as {
        source: Given;
        baseTag: string;
        changes: CellChange[];
        separator?: Separator;
        to?: string;
        signed?: OwnersWord;
        signs?: boolean;
        again?: string;
      };
      const [from, changes, { baseTag }] = [sourceOf(a.source), changesOf(a.changes), a];
      const how = {
        ...(a.separator === undefined ? {} : { separator: a.separator }),
        ...(a.signed === undefined ? {} : { onSigned: a.signed }),
        ...(a.signs === true ? { signs: a.signs } : {}),
      };
      const isCopy = a.to === 'copy';
      if (typeof from !== 'string') {
        const again = a.again === undefined ? {} : { again: a.again };
        return { op: 'online', given: from, baseTag, changes, isCopy, ...how, ...again };
      }
      const local = localIn(changes);
      if (local.length < changes.length)
        throw new XinuError(
          'unsupported',
          'empty rows are put in, and rows deleted by their number, only in a sheet online. In a file, use append with after, or arrange',
          { notYet: 'change' },
        );
      return { op: 'cells', path: from, baseTag, changes: local, isCopy, ...how };
    },
  },
  create: {
    schema: object({ path, kind: { type: 'string', enum: ['xlsx', 'csv'] }, sheets, signs: SIGNS }, [
      'path',
      'kind',
      'sheets',
    ]),
    ask(args) {
      const {
        path: to,
        signs,
        ...given
      } = args as unknown as {
        path: string;
        kind: 'xlsx' | 'csv';
        sheets: NewSheet[];
        signs?: boolean;
      };
      const typed = (v: NewCell): NewCell => typedValue(v, 'Give it as {"formula": "=…"}');
      const file = {
        ...given,
        sheets: given.sheets.map((s) => ({ ...s, rows: s.rows.map((r) => r.map(typed)) })),
      };
      return { op: 'make', file, to, ...(signs === true ? { signs } : {}) };
    },
  },
  undo: {
    schema: object({ editId: { type: 'string', pattern: '^dce_[0-9A-HJKMNP-TV-Z]{26}$' } }, ['editId']),
    ask: (args) => ({ op: 'undo', editId: (args as { editId: string }).editId }),
  },
};

/** Tables of a workbook or a CSV file: every figure is worked out by code, and so is every change (L45, rules 4 to 24). */
export const sheetTool = (o: {
  files: () => FileParts;
  workbooks: Workbooks;
  editor: DocumentEditor;
  online: OnlineEditor;
}): Tool =>
  documentTool({
    ...{ files: o.files, editor: o.editor, online: o.online, writes: WRITES },
    ...{ name: 'sheet', about: 'a table of yours' },
    description:
      'Workbooks, CSV files (.xlsx, .xlsm, .csv, .tsv), exports of a bank (.ofx, .qfx, read only) and sheets of Google: `describe` for sheets, tables and columns, then `query` to filter, group, join and add up, `find` for a word or value, `sample` for some rows. Never add up yourself: state only figures from a result, with their unit. With `exact: false` tell the owner what `notes` say was left out or guessed. When a note says that a row equals the rows beside it or may hold others, say so with the other total. Rows of totals are left out unless `totals` is "keep". In a query fields may end in .year, .quarter, .month, .day or .unit; `lookup` adds columns of a second table, also of another file (`source`); `read` says how a text column is meant. `edit` keeps all else of a file. It sets cells (`set`), adds rows to a table (`append`: `rows` as {"name of a column": value}, without columns of a formula, which goes on by itself; behind the last row, or behind row number `after`), or takes rows out and sorts the others (`arrange`: `remove`, conditions as in `where` that a row must all meet, and `sort`; tell the owner which rows went). `append` and `arrange` stand alone in an edit. Give `file.tag` as `baseTag`, and tell the owner what `why` (of a copy only with `first: true`), `notUpdated`, `stale`, `asText` and `notes` say; `sends` names formulas that hand values to the outside. With `state: "copy"` the file is unchanged: make the next changes in `path` or `fileId`; with "partial" say what `notWritten` and `why` hold. Only online, `structure` puts in empty rows or deletes rows by number (`at`: "12:14"), alone. `create` makes a new .xlsx or .csv, with units, totals and formulas such as {"formula": "=B2*C2"} (row 1 holds the names). `undo` takes back an edit. A changed file keeps no old signature.',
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
    read: (op, from, args, ctx) => o.workbooks.ask(from, { op, ...args } as unknown as SheetAsk, ctx),
  });
