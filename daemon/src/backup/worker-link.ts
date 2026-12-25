import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { XinuError } from '../errors.ts';
import { trouble } from './destination.ts';
import type { Order, Outcome, WorkArgs, WorkName, WorkResult } from './work.ts';

/** The bundler puts it beside the daemon. */
const BUNDLED = join(import.meta.dirname, 'backup-worker.mjs');
const PROGRAM = existsSync(BUNDLED) ? BUNDLED : join(import.meta.dirname, 'worker.ts');

/** The thread of one run. It starts with the first order and lives until `end`, so that an idle daemon has none. */
export class WorkerLink {
  readonly #waiting = new Map<number, { resolve(v: unknown): void; reject(e: Error): void }>();
  #worker: Worker | null = null;
  #next = 1;
  #ended = false;

  do<N extends WorkName>(name: N, args: WorkArgs<N>): Promise<WorkResult<N>> {
    if (this.#ended) return Promise.reject(trouble('stopped'));
    const worker = (this.#worker ??= this.#start());
    const order: Order = { id: this.#next++, name, args };
    return new Promise((resolve, reject) => {
      this.#waiting.set(order.id, { resolve, reject });
      worker.postMessage(order);
    });
  }

  /** Stops what is under way at once; its promise fails with `stopped`. Afterwards nothing of it touches a file. */
  async end(): Promise<void> {
    this.#ended = true;
    this.#fail(trouble('stopped'));
    await this.#worker?.terminate();
  }

  #start(): Worker {
    // Nothing of what this process was given goes along, and no output but through the answers.
    const worker = new Worker(PROGRAM, { env: {}, argv: [], execArgv: [], stdout: true, stderr: true });
    worker.on('message', (outcome: Outcome) => {
      const w = this.#waiting.get(outcome.id);
      this.#waiting.delete(outcome.id);
      if ('value' in outcome) return w?.resolve(outcome.value);
      const { code = 'tool_failed', message, details } = outcome.error;
      w?.reject(
        new XinuError(
          code,
          outcome.error.code === undefined ? `it failed with ${message}` : message,
          details,
        ),
      );
    });
    worker.on('error', () => this.#fail(new XinuError('tool_failed', 'the thread of the backup failed')));
    worker.on('exit', () => this.#fail(new XinuError('tool_failed', 'the thread of the backup ended')));
    return worker;
  }

  #fail(e: Error): void {
    for (const w of this.#waiting.values()) w.reject(e);
    this.#waiting.clear();
  }
}
