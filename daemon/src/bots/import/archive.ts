import { promisify } from 'node:util';
import { crc32, inflateRaw } from 'node:zlib';
import { XinuError } from '../../errors.ts';
import { foldedName } from '../home-paths.ts';
import { LIMITS, Room, closedBy, mostOf } from './sorting.ts';
import { type Entry, type SkipReason, type Source, Unread } from './types.ts';

const unpack = promisify<Uint8Array, { maxOutputLength: number }, Buffer>(inflateRaw);
const [LOCAL, RECORD, END] = [0x04034b50, 0x02014b50, 0x06054b50];
/** Beside an entry: when the file was written, in seconds. */
const UNIX_TIME = 0x5455;
/** The whole archive is held in memory while it is read, and nothing of it is unpacked to the disk. */
export const MAX_ARCHIVE = 100_000_000;
const MOST_ENTRIES = 0xffff;
/** The upper half of a file's mode, as Unix writes it into an archive. */
const [KIND, LINK, FOLDER, FILE] = [0xf000, 0xa000, 0x4000, 0x8000];

/** One entry, as the directory of the archive tells of it. */
export interface Packed {
  name: string;
  start: number;
  packed: number;
  size: number;
  crc: number;
  method: number;
  /** It is marked as a program. */
  runs: boolean;
  /** When the file was last written. */
  at?: number;
  fault?: { fault: SkipReason; note?: string };
}
const broken = (): never => {
  throw new XinuError('invalid_argument', 'this is no whole zip archive', {
    field: 'archive',
    reason: 'broken',
  });
};

/**
 * Lists a zip archive. An entry that is a link, leads out of the archive or comes twice is on the list and is never
 * read. What the directory says of a size is only a claim: what comes out is counted.
 */
export function openArchive(bytes: Buffer, name: string): Source {
  const all = entriesOf(bytes);
  const top = commonTop(all);
  const room = new Room();
  const seen = new Set<string>();
  const byPath = new Map<string, Packed>();
  const folders = new Map<string, Entry>();
  const entries: Entry[] = [];
  for (const e of all) {
    const path = isSound(e.name) ? e.name.slice(top.length) : shown(e.name);
    if (path === '' || (path.endsWith('/') && e.fault === undefined)) continue;
    const fault = e.fault ?? faultOf(path, seen);
    seen.add(foldedName(path));
    // Below a folder that nobody looks into stands one line for all of it.
    const closed = fault === undefined ? closedFolder(path) : null;
    if (closed !== null) {
      if (!folders.has(closed.path)) folders.set(closed.path, room.put(closed.path, 0, closed.why));
      continue;
    }
    const entry = room.put(path, e.size, fault ?? closedBy(path, false) ?? undefined, e.at);
    if (fault === undefined) byPath.set(path, e);
    entries.push(entry);
  }
  return {
    name: top === '' ? name : top.slice(0, -1),
    entries: [...entries, ...folders.values()],
    async read(path) {
      const e = byPath.get(path);
      if (e === undefined) throw new Unread('unreadable', 'it is not in the archive');
      // The room for all files was counted by what each one says of itself, so none may hold more than that.
      return bytesOf(bytes, e, Math.min(mostOf(path), e.size));
    },
  };
}

function faultOf(path: string, seen: ReadonlySet<string>): Packed['fault'] {
  if (!isSound(path)) return { fault: 'invalid', note: 'its path leads out of the archive' };
  if (seen.has(foldedName(path))) return { fault: 'invalid', note: 'its name is there twice' };
  if (path.split('/').length > LIMITS.levels + 1) return { fault: 'over_limit' };
  return undefined;
}
function closedFolder(path: string): { path: string; why: { fault: SkipReason; note?: string } } | null {
  const parts = path.split('/');
  for (let n = 1; n < parts.length; n++) {
    const folder = parts.slice(0, n).join('/');
    const why = closedBy(folder, true);
    if (why !== null) return { path: `${folder}/`, why };
  }
  return null;
}
const isSound = (path: string): boolean =>
  !/^(?:\/|[a-z]:)|\\|\0/i.test(path) && !path.split('/').some((p) => p === '..' || p === '.');
/** A path that nobody follows, for the list. */
const shown = (path: string): string => path.replaceAll('\0', '').slice(0, 400);

/** The one folder that holds everything, as a Mac packs it. */
function commonTop(all: readonly Packed[]): string {
  const sound = all.filter((e) => isSound(e.name) && !e.name.startsWith('__MACOSX/'));
  const top = /^[^/]+\//.exec(sound[0]?.name ?? '')?.[0] ?? '';
  return top !== '' && sound.every((e) => e.name.startsWith(top)) ? top : '';
}

