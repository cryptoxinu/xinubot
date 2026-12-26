import type { Json, JsonObject } from '@xinu/proto';
import type { FakeAuth, Person } from './fake-auth/server.ts';
import { type FakeGoogleDrive, type Stored, googleNo } from './fake-cloud.ts';
import type { Answer, Asked, FixtureWeb } from './fixture-web.ts';

/** One cell as somebody typed it: a value, or `=` and a formula, with the look of a number. */
export type Typed = string | number | boolean | null | { v: string | number | boolean; as: Look };
export interface Look {
  type: string;
  pattern?: string;
}
export const DAY: Look = { type: 'DATE', pattern: 'yyyy-mm-dd' };
export const EURO: Look = { type: 'CURRENCY', pattern: '#,##0.00 [$€]' };
/** The number of a day, as the service counts. */
export const dayNumber = (day: string): number => Date.parse(`${day}T00:00Z`) / 86_400_000 + 25_569;

interface Cell {
  v: string | number | boolean | null;
  as?: Look;
  /** It begins with `=` and was put there as a text, so it is no formula. */
  isText?: boolean;
  /** A note, a rule or a link, as the service tells it. */
  has?: JsonObject;
}
export interface Page {
  id: number;
  title: string;
  rows: Cell[][];
  /** With its empty rows and columns. */
  size: { rows: number; columns: number };
  /** The numbers of rows that somebody has hidden. */
  hidden: Set<number>;
  /** Whatever else the service tells of it. */
  more: JsonObject;
}

const isObject = (v: unknown): v is JsonObject => typeof v === 'object' && v !== null && !Array.isArray(v);
const object = (v: unknown): JsonObject => (isObject(v) ? v : {});
const list = (v: unknown): JsonObject[] => (Array.isArray(v) ? v.map(object) : []);
const cellOf = (t: Typed): Cell => ({
  isText: false,
  ...(typeof t === 'object' && t !== null ? { v: t.v, as: t.as } : { v: t }),
});
const isFormula = (c: Cell | undefined): c is Cell & { v: string } =>
  typeof c?.v === 'string' && c.v.startsWith('=') && c.isText !== true;
const letters = (n: number): string =>
  (n > 26 ? letters(Math.floor((n - 1) / 26)) : '') + String.fromCharCode(65 + ((n - 1) % 26));
const numberOf = (name: string): number => [...name].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0);
const REF = /(?<![A-Za-z])(\$?)([A-Z]{1,2})(\$?)(\d+)(?::(\$?)([A-Z]{1,2})(\$?)(\d+))?/g;

/** A sheet at Google, for whoever may open its file. It works out sums, products and nothing else. */
export class FakeSheet {
  readonly pages: Page[] = [];
  readonly file: Stored;
  /** Every batch that has been carried out, with its requests. */
  readonly batches: JsonObject[][] = [];
  constructor(file: Stored) {
    this.file = file;
  }

  page(title: string, rows: Typed[][], more: JsonObject = {}): Page {
    const width = Math.max(1, ...rows.map((r) => r.length));
    const page = {
      ...{ id: 1_534_981_200 + this.pages.length, title, more, hidden: new Set<number>() },
      rows: rows.map((r) => r.map(cellOf)),
      size: { rows: rows.length + 20, columns: Math.max(width, 6) },
    };
    this.pages.push(page);
    return page;
  }
  /** Somebody types into a cell. */
  type(ref: string, value: Typed, page = this.pages[0]): void {
    const m = /^([A-Z]+)(\d+)$/.exec(ref);
    if (page === undefined || m === null) throw new Error(`no cell ${ref}`);
    this.#set(page, Number(m[2]) - 1, numberOf(m[1] ?? '') - 1, cellOf(value));
    this.file.rev += 1;
  }
  /** Somebody gives a cell more than its value: a note, a rule, a link. */
  gives(ref: string, has: JsonObject, page = this.pages[0]): void {
    const m = /^([A-Z]+)(\d+)$/.exec(ref);
    if (page === undefined || m === null) throw new Error(`no cell ${ref}`);
    this.#set(page, Number(m[2]) - 1, numberOf(m[1] ?? '') - 1, { has });
    this.file.rev += 1;
  }
  /** What a person sees typed there, as a formula or a value. */
  at(ref: string, page = this.pages[0]): Cell['v'] {
    const m = /^([A-Z]+)(\d+)$/.exec(ref);
    return page?.rows[Number(m?.[2]) - 1]?.[numberOf(m?.[1] ?? '') - 1]?.v ?? null;
  }
  column(name: string, page = this.pages[0]): Cell['v'][] {
    return (page?.rows ?? []).map((r) => r[numberOf(name) - 1]?.v ?? null);
  }
  /** Somebody puts empty rows in before this one. */
  insert(row: number, count: number, page = this.pages[0]): void {
    if (page !== undefined) this.#insert(page, row - 1, count, false);
    this.file.rev += 1;
  }
  remove(row: number, count: number, page = this.pages[0]): void {
    if (page !== undefined) this.#delete(page, row - 1, count);
    this.file.rev += 1;
  }

