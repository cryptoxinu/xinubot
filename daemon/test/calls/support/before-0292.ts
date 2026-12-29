import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { putMeta } from '../../../src/backup/claim.ts';
import { type Tx, openOf } from '../../../src/store/index.ts';

const FOLDER = join(import.meta.dirname, '../../../src/store/migrations');

/** The table of the calls with its indexes and its trigger, as 0110 made it and every home had it before 0292. */
export function callsOf0110(): string {
  const sql = readFileSync(join(FOLDER, '0110_calls.sql'), 'utf8');
  const [from, to] = [sql.indexOf('CREATE TABLE calls ('), sql.indexOf('CREATE TABLE call_callbacks (')];
  if (from < 0 || to < from) throw new Error('0110 is not the one that is known here');
  return sql.slice(from, to);
}

/** Takes 0292 back out of a home, so that it is one of before. A row that needs 0292 stops it. */
export function without0292(t: Tx): void {
  const { db } = openOf(t);
  const guard = db.prepare("SELECT sql FROM sqlite_schema WHERE name = 'meta_no_delete'").get()?.['sql'];
  if (typeof guard !== 'string') throw new Error('nothing keeps the list of the migrations');
  db.exec(`CREATE TEMP TABLE kept AS SELECT * FROM calls;
    DROP TABLE calls;
    ${callsOf0110()}
    INSERT INTO calls SELECT * FROM kept;
    DROP TABLE temp.kept;
    DROP TRIGGER meta_no_delete;`);
  putMeta(t, 'migration:292', null, 1);
  db.exec(guard);
}

interface CallOfBefore {
  thread: string;
  state: string;
  outcome: string | null;
  dialled: boolean;
}
/** One call with every column filled. `n` sets it apart from the others. */
export function putCall(db: DatabaseSync, n: number, o: CallOfBefore): void {
  const { sql, values } = callOf(n, o);
  db.prepare(sql).run(...values);
}
export function callOf(n: number, o: CallOfBefore): { sql: string; values: (string | number | null)[] } {
  const id = `act_${String(n).padStart(26, '0')}`;
  const row = {
    ...{ action_id: id, space: 'personal', bot: 'main', run_id: `run_${n}`, thread_id: o.thread },
    ...{ card_id: `crd_${n}`, state: o.state, epoch: 1, request: `{"n":${n}}`, sheet: '{"a":"ü"}' },
    ...{ authority: '{}', looked: '[]', signed_at: 5, dialling_at: o.dialled ? 6 : null },
    ...{ service_id: `s${n}`, reservation_id: `r${n}`, outcome: o.outcome, seconds: n, cost_micro: n * 7 },
    ...{
      look_ups: 2,
      look_ups_micro: 9,
      note: `It's "${n}"`,
      labels: '{}',
      created_at: n,
      updated_at: n + 1,
    },
  };
  const names = Object.keys(row);
  const sql = `INSERT INTO calls (${names.join(', ')}) VALUES (${names.map(() => '?').join(', ')})`;
  return { sql, values: Object.values(row) };
}
