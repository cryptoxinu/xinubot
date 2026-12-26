import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { type TestContext, test } from 'node:test';
import { serviceAt, startService } from '../support/counting-service.ts';
import { type Seen, check, run } from '../support/loop-crash.ts';
import { tempRoot } from '../support/temp-store.ts';

// The checker of the crash tests is itself checked here: it is given what a sound daemon left, with one thing taken out.

type Judge = (harm: { sql?: string[]; without?: string[] }) => void;

/** One daemon does all of its work; each judgement is over a copy of what it left. */
async function soundWork(t: TestContext): Promise<Judge> {
  const parent = dirname(tempRoot(t));
  const port = await startService(t);
  const root = join(parent, 'sound', 'data');
  mkdirSync(dirname(root), { recursive: true });
  const end = await run(root, [port, 'sound', String(Date.now())], null);
  assert.equal(end.code, 0, end.errors.slice(-2_000));
  const from = join(root, 'xinu.db');
  const whole = new DatabaseSync(from);
  whole.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  whole.close();
  const done = await serviceAt(port, 'sound').done();
  let n = 0;
  return ({ sql = [], without = [] }) => {
    const path = join(parent, `copy-${++n}.db`);
    copyFileSync(from, path);
    const db = new DatabaseSync(path);
    // The guards of the store would refuse the harm.
    for (const { name } of db.prepare("SELECT name FROM sqlite_schema WHERE type = 'trigger'").all())
      db.exec(`DROP TRIGGER "${String(name)}"`);
    for (const s of sql) assert.ok(Number(db.prepare(s).run().changes) > 0, s);
    const lost = db.prepare("DELETE FROM actions WHERE json_extract(target, '$.to') = ?");
    db.exec('PRAGMA foreign_keys = OFF');
    // One that the policy asked about a second time has an older row too.
    for (const text of without) assert.ok(Number(lost.run(text).changes) > 0, text);
    db.close();
    // With two kills a limit of the engine may have ended a run.
    const seen: Seen = {
      ...{ done: done.filter((d) => !without.includes(d.text)), said: end.said },
      ...{ canLook: true, kills: 2 },
    };
    check(path, seen);
  };
}

const runOf = (message: string): string =>
  `(SELECT run_id FROM messages WHERE role = 'owner' AND client_op_id = '${message}')`;
/** The run of this message was ended by the limit for one call that fails again and again. */
const cut = (message: string): string[] => [
  `UPDATE runs SET state = 'failed', state_reason = 'repeated_call' WHERE id = ${runOf(message)}`,
  `UPDATE events SET payload = json_set(payload, '$.reason', 'repeated_call')
     WHERE type = 'run.state' AND json_extract(payload, '$.runId') = ${runOf(message)}`,
];

test('crash.checker: a last answer that is missing or doubled is found, and so is a send that only another run may miss', async (t) => {
  const judge = await soundWork(t);
  judge({});
  for (const message of ['one', 'two', 'three'])
    assert.throws(
      () =>
        judge({
          sql: [
            `UPDATE messages SET blocks = '[]' WHERE role = 'bot' AND blocks LIKE '%All is done.%'
               AND run_id = ${runOf(message)}`,
          ],
        }),
      /last answers/,
      message,
    );
  // The answer of another run now stands under this one.
  assert.throws(
    () =>
      judge({
        sql: [
          `UPDATE messages SET run_id = ${runOf('one')} WHERE role = 'bot' AND blocks LIKE '%All is done.%'
             AND run_id = ${runOf('three')}`,
        ],
      }),
    /last answers/,
  );

  // What the run that was cut leaves out is excused, and nothing of any other.
  judge({ sql: cut('two'), without: ['two-e'] });
  assert.throws(() => judge({ sql: cut('two'), without: ['three-b'] }), /three-b/);
  assert.throws(() => judge({ without: ['two-e'] }), /two-e/);
});
