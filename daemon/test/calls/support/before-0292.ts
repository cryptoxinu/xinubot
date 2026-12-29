import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const FOLDER = join(import.meta.dirname, '../../../src/store/migrations');

/** The table of the calls with its indexes and its trigger, as 0110 made it and every home had it before 0292. */
export function callsOf0110(): string {
  const sql = readFileSync(join(FOLDER, '0110_calls.sql'), 'utf8');
  const [from, to] = [sql.indexOf('CREATE TABLE calls ('), sql.indexOf('CREATE TABLE call_callbacks (')];
  if (from < 0 || to < from) throw new Error('0110 is not the one that is known here');
  return sql.slice(from, to);
}

/** Takes 0292 back out of a home, so that it is one of before. A row that needs 0292 stops it. */
export function without0292(database: string): void {
  const db = new DatabaseSync(database, { timeout: 5_000 });
  try {
    db.exec(`BEGIN IMMEDIATE;
      CREATE TEMP TABLE kept AS SELECT * FROM calls;
      DROP TABLE calls;
      ${callsOf0110()}
      INSERT INTO calls SELECT * FROM kept;
      DROP TABLE temp.kept;
      DELETE FROM meta WHERE key = 'migration:292';
      UPDATE meta SET value = (SELECT max(CAST(substr(key, 11) AS INTEGER)) FROM meta WHERE key LIKE 'migration:%')
      WHERE key = 'schema_version';
      COMMIT`);
  } finally {
    db.close();
  }
}

/** One call with every column filled. `n` sets it apart from the others. */
export function putCall(
  db: DatabaseSync,
  n: number,
  o: { thread: string; state: string; outcome: string | null; dialled: boolean },
): string {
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
  db.prepare(`INSERT INTO calls (${names.join(', ')}) VALUES (${names.map(() => '?').join(', ')})`).run(
    ...Object.values(row),
  );
  return id;
}
