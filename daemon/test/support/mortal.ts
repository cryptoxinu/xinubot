import type { SqlDriver } from '../../src/store/driver.ts';
import { openDatabase } from '../../src/store/driver-node-sqlite.ts';

/**
 * A database whose process dies at a chosen write. Counts what goes to it from the moment `armed` is set, the commits
 * too, and kills at `at`, such as `before 3` or `after 3`.
 */
export class Mortal {
  readonly #at: string;
  armed = false;
  writes = 0;

  constructor(at: string) {
    this.#at = at;
  }

  readonly open: typeof openDatabase = (path, o) => {
    const db: SqlDriver = openDatabase(path, o);
    return {
      ...db,
      transaction: (fn) => {
        const result = db.transaction(() => {
          const inner = fn();
          this.#count(() => undefined); // before COMMIT
          return inner;
        });
        this.#count(() => undefined); // after it
        return result;
      },
      prepare: (sql) => {
        const s = db.prepare(sql);
        return { ...s, run: (p) => this.#count(() => s.run(p)) };
      },
    };
  };

  #count<T>(fn: () => T): T {
    if (!this.armed) return fn();
    if (`before ${++this.writes}` === this.#at) die();
    const result = fn();
    if (`after ${this.writes}` === this.#at) die();
    return result;
  }
}

export const die = (): void => void process.kill(process.pid, 'SIGKILL');
