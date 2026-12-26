// The stand-in daemon of spike E14: a database with the settings of the real store, written to one numbered row at a time.
//   node writer.ts write <folder> <every ms>   waits for `good <device>` on standard input, then says `told <n>` after each commit
//   node writer.ts last <folder>               the highest row, and whether the file is sound
//   node writer.ts speed <folder> [full]       10,000 commits of one row and one of 10,000 rows; full: with fullfsync
import { existsSync, mkdirSync, rmSync, statSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import { performance } from 'node:perf_hooks';

const NAME = 'e14.db';
const say = (line: string): void => void writeSync(1, `${line}\n`);

/** Those of the real store that touch the disk. */
const SETTINGS = [
  'locking_mode = EXCLUSIVE',
  'journal_mode = WAL',
  'synchronous = FULL',
  'secure_delete = ON',
];

function open(folder: string, full = false): DatabaseSync {
  const db = new DatabaseSync(join(folder, NAME));
  for (const setting of [...SETTINGS, `fullfsync = ${full ? 'ON' : 'OFF'}`]) db.exec(`PRAGMA ${setting}`);
  db.exec('CREATE TABLE IF NOT EXISTS rows (n INTEGER PRIMARY KEY, body TEXT NOT NULL) STRICT');
  return db;
}
const BODY = 'canary-e14 '.repeat(40);

/** The helper names the device it has checked. A folder on any other one is refused, and so is a missing one: none is made. */
export function refusal(folder: string, word: string): string | null {
  const device = /^good (\d+)$/.exec(word)?.[1];
  if (device === undefined) return 'no word from the helper';
  if (!existsSync(folder)) return 'the folder is not there';
  return statSync(folder).dev === Number(device) ? null : 'the folder is not on the checked volume';
}

async function write(folder: string, everyMs: number): Promise<number> {
  const lines = createInterface({ input: process.stdin })[Symbol.asyncIterator]();
  const word = await lines.next();
  const no = refusal(folder, word.done === true ? '' : word.value);
  if (no !== null) {
    say(`refused: ${no}`);
    return 2;
  }
  let stop = false;
  void lines.next().then(() => (stop = true));
  try {
    const db = open(folder);
    const add = db.prepare('INSERT INTO rows (body) VALUES (?)');
    while (!stop) {
      say(`told ${add.run(BODY).lastInsertRowid}`);
      await new Promise((done) => setTimeout(done, everyMs));
    }
    db.close();
    say('closed');
    return 0;
  } catch (error) {
    const { code, errcode, message } = error as Error & { code?: string; errcode?: number };
    say(`failed ${code} ${errcode ?? ''} ${message}`);
    return 3;
  }
}

function last(folder: string): number {
  const db = open(folder);
  const { n } = db.prepare('SELECT max(n) AS n FROM rows').get() as { n: number | null };
  const { integrity_check: sound } = db.prepare('PRAGMA integrity_check').get() as {
    integrity_check: string;
  };
  db.close();
  say(`last ${n ?? 0} ${sound}`);
  return sound === 'ok' ? 0 : 1;
}

function speed(folder: string, full: boolean): number {
  const place = join(folder, 'speed');
  rmSync(place, { recursive: true, force: true });
  mkdirSync(place, { mode: 0o700 });
  const db = open(place, full);
  const add = db.prepare('INSERT INTO rows (body) VALUES (?)');
  const times = Array.from({ length: 10_000 }, () => {
    const from = performance.now();
    add.run(BODY);
    return performance.now() - from;
  }).sort((a, b) => a - b);
  const from = performance.now();
  db.exec('BEGIN');
  for (let i = 0; i < 10_000; i++) add.run(BODY);
  db.exec('COMMIT');
  const together = performance.now() - from;
  db.close();
  rmSync(place, { recursive: true });
  const at = (part: number): string => (times[Math.floor(times.length * part)] ?? 0).toFixed(3);
  say(
    JSON.stringify({ medianMs: at(0.5), p95Ms: at(0.95), p99Ms: at(0.99), togetherMs: together.toFixed(0) }),
  );
  return 0;
}

if (import.meta.main) {
  const [act, folder = '', more] = process.argv.slice(2);
  if (act === 'write') process.exit(await write(folder, Number(more ?? '2')));
  process.exit(act === 'last' ? last(folder) : act === 'speed' ? speed(folder, more === 'full') : 64);
}
