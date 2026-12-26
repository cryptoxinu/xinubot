import type { Json, JsonObject } from '@xinu/proto';
import { open } from '../../src/documents/parse.ts';
import { type CellMade, letter, makeBook } from '../fixtures/workbooks/book.ts';
import type { FakeOneDrive, Stored } from './fake-cloud.ts';
import type { Answer, Asked } from './fixture-web.ts';

/** One cell: a value, or a formula without its `=`, and the code of its look. */
interface Cell {
  v: string | number | boolean | null;
  f?: string;
  z?: string;
}
interface NamedArea {
  name: string;
  /** From the row with the names on. */
  top: number;
  bottom: number;
  left: number;
  right: number;
  totals: number;
}
interface Page {
  name: string;
  /** By the number of the row and of the column, from 1. */
  rows: Cell[][];
  tables: NamedArea[];
  isProtected: boolean;
}
interface Area {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

const json = (body: JsonObject, status = 200): Answer => ({
  ...{ status, type: 'application/json', body: JSON.stringify(body) },
});
const no = (status: number, code: string): Answer => json({ error: { code, message: code } }, status);
const numberOf = (name: string): number => [...name].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0);
const REF = /(?<![A-Za-z])(\$?)([A-Z]{1,2})(\$?)(\d+)(?::(\$?)([A-Z]{1,2})(\$?)(\d+))?/g;
const DAY_1900 = 25_569;
const EMPTY: Cell = { v: null };

/** What Excel makes of a text that somebody types: most of what is sent to it is read so, too. */
function typed(value: Json): Partial<Cell> {
  if (typeof value !== 'string') return { v: value as Cell['v'] };
  if (value === '') return { v: null };
  if (value.startsWith("'")) return { v: value.slice(1) };
  if (value.startsWith('=')) return { v: null, f: value.slice(1) };
  if (/^-?\d+(?:\.\d+)?$/.test(value)) return { v: Number(value) };
  if (/^(?:true|false)$/i.test(value)) return { v: value.toLowerCase() === 'true' };
  const day = /^(?:January|February|March|April|May|June|July) \d{1,2}$|^\d{1,2}-\d{1,2}$/.test(value);
  return day
    ? { v: Math.round(Date.parse(`${value} 2026`) / 86_400_000) + DAY_1900, z: 'd-mmm' }
    : { v: value };
}

/** One workbook in the drive of an organisation. It works out sums and products and nothing else. */
export class FakeWorkbook {
  readonly file: Stored;
  pages: Page[] = [];
  /** Every request inside a batch that was carried out, as `POST /insert`. */
  readonly done: string[] = [];
  /** So many batches were taken. */
  batches = 0;
  readonly sessions = new Set<string>();
  /** The file gets what was changed only when `catchUp` is called, as the real one does after some seconds. */
  isLate = false;
  /** The names that it defines, as its file has them. */
  names?: string;
  #n = 0;