export function entriesOf(bytes: Buffer): Packed[] {
  let end = bytes.length - 22;
  while (end >= 0 && end >= bytes.length - 22 - 0xffff && bytes.readUInt32LE(end) !== END) end--;
  if (end < 0 || bytes.readUInt32LE(end) !== END) return broken();
  const count = bytes.readUInt16LE(end + 10);
  if (count === MOST_ENTRIES) return broken();
  const all: Packed[] = [];
  let at = bytes.readUInt32LE(end + 16);
  for (let n = 0; n < count; n++) {
    if (at + 46 > end || bytes.readUInt32LE(at) !== RECORD) return broken();
    const [length, extra, comment] = [28, 30, 32].map((o) => bytes.readUInt16LE(at + o)) as [
      number,
      number,
      number,
    ];
    const mode = bytes.readUInt32LE(at + 38) >>> 16;
    const name = bytes.toString('utf8', at + 46, at + 46 + length).normalize('NFC');
    const kind = mode & KIND;
    const from = at + 46 + length;
    const written =
      momentIn(bytes.subarray(from, from + extra)) ??
      momentOf(bytes.readUInt16LE(at + 12), bytes.readUInt16LE(at + 14));
    const fault = ((): Packed['fault'] => {
      if (kind === LINK) return { fault: 'link' };
      if (kind !== 0 && kind !== FILE && kind !== FOLDER)
        return { fault: 'unreadable', note: 'no plain file' };
      if ((bytes.readUInt16LE(at + 8) & 1) !== 0) return { fault: 'unreadable', note: 'it is locked' };
      return undefined;
    })();
    all.push({
      ...{ name, method: bytes.readUInt16LE(at + 10), crc: bytes.readUInt32LE(at + 16) },
      ...{ packed: bytes.readUInt32LE(at + 20), size: bytes.readUInt32LE(at + 24) },
      ...{ start: bytes.readUInt32LE(at + 42), runs: (mode & 0o100) !== 0 },
      ...(fault === undefined ? {} : { fault }),
      ...(written === null ? {} : { at: written }),
    });
    at += 46 + length + extra + comment;
  }
  return all;
}

/** The moment as Unix writes it beside an entry, or null. */
function momentIn(extra: Buffer): number | null {
  for (let at = 0; at + 4 <= extra.length; at += 4 + extra.readUInt16LE(at + 2)) {
    const isWhole = extra.readUInt16LE(at + 2) >= 5 && at + 9 <= extra.length;
    if (extra.readUInt16LE(at) === UNIX_TIME && isWhole && ((extra[at + 4] ?? 0) & 1) !== 0)
      return extra.readInt32LE(at + 5) * 1_000;
  }
  return null;
}
/**
 * The day and the time as every archive has them, in steps of two seconds and on the clock of whoever packed it. That
 * clock is not known, so it is taken for the one of the world: it is only held against another archive.
 */
function momentOf(time: number, day: number): number | null {
  const [year, month, date] = [1980 + (day >>> 9), (day >>> 5) & 15, day & 31];
  if (month === 0 || date === 0) return null;
  return Date.UTC(year, month - 1, date, time >>> 11, (time >>> 5) & 63, (time & 31) * 2);
}

/** What one entry holds, counted while it is unpacked and held against its sum. */
export async function bytesOf(bytes: Buffer, e: Packed, most: number): Promise<Uint8Array> {
  const { start, packed, method } = e;
  if (start + 30 > bytes.length || bytes.readUInt32LE(start) !== LOCAL)
    throw new Unread('unreadable', 'it is not where the archive says');
  const from = start + 30 + bytes.readUInt16LE(start + 26) + bytes.readUInt16LE(start + 28);
  const raw = bytes.subarray(from, from + packed);
  if (raw.length < packed) throw new Unread('unreadable', 'it is cut off');
  if (method !== 0 && method !== 8) throw new Unread('unsupported_format', 'it is packed in an unknown way');
  const out = method === 0 ? raw : await inflated(raw, most);
  if (out.length > most) throw new Unread('too_large', 'it is larger than it says');
  if (crc32(out) !== e.crc) throw new Unread('unreadable', 'it is not whole');
  return out;
}
async function inflated(raw: Uint8Array, most: number): Promise<Uint8Array> {
  try {
    return await unpack(raw, { maxOutputLength: Math.max(most, 1) });
  } catch (e) {
    if ((e as { code?: unknown }).code === 'ERR_BUFFER_TOO_LARGE')
      throw new Unread('too_large', 'it is larger than it says');
    throw new Unread('unreadable', 'it cannot be unpacked');
  }
}
