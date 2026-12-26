import type { Json, JsonObject } from '@xinu/proto';
import { XinuError } from '../../errors.ts';
import { tooBusy } from '../turns.ts';
import { type Area, type Block, areasOf, partsOf } from './blocks.ts';
import { type Line, Lost, notTaken } from './line.ts';
import type { Holds, InBook, RowHolds, Step } from './steps.ts';
import { type CloudFile, listOf, textOf } from './types.ts';

const GRAPH = 'https://graph.microsoft.com/v1.0';
const SESSION = 'workbook-session-id';

const letters = (n: number): string =>
  (n > 26 ? letters(Math.floor((n - 1) / 26)) : '') + String.fromCharCode(65 + ((n - 1) % 26));
const addressOf = ({ top, bottom, left, right }: Omit<Area, 'sheetId'>): string =>
  `${letters(left)}${top}:${letters(right)}${bottom}`;
const rowsOf = (row: number, count: number): string => `${row}:${row + count - 1}`;

/** A file keeps the names of newer functions with a mark that nobody types. */
const typed = (formula: string): string =>
  formula
    .split(/("(?:[^"]|"")*")/)
    .map((part, i) => (i % 2 === 1 ? part : part.replaceAll(/_xl(?:fn|ws|pm|udf)\./gi, '')))
    .join('');
/**
 * Excel reads whatever is sent as if somebody typed it. The mark in front of a text is the one of Excel itself for "this
 * is a text", so nothing becomes a day, a number or a formula, and the mark is no part of the text (rule 31).
 */
function valueOf(holds: Holds): Json {
  if (holds === '') return '';
  const [kind, is] = [holds.slice(0, 2), holds.slice(2)];
  switch (kind) {
    case 'n:':
      return Number(is);
    case 's:':
      return `'${is}`;
    case 'b:':
      return is === 'true';
    case 'f:':
      return typed(is);
    default:
      throw new XinuError('unsupported', 'the formula of another cell fills this one');
  }
}

/** Whether a cell holds what it held. A formula counts as one, whatever it says: others put rows in, and it follows. */
function isStill(holds: Holds, value: Json | undefined, formula: Json | undefined): boolean {
  if (holds.startsWith('w:')) return true;
  const isFormula = typeof formula === 'string' && formula.startsWith('=') && formula !== value;
  if (holds.startsWith('f:')) return isFormula;
  if (isFormula) return false;
  const is = holds.slice(2);
  if (holds === '') return value === '' || value === null;
  if (holds.startsWith('n:')) return typeof value === 'number' && value === Number(is);
  if (holds.startsWith('b:')) return value === (is === 'true');
  const lines = (text: string): string => text.replaceAll(/\r\n?/g, '\n');
  return typeof value === 'string' && lines(value) === lines(is);
}

type Part = ReturnType<typeof partsOf>[number];
const isBlock = (p: Part): p is Block => 'cells' in p;
function requestOf(p: Part, sheet: string): { method: string; url: string; body: JsonObject } {
  const at = (range: string): string => `${sheet}/range(address='${range}')`;
  if (isBlock(p)) {
    const { top, left, cells, looks } = p;
    const [bottom, right] = [top + cells.length - 1, left + (cells[0]?.length ?? 1) - 1];
    const hasLook = looks.some((row) => row.some((l) => l !== null));
    return {
      ...{ method: 'PATCH', url: at(addressOf({ top, bottom, left, right })) },
      body: {
        formulas: cells.map((row) => row.map((h) => (h === null ? null : valueOf(h)))),
        ...(hasLook ? { numberFormat: looks.map((row) => row.map((l) => l?.pattern ?? null)) } : {}),
      },
    };
  }
  const post = (url: string, body: JsonObject): ReturnType<typeof requestOf> => ({
    ...{ method: 'POST', url, body },
  });
  switch (p.step) {
    case 'insert':
      return post(`${at(rowsOf(p.row, p.count))}/insert`, { shift: 'Down' });
    case 'delete':
      return post(`${at(rowsOf(p.row, p.count))}/delete`, { shift: 'Up' });
    case 'sort':
      return post(`${at(addressOf(p))}/sort/apply`, {
        fields: p.by.map((b) => ({ key: b.column - p.left, sortOn: 'Value', ascending: !b.isDown })),
        ...{ matchCase: false, hasHeaders: false, orientation: 'Rows' },
      });
    case 'add':
      return post(`${sheet}/tables/${encodeURIComponent(p.table)}/rows/add`, {
        ...{ index: null, values: p.rows.map((row) => row.map(valueOf)) },
      });
  }
}

