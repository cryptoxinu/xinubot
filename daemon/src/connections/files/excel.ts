import type { Json, JsonObject } from '@xinu/proto';
import { XinuError } from '../../errors.ts';
import { retryAfter } from '../../web/http.ts';
import { type Block, addressOf, areasOf, partsOf, refOf } from './blocks.ts';
import { alike, typed } from './formulas.ts';
import { type Line, Lost, type Moment, notTaken, unreadable } from './line.ts';
import { ANY_FORMULA, type Holds, type InBook, type RowHolds, type Step } from './steps.ts';
import { type CloudFile, listOf, objectOf, textOf } from './types.ts';

const GRAPH = 'https://graph.microsoft.com/v1.0';
const SESSION = 'workbook-session-id';

const rowsOf = (row: number, count: number): string => `${row}:${row + count - 1}`;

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

/** Whether a cell holds what it held. */
function isStill(
  holds: Holds,
  { value, formula }: { value: Json | undefined; formula: Json | undefined },
): boolean {
  if (holds.startsWith('w:')) return true;
  const isFormula = typeof formula === 'string' && formula.startsWith('=') && formula !== value;
  if (holds === ANY_FORMULA) return isFormula;
  if (holds.startsWith('f:')) return isFormula && alike(formula) === alike(holds.slice(2));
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

/** Nothing was sent. It has not the name of the sheet, for that is text of whoever wrote the workbook. */
const changedNow = (at: string): XinuError =>
  new XinuError(
    'conflict',
    `somebody has changed what this edit is about, at ${at}. Read the workbook again; nothing was changed`,
  );
const MB = 1024 * 1024;
/** One question for all of the rows, so that what it says is of one moment. */
async function checkRows(
  line: Line,
  rows: readonly RowHolds[],
  sheetOf: (id: number) => { url: string },
  { headers, moment }: { headers: Record<string, string>; moment: Moment },
): Promise<void> {
  const areas = areasOf(rows);
  if (areas.length === 0) return;
  const said = await line.asks(
    new URL(`${GRAPH}/$batch`),
    {
      requests: areas.map((a, i) => ({
        ...{ id: String(i + 1), method: 'GET', headers },
        url: `${sheetOf(a.sheetId).url}/range(address='${addressOf(a)}')?$select=values,formulas`,
      })),
    },
    { about: 'file', maxBytes: 8 * MB, moment },
  );
  const answers = new Map(listOf(said['responses']).map((r) => [textOf(r['id']), r]));
  for (const [i, a] of areas.entries()) {
    const one = answers.get(String(i + 1)) ?? {};
    const status = Number(one['status']);
    if (status === 429 || status === 503) throw laterBy(line, one);
    if (status !== 200) throw unreadable();
    const { values, formulas } = objectOf(one['body']);
    const at = (all: Json | undefined, row: number, column: number): Json | undefined => {
      const cells = Array.isArray(all) ? all[row - a.top] : undefined;
      return Array.isArray(cells) ? cells[column - a.left] : undefined;
    };
    for (const r of rows)
      if (r.sheetId === a.sheetId && r.row >= a.top && r.row <= a.bottom)
        r.holds.forEach((holds, i) => {
          const column = r.left + i;
          const [value, formula] = [at(values, r.row, column), at(formulas, r.row, column)];
          if (!isStill(holds, { value, formula })) throw changedNow(refOf(r.row, column));
        });
  }
}

/** One answer inside of a batch has a head of its own, in letters of any case. */
function laterBy(line: Line, answer: JsonObject): Error {
  const [, after] = Object.entries(objectOf(answer['headers'])).find(([k]) => /^retry-after$/i.test(k)) ?? [];
  const said = typeof after === 'number' ? String(after) : textOf(after);
  return line.later(retryAfter({ 'retry-after': said }, 0) ?? undefined);
}
const isDone = (status: number): boolean => status >= 200 && status < 300;
/** What the answers to one batch say. Each request waits for the one before it, so a no to the first is one to all. */
function checkAnswers(line: Line, said: JsonObject, count: number): void {
  const answers = new Map(listOf(said['responses']).map((r) => [textOf(r['id']), r]));
  const all = Array.from({ length: count }, (_, i) => Number(answers.get(String(i + 1))?.['status'] ?? 0));
  const [first = 0] = all;
  if (all.every(isDone)) return;
  if (first === 429 || first === 503) throw laterBy(line, answers.get('1') ?? {});
  if (first >= 400 && first < 500) throw notTaken();
  // Some of it was done, or nobody knows: a look at the workbook says what.
  throw new Lost(isDone(first));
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
  const sheetOf = (id: number): { url: string } => {
    const name = names.get(id);
    if (name === undefined) throw new XinuError('tool_failed', 'a step names no sheet of the workbook');
    return { url: `${workbook}/worksheets/${encodeURIComponent(name)}` };
  };
  const requests = partsOf(steps).map((p) => requestOf(p, sheetOf(p.sheetId).url));
  const { body } = await line.tells(
    new URL(`${GRAPH}${workbook}/createSession`),
    { persistChanges: true },
    { about: 'file' },
  );
  const headers = { [SESSION]: textOf(body['id']) };
  try {
    const moment = line.moment(book.rows);
    await checkRows(line, book.rows, sheetOf, { headers, moment });
    const said = await line.send(
      new URL(`${GRAPH}/$batch`),
      {
        requests: requests.map((r, i) => ({
          ...{ id: String(i + 1), ...r, headers: { 'Content-Type': 'application/json', ...headers } },
          ...(i === 0 ? {} : { dependsOn: [String(i)] }),
        })),
      },
      { about: 'file', mayGo: moment.within(mayGo) },
    );
    checkAnswers(line, said, requests.length);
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
