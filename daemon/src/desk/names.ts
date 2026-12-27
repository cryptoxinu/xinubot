import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { VmFileWhole } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { Store } from '../store/index.ts';

/** Beside the files on their way, so a purge searches it with them. */
export const NAMES = 'names.json';

/** A run that holds the bot's own Mac, and by which lease. */
export interface Holder {
  runId: string;
  space: string;
  lease: string;
}
export interface Named {
  name: string;
  bytes: number;
}

/** What a run had of a file, measured by us and never by the guest. The same bytes again are that content again. */
interface Content extends VmFileWhole {
  by: string;
}
interface Entry {
  /** Whose it is. After a run of a private thread was inside that run stands here too: it may have written into it. */
  by: string[];
  known?: Content;
}
interface Kept {
  /** The last run that took the Mac and is counted here, by its number in `mac_holds`. */
  seq: number;
  names: Map<string, Entry>;
}
/** Whether the holder may have a file: by its name, or only if its bytes are still these. */
export type May = 'yes' | 'no' | { onlyIf: string };

const NOTHING: Kept = { seq: 0, names: new Map() };

/**
 * Which runs a name in `~/Xinu` belongs to. The guest cannot say, and the folder outlives each run, so it is kept here. A
 * name alone proves nothing of what is in the file: once a run of a thread for one device has held the Mac, each file there
 * counts as that run's too, until its bytes are shown to be the same as before (R-127). In doubt it is shown to nobody.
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

  /** Those of these files that the holder may see. One that it may have only with the bytes of before has their number. */
  async seen(who: Holder, files: readonly Named[]): Promise<Set<string>> {
    const there = new Set(files.map((f) => f.name));
    if (this.#before?.lease !== who.lease) this.#before = { lease: who.lease, names: there };
    // One that went and came again is a new one.
    else this.#before.names = this.#before.names.intersection(there);
    const { names: before } = this.#before;
    const { seq, names } = await this.#caughtUp(who);
    const now = new Map([...names].filter(([name]) => there.has(name)));
    for (const name of there) if (!now.has(name) && !before.has(name)) now.set(name, { by: [who.runId] });
    await this.#write({ seq, names: now });
    return this.#store().readTx((r) => {
      const may = mayOf(r, who);
      const isSeen = ({ name, bytes }: Named): boolean => {
        const entry = now.get(name);
        if (entry === undefined) return false;
        return entry.by.every(may) || (entry.known?.bytes === bytes && may(entry.known.by));
      };
      return new Set(files.filter(isSeen).map((f) => f.name));
    });
  }
  /** Of a name that `seen` has just given. */
  async may(who: Holder, name: string): Promise<May> {
    const entry = (await this.#caughtUp(who)).names.get(name);
    if (entry === undefined) return 'no';
    return this.#store().readTx((r) => {
      const may = mayOf(r, who);
      if (entry.by.every(may)) return 'yes';
      return entry.known !== undefined && may(entry.known.by) ? { onlyIf: entry.known.sha256 } : 'no';
    });
  }

  /** This run has laid a file down there. */
  async laid(who: Holder, name: string, whole: VmFileWhole): Promise<void> {
    await this.#change(who, name, () => ({ by: [who.runId], known: { by: who.runId, ...whole } }));
  }
  /** This run has got it, and these are its bytes. */
  async got(who: Holder, name: string, whole: VmFileWhole): Promise<void> {
    await this.#change(who, name, (was) => {
      const { known } = was;
      // The same as before, so nobody has written into it. While a private run is inside it may still do so.
      if (known?.sha256 === whole.sha256)
        return {
          by: this.#isPrivate([who.runId]).length === 0 ? [known.by] : unique([known.by, who.runId]),
          known,
        };
      return { by: was.by, known: { by: who.runId, ...whole } };
    });
  }
  /** Its bytes are others than before, and nobody can say by whom: the run that asked may not have them. */
  async changed(who: Holder, name: string): Promise<void> {
    await this.#change(who, name, ({ by }) => ({ by }));
  }

  async #change(who: Holder, name: string, to: (was: Entry) => Entry): Promise<void> {
    const { seq, names } = await this.#caughtUp(who);
    await this.#write({
      seq,
      names: new Map([...names, [name, to(names.get(name) ?? { by: [who.runId] })]]),
    });
  }

  /** With everybody who has held the Mac since the last look. */
  async #caughtUp(who: Holder): Promise<Kept> {
    const kept = await this.#read();
    const resource = `vm:${who.space}`;
    const { seq, isOther, since } = this.#store().readTx((r) => {
      const last = r.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'mac_holds'").get();
      const holds = r
        .prepare('SELECT seq, run_id FROM mac_holds WHERE resource = ? ORDER BY seq')
        .all([resource]);
      return {
        seq: Number(last?.['seq'] ?? 0),
        // What was counted has gone from the table. If it is there, or its numbers are lower, this is another database.
        isOther: holds.some((h) => Number(h['seq']) <= kept.seq),
        since: holds.map((h) => String(h['run_id'] ?? '')),
      };
    });
    if (isOther || seq < kept.seq) return { seq, names: new Map() };
    const doubts = this.#isPrivate(unique([...since, who.runId]));
    if (doubts.length === 0) return { seq, names: kept.names };
    const names = new Map([...kept.names].map(([n, e]) => [n, { ...e, by: unique([...e.by, ...doubts]) }]));
    return { seq, names };
  }
  /** Those of these runs that were not in a thread that everybody may see. One that is gone may have been. */
  #isPrivate(runs: readonly string[]): string[] {
    return this.#store().readTx((r) => {
      const open = r.prepare(
        'SELECT 1 AS n FROM runs o JOIN threads t ON t.id = o.thread_id WHERE o.id = ? AND t.private_to IS NULL',
      );
      return runs.filter((id) => open.get([id]) === undefined);
    });
  }

  async #read(): Promise<Kept> {
    try {
      return keptIn(JSON.parse(await readFile(join(this.#folder(), NAMES), 'utf8')));
    } catch {
      // There is none, or half of one. Then nobody knows of any file whose it is.
      return NOTHING;
    }
  }
  /** First the file, then the table: after a crash in between nothing is known any more, and nothing is shown. */
  async #write({ seq, names }: Kept): Promise<void> {
    const folder = this.#folder();
    await mkdir(folder, { recursive: true, mode: 0o700 });
    const path = join(folder, NAMES);
    await writeFile(`${path}.part`, JSON.stringify({ seq, names: [...names] }), { mode: 0o600 });
    await rename(`${path}.part`, path);
    this.#store().tx((t) => void t.prepare('DELETE FROM mac_holds WHERE seq <= ?').run([seq]));
  }
}

/** Itself, and each run of the same space whose thread this one's thread may see. */
function mayOf(r: Reader, who: Holder): (runId: string) => boolean {
  const open = r.prepare(
    `SELECT 1 AS n FROM runs o JOIN threads t ON t.id = o.thread_id
     WHERE o.id = ?1 AND o.space = ?2 AND (t.private_to IS NULL OR t.private_to =
       (SELECT m.private_to FROM runs me JOIN threads m ON m.id = me.thread_id WHERE me.id = ?3))`,
  );
  return (id) => id === who.runId || open.get([id, who.space, who.runId]) !== undefined;
}

const unique = (all: readonly string[]): string[] => [...new Set(all)];

const isText = (x: unknown): x is string => typeof x === 'string';
const isObject = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null;
const isContent = (x: unknown): x is Content =>
  isObject(x) && isText(x['by']) && isText(x['sha256']) && Number.isSafeInteger(x['bytes']);
const isNamed = (x: unknown): x is [string, Entry] => {
  if (!Array.isArray(x) || x.length !== 2 || !isText(x[0])) return false;
  const entry: unknown = x[1];
  if (!isObject(entry) || !Array.isArray(entry['by']) || entry['by'].length === 0) return false;
  return entry['by'].every(isText) && (entry['known'] === undefined || isContent(entry['known']));
};
/** Ours, but a file on a disk all the same. One of an earlier build knew names alone, which prove nothing. */
function keptIn(x: unknown): Kept {
  if (!isObject(x) || !Number.isSafeInteger(x['seq']) || !Array.isArray(x['names']))
    throw new XinuError('tool_failed', 'this is no list of names');
  return { seq: Number(x['seq']), names: new Map(x['names'].filter(isNamed)) };
}
