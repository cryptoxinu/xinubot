import { closeSync, fstatSync, ftruncateSync, openSync, readSync, renameSync, writeSync } from 'node:fs';
import { XinuError } from '../../errors.ts';
import type { Clock } from '../../ports.ts';

/** `machine`: the bot's own Mac. `machine_shell`: one job in the account for work there. */
export type EgressClient =
  'chrome' | 'child' | 'runtime' | 'container' | 'machine' | 'machine_shell' | 'fetch';

/** Who asks for a connection. It holds no path and no query. */
export interface Asker {
  client: EgressClient;
  credentialId: string;
  runId?: string;
  /** The row of the reviewed file that the address was made from. */
  source?: string;
}
export interface Attempt extends Asker {
  host: string;
  port: number;
  address?: string;
}
export interface Traffic {
  bytesIn: number;
  bytesOut: number;
}
/** The line of a connection that is open. Its numbers are filled in when it ends. */
export interface OpenLine {
  end(t: Traffic): void;
}

const DAY = 24 * 60 * 60_000;
const KEPT_MS = 7 * DAY;
const KEPT_BYTES = 100 * 1000 ** 2;
/** Cut to this at once, so that a full log is not cut again at each line. */
const CUT_TO = 0.8;
const CHUNK = 1 << 16;
/** Room for the three numbers of a line, each with 15 digits. */
const NUMBERS = 45;
/** A name of a host has at most 255 signs, but a refused one can be anything. */
const HOST_CHARS = 255;

/**
 * `logs/egress.jsonl`: one line for each attempt to leave this Mac (rule 35). The line of a connection is written, with
 * room for its numbers, before the connection is made: one that cannot be written down is not made.
 */
export class EgressLog {
  readonly #path: string;
  readonly #clock: Clock;
  readonly #room: () => void;
  readonly #keptBytes: number;
  #fd: number | null = null;
  #size = 0;
  /** What was cut off the front since the start. The place of an open line is counted from there. */
  #cut = 0;

  /** `room` throws when the logs have used up their part of the disk. */
  constructor(o: { path: string; clock: Clock; room: () => void; keptBytes?: number }) {
    this.#path = o.path;
    this.#clock = o.clock;
    this.#room = o.room;
    this.#keptBytes = o.keptBytes ?? KEPT_BYTES;
  }

  refuse(a: Attempt, reason: string): void {
    this.#append(this.#line(a, { decision: 'refuse', reason }, { bytesIn: 0, bytesOut: 0, ms: 0 }));
  }

  /** Throws `tool_failed` or `disk_low` when the line cannot be written. */
  open(a: Attempt): OpenLine {
    const began = this.#clock.elapsed();
    const at = this.#clock.now();
    const line = (t: Traffic & { ms: number }): string => this.#line(a, { decision: 'allow' }, t, at);
    const first = line({ bytesIn: 0, bytesOut: 0, ms: 0 });
    const length = Buffer.byteLength(first) + NUMBERS;
    const place = this.#append(first.padEnd(first.length + NUMBERS));
    let ended = false;
    return {
      end: (t) => {
        if (ended) return;
        ended = true;
        const text = line({ ...t, ms: Math.round(this.#clock.elapsed() - began) });
        const offset = place - this.#cut;
        // Its line can be gone when the connection was open for longer than lines are kept.
        if (this.#fd === null || offset < 0 || Buffer.byteLength(text) > length) return;
        writeSync(
          this.#fd,
          Buffer.from(text.padEnd(text.length + length - Buffer.byteLength(text))),
          0,
          length,
          offset,
        );
      },
    };
  }

  #line(
    a: Attempt,
    d: { decision: 'allow' | 'refuse'; reason?: string },
    t: Traffic & { ms: number },
    at = this.#clock.now(),
  ): string {
    const { client, credentialId, runId, source, port, address } = a;
    return JSON.stringify({
      ...{ at, client, credentialId, runId, source, host: a.host.slice(0, HOST_CHARS), port, address },
      ...{ ...d, bytesIn: t.bytesIn, bytesOut: t.bytesOut, ms: t.ms },
    });
  }

  /** Gives the place of the line, counted from the start of this process. */
  #append(line: string): number {
    this.#room();
    try {
      this.#opened();
      if (this.#size >= this.#keptBytes) this.prune();
      // Another file than before when it was cut.
      const fd = this.#opened();
      const place = this.#size;
      const bytes = Buffer.from(`${line}\n`);
      if (writeSync(fd, bytes, 0, bytes.length, place) !== bytes.length) {
        ftruncateSync(fd, place);
        throw new Error('the line was cut');
      }
      this.#size += bytes.length;
      return place + this.#cut;
    } catch {
      throw new XinuError('tool_failed', 'the log of connections cannot be written, so none is made');
    }
  }

  #opened(): number {
    if (this.#fd === null) {
      this.#fd = openFile(this.#path);
      this.#size = fstatSync(this.#fd).size;
    }
    return this.#fd;
  }

  /** Drops the lines that are too old, and the oldest when there are too many. */
  prune(): void {
    const fd = this.#opened();
    const oldest = this.#clock.now() - KEPT_MS;
    const most = this.#size >= this.#keptBytes ? this.#keptBytes * CUT_TO : this.#size;
    let from = 0;
    for (const { offset, text } of linesOf(fd, this.#size)) {
      from = offset;
      if (this.#size - offset <= most && atOf(text) >= oldest) break;
      from = offset + Buffer.byteLength(text) + 1;
    }
    if (from === 0) return;
    const next = `${this.#path}.new`;
    const out = openFile(next);
    ftruncateSync(out);
    const chunk = Buffer.alloc(CHUNK);
    let written = 0;
    for (let at = from; at < this.#size;) {
      const n = readSync(fd, chunk, 0, CHUNK, at);
      if (n === 0) break;
      writeSync(out, chunk, 0, n, written);
      at += n;
      written += n;
    }
    renameSync(next, this.#path);
    closeSync(fd);
    this.#fd = out;
    this.#size = written;
    this.#cut += from;
  }

  close(): void {
    if (this.#fd !== null) closeSync(this.#fd);
    this.#fd = null;
  }
}

const openFile = (path: string): number => {
  // `r+` does not make a file, and `a+` cannot write in the middle of one.
  try {
    return openSync(path, 'wx+', 0o600);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    return openSync(path, 'r+');
  }
};

function* linesOf(fd: number, size: number): Generator<{ offset: number; text: string }> {
  const chunk = Buffer.alloc(CHUNK);
  let rest = Buffer.alloc(0);
  let offset = 0;
  for (let at = 0; at < size;) {
    const n = readSync(fd, chunk, 0, CHUNK, at);
    if (n === 0) return;
    at += n;
    rest = Buffer.concat([rest, chunk.subarray(0, n)]);
    for (let end = rest.indexOf(10); end !== -1; end = rest.indexOf(10)) {
      yield { offset, text: rest.toString('utf8', 0, end) };
      offset += end + 1;
      rest = rest.subarray(end + 1);
    }
  }
}
/** A line that cannot be read counts as old. */
function atOf(line: string): number {
  try {
    return Number((JSON.parse(line) as { at?: unknown }).at) || 0;
  } catch {
    return 0;
  }
}
