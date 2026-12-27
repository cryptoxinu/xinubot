import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Store } from '../store/index.ts';

/** Beside the files on their way, so a purge searches it with them. */
export const NAMES = 'names.json';

/** A run that holds the bot's own Mac, and by which lease. */
export interface Holder {
  runId: string;
  space: string;
  lease: string;
}

/**
 * Which run a name in `~/Xinu` belongs to. The guest cannot say, and the folder outlives each run, so it is kept here. A name
 * of which nobody knows whose it is is shown to nobody: it may come from a thread for one device (R-127).
 */
export class Names {
  readonly #store: () => Store;
  readonly #folder: () => string;
  /** What lay there when the present holder looked first. What comes later is its own, as nobody else is inside. */
  #before: { lease: string; names: Set<string> } | null = null;

  constructor(p: { store: () => Store; folder: () => string }) {
    this.#store = p.store;
    this.#folder = p.folder;
  }

  /** Those of these names that the holder may see. */
  async seen(who: Holder, names: readonly string[]): Promise<Set<string>> {
    const there = new Set(names);
    if (this.#before?.lease !== who.lease) this.#before = { lease: who.lease, names: there };
    // One that went and came again is a new one.
    else this.#before.names = this.#before.names.intersection(there);
    const { names: before } = this.#before;
    const was = await this.#read();
    const now = new Map([...was].filter(([name]) => there.has(name)));
    for (const name of names) if (!now.has(name) && !before.has(name)) now.set(name, who.runId);
    if (JSON.stringify([...was]) !== JSON.stringify([...now])) await this.#write(now);
    const may = this.#mayShow(who, new Set(now.values()));
    return new Set([...now].filter(([, runId]) => may.has(runId)).map(([name]) => name));
  }
  /** This run has laid a file down there. */
  async laid(who: Holder, name: string): Promise<void> {
    await this.#write((await this.#read()).set(name, who.runId));
  }

  /** Itself, and each run of the same space whose thread this one's thread may see. */
  #mayShow(who: Holder, runs: ReadonlySet<string>): Set<string> {
    return this.#store().readTx((r) => {
      const open = r.prepare(
        `SELECT 1 AS n FROM runs o JOIN threads t ON t.id = o.thread_id
         WHERE o.id = ?1 AND o.space = ?2 AND (t.private_to IS NULL OR t.private_to =
           (SELECT m.private_to FROM runs me JOIN threads m ON m.id = me.thread_id WHERE me.id = ?3))`,
      );
      return new Set(
        [...runs].filter((id) => id === who.runId || open.get([id, who.space, who.runId]) !== undefined),
      );
    });
  }

  async #read(): Promise<Map<string, string>> {
    try {
      const kept: unknown = JSON.parse(await readFile(join(this.#folder(), NAMES), 'utf8'));
      return new Map(Array.isArray(kept) ? kept.filter(isPair) : []);
    } catch {
      // There is none, or half of one. Then each run sees its own alone.
      return new Map();
    }
  }
  async #write(names: ReadonlyMap<string, string>): Promise<void> {
    const folder = this.#folder();
    await mkdir(folder, { recursive: true, mode: 0o700 });
    const path = join(folder, NAMES);
    await writeFile(`${path}.part`, JSON.stringify([...names]), { mode: 0o600 });
    await rename(`${path}.part`, path);
  }
}

const isPair = (x: unknown): x is [string, string] =>
  Array.isArray(x) && x.length === 2 && x.every((s) => typeof s === 'string');