/** In the words of the one who planned: the sheet has changed, and nothing was sent. */
const changedNow = (at: string): XinuError =>
  new XinuError(
    'conflict',
    `somebody has changed what this edit is about, at ${at}. Read the workbook again; nothing was changed`,
  );
async function checkRows(
  line: Line,
  rows: readonly RowHolds[],
  sheetOf: (id: number) => { name: string; url: string },
  headers: Record<string, string>,
): Promise<void> {
  for (const a of areasOf(rows)) {
    const { url: sheet, name } = sheetOf(a.sheetId);
    const url = new URL(`${GRAPH}${sheet}/range(address='${addressOf(a)}')`);
    url.searchParams.set('$select', 'values,formulas');
    const { values, formulas } = await line.json(url, 'file', headers);
    const at = (all: Json | undefined, row: number, column: number): Json | undefined => {
      const cells = Array.isArray(all) ? all[row - a.top] : undefined;
      return Array.isArray(cells) ? cells[column - a.left] : undefined;
    };
    for (const r of rows)
      if (r.sheetId === a.sheetId && r.row >= a.top && r.row <= a.bottom)
        r.holds.forEach((holds, i) => {
          const column = r.left + i;
          if (!isStill(holds, at(values, r.row, column), at(formulas, r.row, column)))
            throw changedNow(`${name}!${letters(column)}${r.row}`);
        });
  }
}

/** What the answers to one batch say. Each request waits for the one before it, so a no to the first is one to all. */
function checkAnswers(said: JsonObject, count: number): void {
  const answers = new Map(listOf(said['responses']).map((r) => [textOf(r['id']), Number(r['status'])]));
  const [first = 0, ...rest] = Array.from({ length: count }, (_, i) => answers.get(String(i + 1)) ?? 0);
  const isDone = (status: number): boolean => status >= 200 && status < 300;
  if (isDone(first) && rest.every(isDone)) return;
  if (first === 429 || first === 503) throw tooBusy();
  if (first >= 400 && first < 500) throw notTaken();
  // Some of it was done, or nobody knows: a look at the workbook says what.
  throw new Lost();
}

/**
 * Changes a workbook where it lies, as Excel for the web does it: one session, in which the rows are read again, and one
 * batch (rule 33). Microsoft has this for business accounts alone.
 */
export async function changeWorkbook(
  line: Line,
  fileId: string,
  o: { steps: readonly Step[]; book: InBook; mayGo: () => void },
): Promise<void> {
  const { steps, book, mayGo } = o;
  const workbook = `/me/drive/items/${fileId}/workbook`;
  const names = new Map(book.sheets.map((s) => [s.id, s.name]));
  const sheetOf = (id: number): { name: string; url: string } => {
    const name = names.get(id);
    if (name === undefined) throw new XinuError('tool_failed', 'a step names no sheet of the workbook');
    return { name, url: `${workbook}/worksheets/${encodeURIComponent(name)}` };
  };
  const requests = partsOf(steps).map((p) => requestOf(p, sheetOf(p.sheetId).url));
  const { body } = await line.tells(
    new URL(`${GRAPH}${workbook}/createSession`),
    { persistChanges: true },
    { about: 'file' },
  );
  const headers = { [SESSION]: textOf(body['id']) };
  try {
    await checkRows(line, book.rows, sheetOf, headers);
    const said = await line.send(
      new URL(`${GRAPH}/$batch`),
      {
        requests: requests.map((r, i) => ({
          ...{ id: String(i + 1), ...r, headers: { 'Content-Type': 'application/json', ...headers } },
          ...(i === 0 ? {} : { dependsOn: [String(i)] }),
        })),
      },
      { about: 'file', mayGo },
    );
    checkAnswers(said, requests.length);
  } finally {
    // The service ends a session by itself after some minutes, too.
    await line
      .tells(new URL(`${GRAPH}${workbook}/closeSession`), {}, { about: 'file', headers })
      .catch(() => undefined);
  }
}
/** Whether Excel for the web can change it where it lies. Microsoft has that for the drives of organisations alone. */
export const isInExcel = (f: CloudFile): boolean =>
  f.isOfOrganisation === true &&
  f.mediaType === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
