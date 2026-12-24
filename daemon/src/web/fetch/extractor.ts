import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { XinuError } from '../../errors.ts';
import type { Clock } from '../../ports.ts';
import type { ExtractAnswer, ExtractJob, Read } from './extract-job.ts';

/** Rule 21. */
const MEMORY_MB = 256;
const MOST_MS = 10_000;
const IDLE_MS = 30_000;

const unread = (): XinuError =>
  new XinuError('unsupported', 'the page is built in a way that cannot be read');

/** Beside the bundle it is a bundle of its own. */
function program(): string {
  const built = join(import.meta.dirname, 'extract-worker.mjs');
  return existsSync(built) ? built : join(import.meta.dirname, 'extract-worker.ts');
}

/** One worker that reads pages one by one. It is there while there is work, and half a minute longer. */
export class Extractor {
  readonly #clock: Clock;
  #worker: Worker | null = null;
  #idle: { cancel(): void } | null = null;
  #last: Promise<unknown> = Promise.resolve();
  #waiting = 0;
  #n = 0;

  constructor(clock: Clock) {
    this.#clock = clock;
  }

  get running(): boolean {
    return this.#worker !== null;
  }

  /** `bytes` are gone afterwards. */
  read(job: Omit<ExtractJob, 'id'>): Promise<Read> {
    this.#waiting += 1;
    this.#idle?.cancel();
    this.#idle = null;
    const mine = this.#last.then(() => this.#one({ ...job, id: ++this.#n }));
    this.#last = mine.then(
      () => undefined,
      () => undefined,
    );
    return mine.finally(() => {
      this.#waiting -= 1;
      if (this.#waiting === 0 && this.#worker !== null)
        this.#idle = this.#clock.setTimer(IDLE_MS, () => void this.stop());
    });
  }

  async stop(): Promise<void> {
    this.#idle?.cancel();
    this.#idle = null;
    const worker = this.#worker;
    this.#worker = null;
    await worker?.terminate();
  }

  #one(job: ExtractJob): Promise<Read> {
    const { promise, resolve, reject } = Promise.withResolvers<Read>();
    const worker = (this.#worker ??= new Worker(program(), {
      ...{ resourceLimits: { maxOldGenerationSizeMb: MEMORY_MB, maxYoungGenerationSizeMb: 32 } },
      // Nothing of the daemon's surroundings, and nothing that it says is ours.
      ...{ env: {}, stdin: false, stdout: true, stderr: true },
    }));
    worker.unref();
    const broken = (): void => {
      if (this.#worker === worker) this.#worker = null;
      void worker.terminate();
      reject(unread());
    };
    const timer = this.#clock.setTimer(MOST_MS, broken);
    const heard = (a: ExtractAnswer): void => {
      if (a.id !== job.id) return;
      if ('read' in a) resolve(a.read);
      else reject(unread());
    };
    worker.on('message', heard);
    worker.once('error', broken);
    worker.once('exit', broken);
    const { buffer } = job.bytes;
    worker.postMessage(
      job,
      buffer instanceof ArrayBuffer && buffer.byteLength === job.bytes.byteLength ? [buffer] : [],
    );
    return promise.finally(() => {
      timer.cancel();
      worker.off('message', heard);
      worker.off('error', broken);
      worker.off('exit', broken);
    });
  }
}