  private constructor(file: Stored) {
    this.file = file;
  }
  static async of(file: Stored): Promise<FakeWorkbook> {
    const own = new FakeWorkbook(file);
    const opened = await open(Buffer.from(file.body), file.name, { today: '2026-12-24' });
    if (!('book' in opened)) throw new Error('it is no workbook');
    const { book } = opened;
    for (const { name } of book.entries) {
      const sheet = await book.sheet(name);
      const page: Page = { name, rows: [], tables: [], isProtected: sheet?.facts.protected === true };
      const { grid } = sheet ?? {};
      if (grid?.used != null)
        grid.each(grid.used, (cell, row, column) => {
          const [digits, f, { code }] = [grid.digits(cell), grid.formulas.get(cell), grid.format(cell)];
          const is = grid.value(cell);
          const v = digits !== null ? Number(digits) : is.kind === 'bool' ? is.text === 'true' : is.text;
          own.#set(page, row, column, {
            v,
            ...(f === undefined ? {} : { f }),
            ...(code === 'General' ? {} : { z: code }),
          });
        });
      for (const t of book.tables)
        if (t.sheet === name) page.tables.push({ name: t.name, ...t.range, totals: t.totalsRows });
      own.pages.push(page);
    }
    return own;
  }

  #page(name = this.pages[0]?.name): Page {
    const page = this.pages.find((p) => p.name.toLowerCase() === name?.toLowerCase());
    if (page === undefined) throw new Error(`no sheet ${name ?? ''}`);
    return page;
  }
  #cell = (p: Page, row: number, column: number): Cell => p.rows[row]?.[column] ?? EMPTY;
  #set(p: Page, row: number, column: number, cell: Partial<Cell>): void {
    while (p.rows.length <= row) p.rows.push([]);
    const cells = p.rows[row] ?? [];
    while (cells.length <= column) cells.push({ v: null });
    const { z } = cells[column] ?? EMPTY;
    cells[column] = { v: null, ...(z === undefined ? {} : { z }), ...cell };
  }

  /** What stands in a cell, a formula with its `=`. */
  at(ref: string, sheet?: string): Cell['v'] {
    const { top, left } = areaOf(ref);
    const c = this.#cell(this.#page(sheet), top, left);
    return c.f === undefined ? c.v : `=${c.f}`;
  }
  lookAt(ref: string): string | undefined {
    const { top, left } = areaOf(ref);
    return this.#cell(this.#page(), top, left).z;
  }
  /** Somebody types into a cell, in Excel. */
  type(ref: string, value: Cell['v']): void {
    const { top, left } = areaOf(ref);
    this.#set(this.#page(), top, left, { v: value });
    this.#saved();
  }
  /** Somebody types a formula into a cell, without its `=`. */
  writes(ref: string, f: string): void {
    const { top, left } = areaOf(ref);
    this.#set(this.#page(), top, left, { v: null, f });
    this.#saved();
  }
  insert(row: number, count: number): void {
    this.#insert(this.#page(), row, count);
    this.#saved();
  }
  remove(row: number, count: number): void {
    this.#delete(this.#page(), row, count);
    this.#saved();
  }

  #insert(p: Page, at: number, count: number): void {
    while (p.rows.length < at) p.rows.push([]);
    const like = (p.rows[at - 1] ?? []).map(({ z }): Cell => ({
      v: null,
      ...(z === undefined ? {} : { z }),
    }));
    p.rows.splice(at, 0, ...Array.from({ length: count }, () => structuredClone(like)));
    const move = (n: number): number => (n >= at ? n + count : n);
    this.#follow(p, move, move);
    for (const t of p.tables) [t.top, t.bottom] = [move(t.top), move(t.bottom)];
  }
  #delete(p: Page, at: number, count: number): void {
    p.rows.splice(at, count);
    const isGone = (n: number): boolean => n >= at && n < at + count;
    const up = (n: number): number => (n >= at + count ? n - count : n);
    this.#follow(
      p,
      (n, isRange) => (isGone(n) ? (isRange ? at : null) : up(n)),
      (n) => (isGone(n) ? at - 1 : up(n)),
    );
    for (const t of p.tables) t.bottom = isGone(t.bottom) ? at - 1 : up(t.bottom);
  }
  /** Formulas that read this sheet follow, on the others those that name it. */
  #follow(page: Page, row: (n: number, isRange: boolean) => number | null, end: (n: number) => number): void {
    const named = new RegExp(`(?<=\\b${page.name}!)${REF.source}`, 'g');
    for (const p of this.pages)
      for (const cells of p.rows)
        for (const c of cells)
          if (c.f !== undefined)
            c.f = c.f.replace(p === page ? REF : named, (...m: (string | undefined)[]) => {
              const [, a = '', from = '', b = '', top = '', x, to, y, bottom] = m;
              const first = row(Number(top), bottom !== undefined);
              if (bottom === undefined) return first === null ? '#REF!' : `${a}${from}${b}${first}`;
              const last = end(Number(bottom));
              if (first === null || first > last) return '#REF!';
              return `${a}${from}${b}${first}:${x ?? ''}${to ?? ''}${y ?? ''}${last}`;
            });
  }

  #value(p: Page, row: number, column: number, deep = 0): Cell['v'] {
    const { v, f } = this.#cell(p, row, column);
    if (f === undefined) return v;
    if (deep > 50) return '#NUM!';
    const on = /^SUM\((\w+)!/.exec(f)?.[1];
    const of = (r: string | undefined, c: string | undefined): number => {
      const x = this.#value(on === undefined ? p : this.#page(on), Number(r), numberOf(c ?? ''), deep + 1);
      return typeof x === 'number' ? x : 0;
    };
    const sum = /^SUM\((?:\w+!)?\$?([A-Z]+)\$?(\d+):\$?([A-Z]+)\$?(\d+)\)$/.exec(f);
    if (sum !== null) {
      let all = 0;
      for (let r = Number(sum[2]); r <= Number(sum[4]); r++)
        for (let c = numberOf(sum[1] ?? ''); c <= numberOf(sum[3] ?? ''); c++)
          all += of(String(r), letter(c));
      return all;
    }
    const product = /^\$?([A-Z]+)\$?(\d+)\*\$?([A-Z]+)\$?(\d+)$/.exec(f);
    if (product !== null) return of(product[2], product[1]) * of(product[4], product[3]);
    return f === '1+1' ? 2 : '#NAME?';
  }

  #saved(): void {
    this.file.rev += 1;
    if (!this.isLate) this.catchUp();
  }
  /** What stands in the workbook goes into its file. */
  catchUp(): void {
    this.file.body = makeBook({
      ...(this.names === undefined ? {} : { names: this.names }),
      sheets: this.pages.map((p) => ({
        ...{ name: p.name, isProtected: p.isProtected },
        rows: p.rows.slice(1).map((cells, i) =>
          cells.slice(1).map((c, k): CellMade | null => {
            const v = this.#value(p, i + 1, k + 1);
            if (v === null && c.f === undefined) return null;
            return {
              ...(v === null ? {} : { v }),
              ...(c.f === undefined ? {} : { f: c.f }),
              ...(c.z === undefined ? {} : { z: c.z }),
            };
          }),
        ),
        tables: p.tables.map((t) => ({
          ...{ name: t.name, ref: `${letter(t.left)}${t.top}:${letter(t.right)}${t.bottom}` },
          ...(t.totals === 0 ? {} : { totals: t.totals }),
        })),
      })),
    });
  }

  begin(): string {
    const id = `session-${++this.#n}`;
    this.sessions.add(id);
    return id;
  }
  /** One request inside a workbook: `worksheets/{name}/range(address='A1:B2')/insert`. */
  one(method: string, path: string, body: JsonObject): Answer {
    const m = /^worksheets\/([^/]+)\/(.+)$/.exec(path);
    const page = this.pages.find((p) => p.name === m?.[1]);
    if (m === null || page === undefined) return no(404, 'ItemNotFound');
    const rows = /^tables\/([^/]+)\/rows\/add$/.exec(m[2] ?? '');
    if (rows !== null) return this.#add(page, rows[1] ?? '', body);
    const [, address, what = ''] = /^range\(address='([^']+)'\)(\/[a-z/]+)?$/.exec(m[2] ?? '') ?? [];
    if (address === undefined) return no(400, 'InvalidArgument');
    const a = areaOf(address);
    if (method === 'GET' && what === '') return this.#told(page, a);
    if (page.isProtected) return no(403, 'AccessDenied');
    const says = `${method} ${what === '' ? 'range' : what}`;
    if (method === 'PATCH' && what === '') {
      const [formulas, looks] = [gridOf(body['formulas']), gridOf(body['numberFormat'])];
      const fits = formulas.length === a.bottom - a.top + 1 && formulas[0]?.length === a.right - a.left + 1;
      if (!fits) return no(400, 'InvalidArgument');
      formulas.forEach((row, i) =>
        row.forEach((value, k) => {
          // Null leaves a cell as it is.
          if (value !== null) this.#set(page, a.top + i, a.left + k, typed(value));
          const z = looks[i]?.[k];
          if (typeof z === 'string')
            this.#set(page, a.top + i, a.left + k, { ...this.#cell(page, a.top + i, a.left + k), z });
        }),
      );
    } else if (says === 'POST /insert' && body['shift'] === 'Down')
      this.#insert(page, a.top, a.bottom - a.top + 1);
    else if (says === 'POST /delete' && body['shift'] === 'Up')
      this.#delete(page, a.top, a.bottom - a.top + 1);
    else if (says === 'POST /sort/apply') this.#sort(page, a, body);
    else return no(400, 'InvalidArgument');
    this.done.push(says);
    return json({});
  }
  #add(page: Page, name: string, body: JsonObject): Answer {
    const t = page.tables.find((x) => x.name === name);
    if (t === undefined || body['index'] !== null) return no(404, 'ItemNotFound');
    const values = gridOf(body['values']);
    if (values.some((row) => row.length !== t.right - t.left + 1)) return no(400, 'InvalidArgument');
    const at = t.bottom + 1 - t.totals;
    // Whatever stands below moves down, as when somebody types a row in.
    const own = (page.rows[at] ?? []).slice(t.left, t.right + 1);
    const isFree = own.every((c) => c.v === null && c.f === undefined);
    if (!isFree) this.#insert(page, at, values.length);
    values.forEach((row, i) =>
      row.forEach((value, k) => {
        const { z } = this.#cell(page, at - 1, t.left + k);
        this.#set(page, at + i, t.left + k, { ...(z === undefined ? {} : { z }), ...typed(value) });
      }),
    );
    if (isFree) t.bottom += values.length;
    this.done.push('POST rows/add');
    return json({}, 201);
  }
  #sort(page: Page, a: Area, body: JsonObject): void {
    const fields = body['fields'] as { key: number; ascending: boolean }[];
    const rows = Array.from({ length: a.bottom - a.top + 1 }, (_, i) => ({
      cells: page.rows[a.top + i] ?? [],
      keys: fields.map((f) => this.#value(page, a.top + i, a.left + f.key)),
      from: a.top + i,
    }));
    rows.sort((x, y) => {
      for (const [i, { ascending }] of fields.entries()) {
        const [p, q] = [x.keys[i] ?? null, y.keys[i] ?? null];
        if (p === q) continue;
        if (p === null || q === null) return p === null ? 1 : -1;
        return p < q === ascending ? -1 : 1;
      }
      return 0;
    });
    rows.forEach(({ cells, from }, i) => {
      const to = a.top + i;
      // A formula of a row that moves goes on to read its own row.
      page.rows[to] = cells.map((c) =>
        c.f === undefined
          ? c
          : { ...c, f: c.f.replaceAll(new RegExp(`(?<=[A-Z])${from}\\b`, 'g'), String(to)) },
      );
    });
  }
  #told(page: Page, a: Area): Answer {
    const all = (of: (row: number, column: number) => Json): Json =>
      Array.from({ length: a.bottom - a.top + 1 }, (_, i) =>
        Array.from({ length: a.right - a.left + 1 }, (_, k) => of(a.top + i, a.left + k)),
      );
    const value = (r: number, c: number): Json => this.#value(page, r, c) ?? '';
    return json({
      values: all(value),
      formulas: all((r, c) => {
        const { f } = this.#cell(page, r, c);
        return f === undefined ? value(r, c) : `=${f}`;
      }),
    });
  }
  /** A batch was carried out, or the part of it before the first no. */
  ended(): void {
    this.batches += 1;
    this.#saved();
  }
}
const gridOf = (v: Json | undefined): Json[][] => (Array.isArray(v) ? (v as Json[][]) : []);
function areaOf(address: string): Area {
  const [a = '', b = a] = address.split(':');
  const part = (text: string): { row: number; column: number } => {
    const m = /^([A-Z]*)(\d+)$/.exec(text);
    if (m === null) throw new Error(`no place ${address}`);
    return { row: Number(m[2]), column: numberOf(m[1] ?? '') };
  };
  const [from, to] = [part(a), part(b)];
  return { top: from.row, bottom: to.row, left: from.column, right: to.column };
}

