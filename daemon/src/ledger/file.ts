import { createHash } from 'node:crypto';
import {
  closeSync,
  existsSync,
  fsyncSync,
  ftruncateSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname } from 'node:path';
import type { Proof } from '@xinu/proto';
import type { PurgeLine } from '../backup/retention.ts';
import { diskError } from '../errors.ts';
import {
  type LedgerEntry,
  type LedgerKind,
  type LedgerLine,
  entryOf,
  idOf,
  nameOf,
  readLine,
} from './entries.ts';

/** What stands before the first line. */
const NONE = '0'.repeat(64);
/** Refuses what could not be read again: it would leave a file that every later start calls broken. */
function rawOf(n: number, prev: string, { entry, proof }: NewLine): string {
  const raw = JSON.stringify({ n, prev, ...entry, ...(proof === undefined ? {} : { proof }) });
  if (readLine(raw) === null) throw new Error(`a line of the kind ${entry.kind} lacks what it needs`);
  return raw;
}
const hashOf = (line: string): string => createHash('sha256').update(line).digest('hex');

/** `torn`: the last line was cut off by a crash, and is dropped. `broken`: something in the middle is not as written. */
export type FileState = 'missing' | 'ok' | 'torn' | 'broken';

interface Place {
  n: number;
  from: number;
  length: number;
  kind: LedgerKind;
  id: string;
  at: number;
  keep?: true;
}
export type NewLine = { entry: LedgerEntry; proof?: Proof };
/** `n`: the number it had. */
export type OldLine = NewLine & { n?: number };

/**
 * The ledger on the disk, one JSON object a line. Lines are only added, each with one write and a sync, so that whoever
 * is told of a number finds that line after any crash. In memory stands where each line lies, and none of the lines.
 *
 * Numbers rise, and one is never given twice, also when the file had to be made again: a set of the backup says by its
 * number which purges it knows, and may not come to know one by a line moving down.
 */
export class LedgerFile {
  readonly #path: string;
  #places: Place[] = [];
  #names = new Map<string, number>();
  #revoked = new Set<string>();
  #size = 0;
  #last = NONE;
  /** New lines come after this one, whether or not it is here. */
  #floor = 0;

  constructor(path: string) {
    this.#path = path;
  }

  startAfter(n: number): void {
    this.#floor = Math.max(this.#floor, n);
  }

