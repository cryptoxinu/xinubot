import { appendFile, mkdir, rename, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { Reader } from '../engine/rows.ts';
import type { Row } from '../store/index.ts';
import type { Parts } from './parts.ts';

const DAY = 24 * 60 * 60_000;
/** Diagnostics are kept so long (R-274). */
const KEPT_MS = 7 * DAY;
const MOST_LINES = 1000;
const MOST_AT_ONCE = 500;

const LINES = `SELECT o.id, o.bot, o.automation, o.due_at, o.started_at, o.ended_at, o.state, o.reason, o.run_id,
    (SELECT ifnull(sum(u.cost_micro), 0) FROM usage u JOIN runs r ON r.id = u.run_id WHERE r.root_id = o.run_id) AS cost
  FROM occurrences o`;

/**
 * What became of each firing, for somebody who reads files: times, the result, the reason, the run and its cost, and no
 * text. The rows are the truth: a line that a stop has swallowed is there again after the next night.
 */
export class RunLog {
  readonly #p: Pick<Parts, 'store' | 'clock'>;
  readonly #folder: string;
  #since: { at: number; id: string } | null = null;
  #open = true;
  #writing: Promise<unknown> = Promise.resolve();

  constructor(p: Pick<Parts, 'store' | 'clock'>, folder: string) {
    this.#p = p;
    this.#folder = folder;
  }

  open(): void {
    this.#open = true;
  }
  /** Settles when nothing is written any more. */
  async close(): Promise<void> {
    this.#open = false;
    await this.#writing;
  }
  /** Adds those that have ended since the last call. */
  more(): Promise<void> {
    return this.#write(() => this.#more());
  }
  /** Once a day: each file anew from the rows, with the newest thousand of the last week. */
  renew(): Promise<void> {
    return this.#write(() => this.#renew());
  }
  #write(fn: () => Promise<void>): Promise<void> {
    if (!this.#open) return Promise.resolve();
    const work = fn();
    this.#writing = Promise.allSettled([this.#writing, work]);
    return work;
  }

  async #more(): Promise<void> {
    const since = (this.#since ??= { at: this.#p.clock.now(), id: '' });
    const rows = this.#read((r) =>
      r
        .prepare(
          `${LINES} WHERE o.ended_at >= ?1 AND (o.ended_at > ?1 OR o.id > ?2) ORDER BY o.ended_at, o.id LIMIT ${MOST_AT_ONCE}`,
        )
        .all([since.at, since.id]),
    );
    const last = rows.at(-1);
    if (last === undefined) return;
    this.#since = { at: Number(last['ended_at']), id: String(last['id']) };
    for (const [path, lines] of Map.groupBy(rows, (row) => this.#pathOf(row))) {
      await mkdir(dirname(path), { recursive: true, mode: 0o700 });
      await appendFile(path, lines.map(lineOf).join(''), { mode: 0o600 });
    }
  }

  async #renew(): Promise<void> {
    const from = this.#p.clock.now() - KEPT_MS;
    const all = this.#read((r) =>
      r.prepare('SELECT DISTINCT bot, automation FROM occurrences WHERE ended_at IS NOT NULL').all([]),
    );
    for (const { bot, automation } of all) {
      const rows = this.#read((r) =>
        r
          .prepare(
            `${LINES} WHERE o.bot = ? AND o.automation = ? AND o.ended_at >= ? ORDER BY o.ended_at DESC, o.id DESC LIMIT ${MOST_LINES}`,
          )
          .all([bot ?? null, automation ?? null, from]),
      );
      const path = this.#pathOf({ bot: bot ?? null, automation: automation ?? null });
      if (rows.length === 0 && !(await isThere(path))) continue;
      await mkdir(dirname(path), { recursive: true, mode: 0o700 });
      await writeFile(`${path}.new`, rows.reverse().map(lineOf).join(''), { mode: 0o600 });
      await rename(`${path}.new`, path);
    }
  }

  readonly #read = <T>(fn: (r: Reader) => T): T => this.#p.store().readTx(fn);
  readonly #pathOf = (row: Row): string =>
    join(this.#folder, String(row['bot']), `${String(row['automation'])}.jsonl`);
}

const isThere = (path: string): Promise<boolean> =>
  stat(path).then(
    () => true,
    () => false,
  );
const time = (v: Row[string]): string | undefined =>
  typeof v === 'number' ? new Date(v).toISOString() : undefined;
const lineOf = (r: Row): string =>
  `${JSON.stringify({
    ...{ id: r['id'], due: time(r['due_at'] ?? null), started: time(r['started_at'] ?? null) },
    ...{ ended: time(r['ended_at'] ?? null), result: r['state'], reason: r['reason'] ?? undefined },
    ...{ run: r['run_id'] ?? undefined, costMicro: r['cost'] },
  })}\n`;