/** Excel for the web beside the OneDrive that holds the files. Only the drive of an organisation has it. */
export class FakeExcel {
  readonly #open = new Map<string, FakeWorkbook>();
  /** A status in the place of doing one request of a batch, by its number from 1. */
  refuses: (n: number, says: string) => number | null = () => null;
  /** Runs when a batch has come in and nothing of it is done yet. */
  before: (w: FakeWorkbook) => void = () => undefined;
  /** An answer in the place of the one to a batch that was carried out. */
  after: () => Answer | null = () => null;
  /** So often rows were read inside of a workbook. */
  reads = 0;
  /** Sorts the other way round than it is told. */
  isUpsideDown = false;
  /** Takes a text for what it looks like, whatever stands in front of it. */
  isWrong = false;

  constructor(drive: FakeOneDrive) {
    drive.driveType = 'business';
    drive.workbooks = (f, path, r) => this.#answer(f, path, r);
    const add = drive.add.bind(drive);
    // A workbook is opened when somebody first asks for its inside, and reading it takes a moment.
    drive.add = (f): Stored => {
      const file = add(f);
      if (file.name.endsWith('.xlsx')) this.#opening.push(this.of(file));
      return file;
    };
  }
  readonly #opening: Promise<FakeWorkbook>[] = [];

