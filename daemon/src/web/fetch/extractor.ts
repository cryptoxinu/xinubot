import { XinuError } from '../../errors.ts';
import type { ExtractAnswer, PageJob, Read, Unreadable } from './extract-job.ts';
import { PageProcess, type ReaderParts } from './page-process.ts';

/** Rule 21. */
const MOST_AT_ONCE = 2;
const IDLE_MS = 30_000;

const WHY: Readonly<Record<Unreadable, string>> = {
  broken: 'the page is built in a way that cannot be read',
  too_large: 'this page is too large to read',
  too_slow: 'this page takes too long to read',
  no_selector: 'this selector cannot be read',
  no_reader: 'the part that reads pages does not start on this Mac',
};
const unread = (why: Unreadable): XinuError =>
  new XinuError(why === 'no_reader' ? 'tool_failed' : 'unsupported', WHY[why]);

interface Waiting {
  /** The run that asked. */
  by: string;
  job: PageJob;
  bytes: Uint8Array;
  done: (a: ExtractAnswer) => void;
}

/**
 * Reads pages in programs of their own, two at most. They are there while there is work, and half a minute longer. Runs
 * take turns, so that the many slow pages of one do not hold up the others.
 */
export class Extractor {
  readonly #parts: ReaderParts;
  readonly #waiting: Waiting[] = [];
  readonly #free: PageProcess[] = [];
  readonly #all = new Set<PageProcess>();
  /** For each run that has a page here, when it had its last turn, counted in turns. */
  readonly #turns = new Map<string, number>();
  readonly #work = new Set<Promise<void>>();
  #turn = 0;
  #isStopped = false;
  #idle: { cancel(): void } | null = null;

  constructor(p: ReaderParts) {
    this.#parts = p;
  }

  get running(): number {
    return this.#all.size;
  }

  async read(by: string, job: PageJob, bytes: Uint8Array): Promise<Read> {
    this.#idle?.cancel();
    this.#idle = null;
    const { promise, resolve: done } = Promise.withResolvers<ExtractAnswer>();
    if (this.#isStopped) throw unread('no_reader');
    this.#waiting.push({ by, job, bytes, done });
    this.#next();
    const a = await promise;
    if ('failed' in a) throw unread(a.failed);
    return a.read;
  }

  async stop(): Promise<void> {
    this.#isStopped = true;
    for (const w of this.#waiting.splice(0)) w.done({ failed: 'no_reader' });
    await this.#rest();
    await Promise.all(this.#work);
  }

  /** Ends all of them. The next page starts one again. */
  async #rest(): Promise<void> {
    this.#idle?.cancel();
    this.#idle = null;
    this.#free.length = 0;
    await Promise.all([...this.#all].map((p) => this.#end(p)));
  }

  async #end(p: PageProcess): Promise<void> {
    await p.stop();
    this.#all.delete(p);
  }

  #next(): void {
    while (this.#waiting.length > 0 && this.#work.size < MOST_AT_ONCE) {
      const one = this.#take();
      const work = this.#one(one).then(() => {
        this.#work.delete(work);
        if (this.#waiting.length > 0) return this.#next();
        if (this.#work.size > 0) return;
        this.#turns.clear();
        if (!this.#isStopped && this.#all.size > 0)
          this.#idle = this.#parts.clock.setTimer(IDLE_MS, () => void this.#rest());
      });
      this.#work.add(work);
    }
  }

  /** The first page of the run whose last turn is longest ago. */
  #take(): Waiting {
    const last = (w: Waiting): number => this.#turns.get(w.by) ?? 0;
    const [first] = this.#waiting.toSorted((a, b) => last(a) - last(b)) as [Waiting];
    this.#waiting.splice(this.#waiting.indexOf(first), 1);
    this.#turns.set(first.by, ++this.#turn);
    return first;
  }

  async #one(w: Waiting, isAgain = false): Promise<void> {
    const { job, bytes, done } = w;
    let rested = isAgain ? undefined : this.#free.pop();
    // One that ended while it rested has nothing to do with this page.
    for (; rested?.isGone === true; rested = this.#free.pop()) await this.#end(rested);
    const reader = rested ?? (await this.#start());
    if (reader === null) return done({ failed: 'no_reader' });
    const a = await reader.read(job, bytes);
    if (!reader.isGone) this.#free.push(reader);
    else {
      await this.#end(reader);
      // Once more in a new one, when it was not this page that ended it: its keeper was lost, or it had read others and
      // died or spoke before it saw this one.
      const { why } = reader;
      const isOther = why === 'keeper' || (rested !== undefined && (why === null || why === 'stray'));
      if ('failed' in a && isOther && !isAgain && !this.#isStopped) return this.#one(w, true);
    }
    done(a);
  }

  async #start(): Promise<PageProcess | null> {
    const made = await PageProcess.start(this.#parts).catch(() => null);
    if (made === null) return null;
    if (this.#isStopped) {
      await made.stop();
      return null;
    }
    this.#all.add(made);
    return made;
  }
}
