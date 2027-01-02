// How a long value lies in a database: https://www.sqlite.org/fileformat2.html

const DATABASE = Buffer.from('SQLite format 3\0');
/** How the log of a database begins, for either order of the bytes in its sums. */
const LOGS: readonly number[] = [0x377f0682, 0x377f0683];
const LOG_HEAD = 32;
const FRAME_HEAD = 24;
/** Before the pages of the database itself, in the first one. */
const FILE_HEAD = 100;
/** The number of the next page, with which each page of a long value begins. */
const NEXT = 4;

/** The pages whose cells hold values, by their first byte. A page of a long value begins with a number, whose first byte is 0. */
const KINDS: Readonly<Record<number, { head: number; child: number; isTable: boolean }>> = {
  2: { head: 12, child: 4, isTable: false },
  10: { head: 8, child: 0, isTable: false },
  13: { head: 8, child: 0, isTable: true },
};

interface Piece {
  at: number;
  length: number;
}
/** Where the page of this number begins in the file. */
type Find = (page: number) => number | undefined;
interface Pages {
  size: number;
  /** What of a page is used. */
  used: number;
}

function numberAt(b: Buffer, at: number): { value: number; end: number } | null {
  let value = 0;
  for (let i = 0; i < 9; i++) {
    const byte = b[at + i];
    if (byte === undefined) return null;
    if (i === 8) return { value: value * 256 + byte, end: at + 9 };
    value = value * 128 + (byte & 127);
    if (byte < 128) return { value, end: at + i + 1 };
  }
  return null;
}

/** So much of a value stands in its cell; null when all of it does. */
function inCell({ used }: Pages, length: number, isTable: boolean): number | null {
  const most = isTable ? used - 35 : Math.floor(((used - 12) * 64) / 255) - 23;
  if (length <= most) return null;
  const least = Math.floor(((used - 12) * 32) / 255) - 23;
  const even = least + ((length - least) % (used - NEXT));
  return even <= most ? even : least;
}

/** The pieces of the value that begins here; null for a short one, and for one that is not whole. */
function piecesOf(b: Buffer, p: Pages, o: { at: number; end: number; isTable: boolean; find: Find }) {
  const length = numberAt(b, o.at);
  const row = length !== null && o.isTable ? numberAt(b, length.end) : length;
  if (length === null || row === null) return null;
  const first = inCell(p, length.value, o.isTable);
  if (first === null || row.end + first + NEXT > o.end) return null;
  const pieces: Piece[] = [{ at: row.end, length: first }];
  let next = b.readUInt32BE(row.end + first);
  for (let left = length.value - first; left > 0;) {
    const at = o.find(next);
    // A file that is no good database could lead round in a circle.
    if (at === undefined || pieces.length * p.size > b.length) return null;
    const piece = { at: at + NEXT, length: Math.min(left, p.used - NEXT) };
    pieces.push(piece);
    left -= piece.length;
    next = b.readUInt32BE(at);
  }
  return next === 0 ? pieces : null;
}

function* valuesOf(b: Buffer, p: Pages, page: { at: number; isFirst: boolean }, find: Find) {
  const head = page.at + (page.isFirst ? FILE_HEAD : 0);
  const kind = KINDS[b[head] ?? 0];
  if (kind === undefined) return;
  const end = page.at + p.size;
  const cells = head + kind.head;
  for (let i = 0; i < b.readUInt16BE(head + 3) && cells + 2 * i + 2 <= end; i++) {
    const at = page.at + b.readUInt16BE(cells + 2 * i) + kind.child;
    const pieces = piecesOf(b, p, { at, end, isTable: kind.isTable, find });
    if (pieces !== null) yield pieces;
  }
}

const isSize = (size: number): boolean => size >= 512 && size <= 65536 && Number.isInteger(Math.log2(size));

function* inDatabase(b: Buffer): Generator<Piece[]> {
  const said = b.length < FILE_HEAD ? 0 : b.readUInt16BE(16);
  const size = said === 1 ? 65536 : said;
  if (!isSize(size)) return;
  const p = { size, used: size - (b[20] ?? 0) };
  const find: Find = (n) => (n > 0 && n * size <= b.length ? (n - 1) * size : undefined);
  for (let at = 0; at + size <= b.length; at += size) yield* valuesOf(b, p, { at, isFirst: at === 0 }, find);
}

/** Each change with the pages as they are after it: those before it in the log count, unless the log began anew. */
function* inLog(b: Buffer): Generator<Piece[]> {
  const size = b.length < LOG_HEAD ? 0 : b.readUInt32BE(8);
  if (!isSize(size)) return;
  const p = { size, used: size };
  const pages = new Map<number, number>();
  let change: { at: number; isFirst: boolean }[] = [];
  let salt = b.subarray(16, 24);
  for (let frame = LOG_HEAD; frame + FRAME_HEAD + size <= b.length; frame += FRAME_HEAD + size) {
    const its = b.subarray(frame + 8, frame + 16);
    if (!its.equals(salt)) {
      pages.clear();
      change = [];
      salt = its;
    }
    const [number, at] = [b.readUInt32BE(frame), frame + FRAME_HEAD];
    pages.set(number, at);
    change.push({ at, isFirst: number === 1 });
    // The last page of a change says how large the database is now.
    if (b.readUInt32BE(frame + 4) === 0) continue;
    for (const page of change) yield* valuesOf(b, p, page, (n) => pages.get(n));
    change = [];
  }
}

/**
 * A value that is too long for its page goes on in others, so a word in it can be cut in two. Each such value is given
 * whole, and `rest` is the file without them. Nothing is left out: what belongs to no whole value stays in `rest`.
 */
export function longValuesIn(b: Buffer): { rest: Buffer; values: Buffer[] } {
  const isLog = b.length >= LOG_HEAD && LOGS.includes(b.readUInt32BE(0));
  const isDatabase = b.subarray(0, DATABASE.length).equals(DATABASE);
  const found = isLog ? [...inLog(b)] : isDatabase ? [...inDatabase(b)] : [];
  if (found.length === 0) return { rest: b, values: [] };
  const rest = Buffer.from(b);
  for (const { at, length } of found.flat()) rest.fill(0, at, at + length);
  const values = found.map((pieces) =>
    Buffer.concat(pieces.map(({ at, length }) => b.subarray(at, at + length))),
  );
  return { rest, values };
}