  async of(file: Stored): Promise<FakeWorkbook> {
    const known = this.#open.get(file.id);
    if (known !== undefined) return known;
    const own = await FakeWorkbook.of(file);
    const same = this.#open.get(file.id) ?? own;
    this.#open.set(file.id, same);
    return same;
  }

  #answer(f: Stored, path: string, r: Asked): Answer | Promise<Answer> {
    return Promise.all(this.#opening).then(() => {
      const w = this.#open.get(f.id);
      if (w === undefined) return no(404, 'ItemNotFound');
      if (path === 'createSession') {
        if ((JSON.parse(r.body) as JsonObject)['persistChanges'] !== true) return no(400, 'InvalidArgument');
        return json({ id: w.begin(), persistChanges: true }, 201);
      }
      const session = String(r.headers['workbook-session-id'] ?? '');
      if (path === 'closeSession') {
        w.sessions.delete(session);
        return { status: 204, body: '' };
      }
      if (path === '$batch') return this.#batch(w, JSON.parse(r.body) as JsonObject);
      if (!w.sessions.has(session)) return no(400, 'InvalidSession');
      return w.one(r.method, path, r.body === '' ? {} : (JSON.parse(r.body) as JsonObject));
    });
  }
  /** Questions in one batch change nothing, so they are none of the batches that the tests count. */
  #read(w: FakeWorkbook, body: JsonObject): Answer {
    const requests = body['requests'] as { id: string; url: string; headers?: Record<string, string> }[];
    this.reads += 1;
    return json({
      responses: requests.map(({ id, url, headers }): JsonObject => {
        const path = /\/workbook\/([^?]+)/.exec(decodeURIComponent(url))?.[1] ?? '';
        const isOpen = w.sessions.has(headers?.['workbook-session-id'] ?? '');
        const { status = 200, body: said } = isOpen ? w.one('GET', path, {}) : no(400, 'InvalidSession');
        return { id, status, body: JSON.parse(String(said)) as JsonObject };
      }),
    });
  }
  #batch(w: FakeWorkbook, body: JsonObject): Answer {
    if ((body['requests'] as { method: string }[]).every((q) => q.method === 'GET'))
      return this.#read(w, body);
    this.before(w);
    const requests = body['requests'] as {
      id: string;
      method: string;
      url: string;
      body?: JsonObject;
      headers?: Record<string, string>;
      dependsOn?: string[];
    }[];
    if (requests.length > 20) return no(400, 'InvalidArgument');
    const said = new Map<string, number>();
    const responses = requests.map((q, i): JsonObject => {
      const path = /\/workbook\/(.+)$/.exec(decodeURIComponent(q.url))?.[1] ?? '';
      const isHeld = q.dependsOn?.some((id) => (said.get(id) ?? 500) >= 300) === true;
      const refused = this.refuses(i + 1, path);
      const told = JSON.stringify(q.body ?? {});
      const own = this.isUpsideDown
        ? told.replace(/"ascending":(true|false)/g, (_, is) => `"ascending":${String(is === 'false')}`)
        : told;
      const sent = (this.isWrong ? JSON.parse(own.replaceAll('"\'', '"')) : JSON.parse(own)) as JsonObject;
      const status = isHeld
        ? 424
        : (refused ??
          (w.sessions.has(q.headers?.['workbook-session-id'] ?? '')
            ? (w.one(q.method, path, sent).status ?? 200)
            : 400));
      said.set(q.id, status);
      return { id: q.id, status, body: {} };
    });
    if ([...said.values()].some((s) => s < 300)) w.ended();
    return this.after() ?? json({ responses });
  }
}