  #set(page: Page, row: number, column: number, cell: Partial<Cell>): void {
    while (page.rows.length <= row) page.rows.push([]);
    const cells = page.rows[row] ?? [];
    while (cells.length <= column) cells.push({ v: null });
    cells[column] = { ...(cells[column] ?? { v: null }), ...cell };
  }
  /** Formulas of all pages that read this one follow. */
  #follow(page: Page, row: (n: number, isRange: boolean) => number | null, end: (n: number) => number): void {
    for (const p of this.pages)
      for (const cells of p.rows)
        for (const c of cells) {
          if (!isFormula(c) || p !== page) continue;
          c.v = c.v.replace(REF, (...m: (string | undefined)[]) => {
            const [, a = '', from = '', b = '', top = '', x, to, y, bottom] = m;
            const first = row(Number(top) - 1, bottom !== undefined);
            if (bottom === undefined) return first === null ? '#REF!' : `${a}${from}${b}${first + 1}`;
            const last = end(Number(bottom) - 1);
            if (first === null || first > last) return '#REF!';
            return `${a}${from}${b}${first + 1}:${x ?? ''}${to ?? ''}${y ?? ''}${last + 1}`;
          });
        }
  }
  #insert(page: Page, at: number, count: number, isLikeBefore: boolean): void {
    while (page.rows.length < at) page.rows.push([]);
    const before = isLikeBefore ? (page.rows[at - 1] ?? []) : [];
    const fresh = Array.from({ length: count }, () =>
      before.map((c): Cell => ({ v: null, ...(c.as === undefined ? {} : { as: c.as }) })),
    );
    page.rows.splice(at, 0, ...fresh);
    page.size.rows += count;
    const move = (n: number): number => (n >= at ? n + count : n);
    this.#follow(page, move, move);
  }
  #delete(page: Page, at: number, count: number): void {
    page.rows.splice(at, count);
    page.size.rows -= count;
    const isGone = (n: number): boolean => n >= at && n < at + count;
    this.#follow(
      page,
      (n, isRange) => (isGone(n) ? (isRange ? at : null) : n >= at + count ? n - count : n),
      (n) => (isGone(n) ? at - 1 : n >= at + count ? n - count : n),
    );
  }

  #value(page: Page, row: number, column: number, deep = 0): string | number | boolean | null {
    const cell = page.rows[row]?.[column];
    if (!isFormula(cell) || deep > 50) return cell?.v ?? null;
    const { v } = cell;
    const of = (r: string | undefined, c: string | undefined): number => {
      const x = this.#value(page, Number(r) - 1, numberOf(c ?? '') - 1, deep + 1);
      return typeof x === 'number' ? x : 0;
    };
    const sum = /^=SUM\(\$?([A-Z]+)\$?(\d+):\$?([A-Z]+)\$?(\d+)\)$/.exec(v);
    if (sum !== null) {
      let all = 0;
      for (let r = Number(sum[2]); r <= Number(sum[4]); r++)
        for (let c = numberOf(sum[1] ?? ''); c <= numberOf(sum[3] ?? ''); c++)
          all += of(String(r), letters(c));
      return all;
    }
    const product = /^=\$?([A-Z]+)\$?(\d+)\*\$?([A-Z]+)\$?(\d+)$/.exec(v);
    if (product !== null) return of(product[2], product[1]) * of(product[4], product[3]);
    const balance = /^=\$?([A-Z]+)\$?(\d+)\+\$?([A-Z]+)\$?(\d+)$/.exec(v);
    if (balance !== null) return of(balance[2], balance[1]) + of(balance[4], balance[3]);
    return v === '=1+1' ? 2 : '#NAME?';
  }

  /** `ranges`: only these, as `'Data'!A2:C4`. Null: the service knows no such place. */
  told(ranges: readonly string[] = []): JsonObject | null {
    const wanted = ranges.map((r) => {
      const [, name = '', a = '', top, b = '', bottom] =
        /^'((?:[^']|'')+)'!([A-Z]+)(\d+):([A-Z]+)(\d+)$/.exec(r) ?? [];
      const page = this.pages.find((p) => p.title === name.replaceAll("''", "'"));
      return page === undefined || Number(bottom) > page.size.rows || numberOf(b) > page.size.columns
        ? null
        : { page, top: Number(top), bottom: Number(bottom), left: numberOf(a), right: numberOf(b) };
    });
    if (wanted.includes(null)) return null;
    if (wanted.length > 0)
      return {
        sheets: this.pages.flatMap((p) => {
          const own = wanted.filter((w) => w !== null && w.page === p);
          const properties = { sheetId: p.id, title: p.title };
          const data = own.map((w) => ({
            ...{ startRow: (w?.top ?? 1) - 1, startColumn: (w?.left ?? 1) - 1 },
            rowData: p.rows.slice((w?.top ?? 1) - 1, w?.bottom).map((cells, r) => ({
              values: cells
                .slice((w?.left ?? 1) - 1, w?.right)
                .map((c, k) => this.#cell(p, c, r + (w?.top ?? 1) - 1, k + (w?.left ?? 1) - 1)),
            })),
          }));
          return own.length === 0 ? [] : [{ properties, data }];
        }),
      };
    return {
      spreadsheetId: this.file.id,
      sheets: this.pages.map((p) => ({
        properties: {
          ...{ sheetId: p.id, title: p.title, index: this.pages.indexOf(p), sheetType: 'GRID' },
          gridProperties: { rowCount: p.size.rows, columnCount: p.size.columns },
        },
        ...p.more,
        data: [
          {
            rowData: p.rows.map((cells, r) => ({ values: cells.map((c, k) => this.#cell(p, c, r, k)) })),
            rowMetadata: Array.from({ length: p.size.rows }, (_, i) => ({
              pixelSize: 21,
              ...(p.hidden.has(i + 1) ? { hiddenByUser: true } : {}),
            })),
          },
        ],
      })),
    };
  }
  #cell(page: Page, c: Cell, row: number, column: number): JsonObject {
    if (c.v === null) return { ...c.has };
    const is = this.#value(page, row, column);
    const look = c.as === undefined ? {} : { effectiveFormat: { numberFormat: { ...c.as } } };
    return {
      userEnteredValue: isFormula(c) ? { formulaValue: c.v } : valued(c.v),
      effectiveValue: is === '#NAME?' ? { errorValue: { type: 'NAME', message: 'unknown' } } : valued(is),
      formattedValue: String(is),
      ...{ ...look, ...c.has },
    };
  }

  /** All of a batch, or nothing of it when one request is wrong. Its copy is thrown away then. */
  carryOut(requests: JsonObject[]): string | null {
    const before = structuredClone(this.pages);
    const undo = (why: string): string => {
      this.pages.splice(0, this.pages.length, ...before);
      return why;
    };
    for (const r of requests) {
      const why = this.#one(r);
      if (why !== null) return undo(why);
    }
    this.batches.push(requests);
    this.file.rev += 1;
    return null;
  }
  #one(r: JsonObject): string | null {
    const [[kind = '', given] = []] = Object.entries(r);
    const o = object(given);
    const range = object(o['range'] ?? o['start']);
    const page = this.pages.find((p) => p.id === (range['sheetId'] ?? 0));
    if (page === undefined) return `no grid with id: ${JSON.stringify(range['sheetId'])}`;
    switch (kind) {
      case 'updateCells': {
        const fields = JSON.stringify(o['fields'] ?? '')
          .replaceAll('"', '')
          .split(',');
        const [top, left] = [
          Number(range['rowIndex'] ?? range['startRowIndex'] ?? 0),
          Number(range['columnIndex'] ?? range['startColumnIndex'] ?? 0),
        ];
        for (const [i, row] of list(o['rows']).entries())
          for (const [k, cell] of list(row['values']).entries()) {
            if (top + i >= page.size.rows || left + k >= page.size.columns)
              return 'it is outside of the grid';
            if (fields.includes('userEnteredValue')) {
              const [[as, v] = ['', null]] = Object.entries(object(cell['userEnteredValue']));
              this.#set(page, top + i, left + k, { v: v as Cell['v'], isText: as === 'stringValue' });
            }
            const look = object(cell['userEnteredFormat'])['numberFormat'];
            if (fields.includes('userEnteredFormat.numberFormat') && isObject(look))
              this.#set(page, top + i, left + k, { as: look as unknown as Look });
          }
        return null;
      }
      case 'insertDimension': {
        const [from, to] = [Number(range['startIndex']), Number(range['endIndex'])];
        if (range['dimension'] !== 'ROWS' || !(to > from) || from > page.size.rows) return 'no such rows';
        this.#insert(page, from, to - from, o['inheritFromBefore'] === true);
        return null;
      }
      case 'deleteDimension':
        if (range['dimension'] !== 'ROWS') return 'no such rows';
        this.#delete(
          page,
          Number(range['startIndex']),
          Number(range['endIndex']) - Number(range['startIndex']),
        );
        return null;
      case 'sortRange': {
        const [top, bottom] = [Number(range['startRowIndex']), Number(range['endRowIndex'])];
        const specs = list(o['sortSpecs']).map((s) => ({
          ...{ by: Number(s['dimensionIndex']), sign: s['sortOrder'] === 'DESCENDING' ? -1 : 1 },
        }));
        const rows = page.rows.slice(top, bottom).map((cells, i) => ({
          ...{ cells, from: top + i + 1 },
          keys: specs.map(({ by }) => this.#value(page, top + i, by)),
        }));
        rows.sort((a, b) => {
          for (const [i, { sign }] of specs.entries()) {
            const [x, y] = [a.keys[i] ?? null, b.keys[i] ?? null];
            if (x === y) continue;
            if (x === null || y === null) return x === null ? 1 : -1;
            return x < y ? -sign : sign;
          }
          return 0;
        });
        // A formula of a row that moves goes on to read its own row.
        const moved = (c: Cell, from: number, to: number): Cell =>
          isFormula(c) ? { ...c, v: c.v.replaceAll(new RegExp(`(?<=[A-Z])${from}\\b`, 'g'), String(to)) } : c;
        page.rows.splice(
          ...([top, bottom - top] as const),
          ...rows.map(({ cells, from }, i) => cells.map((c) => moved(c, from, top + i + 1))),
        );
        return null;
      }
      default:
        return `Unknown name "${kind}"`;
    }
  }
}
const valued = (v: Cell['v']): JsonObject =>
  typeof v === 'number'
    ? { numberValue: v }
    : typeof v === 'boolean'
      ? { boolValue: v }
      : { stringValue: v ?? '' };

/** `a,b(c,d)`: only what is asked for is told, as the service does it. */
export function masked(value: Json | undefined, mask: Mask): Json | undefined {
  if (mask.size === 0 || value === undefined) return value;
  if (Array.isArray(value)) return value.map((v) => masked(v, mask) ?? {});
  if (!isObject(value)) return value;
  return Object.fromEntries(
    [...mask].flatMap(([name, inner]) => {
      const v = masked(value[name], inner);
      return v === undefined ? [] : [[name, v] as const];
    }),
  );
}
// eslint-disable-next-line @typescript-eslint/no-empty-object-type -- a type alias cannot name itself so
export interface Mask extends Map<string, Mask> {}
export function maskOf(text: string): Mask {
  let at = 0;
  const level = (): Mask => {
    const out: Mask = new Map<string, Mask>();
    for (;;) {
      const [name = ''] = /^[A-Za-z]+/.exec(text.slice(at)) ?? [];
      if (name === '') throw new Error(`no name of a field at ${at}`);
      at += name.length;
      let inner: Mask = new Map<string, Mask>();
      if (text[at] === '(') {
        at += 1;
        inner = level();
        if (text[at] !== ')') throw new Error(`it is not closed at ${at}`);
        at += 1;
      }
      out.set(name, inner);
      if (text[at] !== ',') return out;
      at += 1;
    }
  };
  const all = level();
  if (at !== text.length) throw new Error(`there is more behind the fields at ${at}`);
  return all;
}

const json = (body: JsonObject, status = 200): Answer => ({
  ...{ status, type: 'application/json', body: JSON.stringify(body) },
});
const READS = ['drive.readonly', 'spreadsheets.readonly', 'spreadsheets'];

/** Google Sheets, version 4, beside the Drive that holds the files. */
export class FakeGoogleSheets {
  readonly sheets: FakeSheet[] = [];
  readonly #drive: FakeGoogleDrive;
  /** An answer in the place of the usual one. `after` a batch was carried out, so that only its answer is lost. */
  instead: (r: Asked, when: 'before' | 'after') => Answer | null | Promise<Answer | null> = () => null;
  isOff = false;

  constructor(web: FixtureWeb, auth: FakeAuth, person: Person, drive: FakeGoogleDrive) {
    this.#drive = drive;
    web.set('sheets.googleapis.com/*', async (_, r) => {
      const own = await this.instead(r, 'before');
      if (own !== null) return own;
      const grant = auth.grantOf(r);
      if (grant === null) return json({ error: { code: 401, message: 'Invalid Credentials' } }, 401);
      if (this.isOff)
        return json(
          {
            error: {
              ...{ code: 403, status: 'PERMISSION_DENIED', message: 'Google Sheets API has not been used' },
              details: [{ reason: 'SERVICE_DISABLED' }],
            },
          },
          403,
        );
      const url = new URL(`https://${r.host}${r.path}`);
      const [, id = '', what] = /^\/v4\/spreadsheets\/([\w-]+)(:batchUpdate)?$/.exec(url.pathname) ?? [];
      const has = (names: string[]): boolean =>
        grant.scopes.some((s) => names.some((n) => s === `https://www.googleapis.com/auth/${n}`));
      if (!has(what === undefined ? READS : ['spreadsheets'])) return googleNo('insufficientPermissions');
      const sheet = this.sheets.find((s) => s.file.id === id);
      if (grant.person.id !== person.id || sheet === undefined || !drive.files.includes(sheet.file))
        return googleNo('notFound', 404);
      if (what === undefined) {
        if (r.method !== 'GET') return json({ error: { code: 405 } }, 405);
        const fields = url.searchParams.get('fields') ?? '';
        const isWhole = url.searchParams.get('includeGridData') === 'true' || fields.includes('data');
        const told = sheet.told(url.searchParams.getAll('ranges'));
        if (told === null) return googleNo('badRequest: Unable to parse range', 400);
        if (!isWhole) return json(told);
        try {
          return json(object(masked(told, maskOf(fields))));
        } catch (e) {
          return googleNo(`badRequest: ${String(e)}`, 400);
        }
      }
      if (r.method !== 'POST') return json({ error: { code: 405 } }, 405);
      const isReader =
        sheet.file.others.length > 0 &&
        sheet.file.owner.email !== person.email &&
        !sheet.file.others.some((o) => o.role === 'writer' && o.email === person.email);
      if (isReader) return googleNo('forbidden');
      const why = sheet.carryOut(list(object(JSON.parse(r.body))['requests']));
      if (why !== null) return json({ error: { code: 400, status: 'INVALID_ARGUMENT', message: why } }, 400);
      return (await this.instead(r, 'after')) ?? json({ spreadsheetId: id, replies: [{}] });
    });
  }

  /** A sheet that Sam owns, unless the file says otherwise. */
  add(f: Partial<Stored> & { id: string; name: string }): FakeSheet {
    const file = this.#drive.add({
      ...f,
      type: 'application/vnd.google-apps.spreadsheet',
      body: Buffer.alloc(0),
    });
    const sheet = new FakeSheet(file);
    this.sheets.push(sheet);
    return sheet;
  }
}