  /** Reads the file. Of one that is broken it takes the lines before the first wrong one. */
  open(): FileState {
    this.#forget();
    if (!existsSync(this.#path)) return 'missing';
    const bytes = readFileSync(this.#path);
    let from = 0;
    while (from < bytes.length) {
      const end = bytes.indexOf(10, from);
      if (end < 0) {
        this.#cut();
        return 'torn';
      }
      const raw = bytes.toString('utf8', from, end);
      const line = readLine(raw);
      if (line === null || line.n <= this.head() || line.prev !== this.#last) return 'broken';
      this.#took(line, raw, from, end + 1 - from);
      from = end + 1;
    }
    return 'ok';
  }
  #forget(): void {
    this.#places = [];
    this.#names = new Map();
    this.#revoked = new Set();
    [this.#size, this.#last] = [0, NONE];
  }
  #cut(): void {
    const fd = openSync(this.#path, 'r+');
    try {
      ftruncateSync(fd, this.#size);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  }
  #took(line: LedgerLine, raw: string, from: number, length: number): void {
    const { kind, at, n } = line;
    const keep = line.kind === 'purge' && line.keepOldSets ? { keep: true as const } : {};
    this.#places.push({ n, from, length, kind, id: idOf(line), at, ...keep });
    this.#names.set(nameOf(line), n);
    if (kind === 'device') {
      // Whichever way it ended, it has ended: a plain line says no more than this one.
      this.#names.set(`device ${line.deviceId}`, n);
      for (const id of [line.deviceId, ...line.keyIds]) this.#revoked.add(id);
    }
    if (kind === 'key') this.#revoked.add(line.keyId);
    this.#size = from + length;
    this.#last = hashOf(raw);
  }

  static fits(line: NewLine): boolean {
    try {
      return rawOf(1, NONE, line) !== '';
    } catch {
      return false;
    }
  }

  /** Every line of a file that is broken which can still be read, wherever it stands. */
  static salvage(path: string): OldLine[] {
    if (!existsSync(path)) return [];
    return readFileSync(path, 'utf8')
      .split('\n')
      .flatMap((raw) => {
        const line = readLine(raw);
        return line === null ? [] : [{ n: line.n, ...entryOf(line) }];
      });
  }

  /** The number of the newest line; 0: there is none. */
  head(): number {
    return this.#places.at(-1)?.n ?? 0;
  }
  /** The number of the line that says the same; null: none does. */
  find(e: LedgerEntry): number | null {
    return this.#names.get(nameOf(e)) ?? null;
  }
  numberOf(kind: Exclude<LedgerKind, 'host_approval' | 'stopped'>, id: string): number | null {
    return this.#names.get(`${kind} ${id}`) ?? null;
  }
  /** Whether a line names this device, or this key as one that ended. */
  names(id: string): boolean {
    return this.#revoked.has(id);
  }
  /** In order, from memory alone. */
  purges(): PurgeLine[] {
    return this.#places.flatMap(({ n, kind, id, at, keep }) =>
      kind === 'purge' ? [{ n, id, at, ...(keep === undefined ? {} : { keep }) }] : [],
    );
  }

  /** The first place whose number is above this one. */
  #above(n: number): number {
    let [low, high] = [0, this.#places.length];
    while (low < high) {
      const middle = (low + high) >> 1;
      if ((this.#places[middle]?.n ?? 0) > n) high = middle;
      else low = middle + 1;
    }
    return low;
  }

  /** The lines after one up to another, read one by one. */
  *lines(after = 0, upTo = this.head(), kinds?: ReadonlySet<LedgerKind>): Generator<LedgerLine> {
    let fd: number | null = null;
    try {
      for (let i = this.#above(after); i < this.#places.length; i++) {
        const place = this.#places[i];
        if (place === undefined || place.n > upTo) return;
        if (kinds?.has(place.kind) === false) continue;
        fd ??= openSync(this.#path, 'r');
        const bytes = Buffer.alloc(place.length - 1);
        readSync(fd, bytes, 0, bytes.length, place.from);
        const line = readLine(bytes.toString('utf8'));
        if (line?.n !== place.n) throw new Error(`line ${place.n} of the ledger is not what was read before`);
        yield line;
      }
    } finally {
      if (fd !== null) closeSync(fd);
    }
  }
  line(n: number): LedgerLine | null {
    const [line] = this.lines(n - 1, n);
    return line ?? null;
  }
  /** All of it as it stands on the disk. */
  text(): string {
    return this.#size === 0 ? '' : readFileSync(this.#path).toString('utf8', 0, this.#size);
  }

  /** It is on the disk when this returns. */
  add(added: NewLine): number {
    const n = Math.max(this.head(), this.#floor) + 1;
    const raw = rawOf(n, this.#last, added);
    const fresh = !existsSync(this.#path);
    if (fresh) mkdirSync(dirname(this.#path), { recursive: true, mode: 0o700 });
    const fd = openSync(this.#path, 'a', 0o600);
    try {
      writeFileSync(fd, `${raw}\n`);
      fsyncSync(fd);
    } catch (e) {
      // A half line would break the chain for the next one.
      ftruncateSync(fd, this.#size);
      throw diskError(e);
    } finally {
      closeSync(fd);
    }
    if (fresh) syncFolder(dirname(this.#path));
    this.#took({ n, prev: this.#last, ...added.entry }, raw, this.#size, Buffer.byteLength(raw) + 1);
    return n;
  }

  /**
   * Writes the file anew, whole or not at all, with a chain of its own. A line keeps its number where that still rises;
   * one without comes after all that ever were.
   */
  rewrite(lines: Iterable<OldLine>): void {
    const part = `${this.#path}.part`;
    rmSync(part, { force: true });
    const { text } = rewriteLedger(lines, this.#floor);
    mkdirSync(dirname(this.#path), { recursive: true, mode: 0o700 });
    try {
      writeFileSync(part, text, { mode: 0o600, flush: true });
    } catch (e) {
      rmSync(part, { force: true });
      throw diskError(e);
    }
    renameSync(part, this.#path);
    syncFolder(dirname(this.#path));
    if (this.open() !== 'ok') throw new Error('the ledger could not be written');
  }
}

/** Rebuild the chain in memory, also for sealed copies that must never be written in plain text. */
export function rewriteLedger(lines: Iterable<OldLine>, floor: number): { text: string; head: number } {
  const names = new Set<string>();
  const once = [...lines].filter(({ entry }) => {
    const known = names.has(nameOf(entry));
    names.add(nameOf(entry));
    return !known;
  });
  const [numbered, others] = [once.filter((l) => l.n !== undefined), once.filter((l) => l.n === undefined)];
  numbered.sort((a, b) => (a.n ?? 0) - (b.n ?? 0));
  let [prev, last] = [NONE, 0];
  const raws: string[] = [];
  const put = (n: number, line: OldLine): void => {
    const raw = rawOf(n, prev, line);
    raws.push(`${raw}\n`);
    [prev, last] = [hashOf(raw), n];
  };
  for (const l of numbered)
    if ((l.n ?? 0) > last) put(l.n ?? 0, l);
    else others.push(l);
  last = Math.max(last, floor);
  for (const l of others) put(last + 1, l);
  return { text: raws.join(''), head: last };
}

function syncFolder(path: string): void {
  const fd = openSync(path, 'r');
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}
