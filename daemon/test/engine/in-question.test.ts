import assert from 'node:assert/strict';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { test } from 'node:test';
import { Strangers, inQuestion } from '../../src/engine/in-question.ts';
import { runsOf } from '../../src/gateway/devices.ts';
import { heardStranger } from '../../src/runtime/input.ts';
import type { Tx } from '../../src/store/index.ts';
import { shippedMigrations } from '../../src/store/migrate.ts';

// The rule itself, with a time for each row, so that what happens in one moment is as clear as what lies days apart.

const LABELS = '{"spaces":[],"private":false,"untrusted":false,"privateSources":[]}';
const id = (kind: string, name: string): string => `${kind}_${name.toUpperCase().padStart(26, '0')}`;

function rows() {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: false });
  for (const m of shippedMigrations()) db.exec(m.sql);
  const asked: string[] = [];
  const r = {
    prepare(sql: string) {
      asked.push(sql);
      const s = db.prepare(sql);
      return {
        get: (p: SQLInputValue[] = []) => s.get(...p),
        all: (p: SQLInputValue[] = []) => s.all(...p),
        run: (p: SQLInputValue[] = []) => s.run(...p),
      };
    },
  } as unknown as Tx;
  const add = (table: string, row: Record<string, SQLInputValue>): void => {
    const names = Object.keys(row);
    db.prepare(`INSERT INTO ${table} (${names.join()}) VALUES (${names.map(() => '?').join()})`).run(
      ...Object.values(row),
    );
  };
  let n = 0;
  const x = {
    ...{ db, r, asked },
    device: (name: string, letInBy: string | null = null) =>
      add('devices', {
        ...{ id: id('dev', name), name, kind: 'phone', host_installed: 0, state: 'enrolled', sign_pub: name },
        ...{ sign_key_id: name, namespaces: '[]', capabilities: '[]', last_seen_at: 0, created_at: 0 },
        ...(letInBy === null ? {} : { let_in_by: letInBy }),
      }),
    talk: (name: string) =>
      add('threads', {
        ...{ id: id('thr', name), bot: 'primary', space: 'personal', title: '', session_no: 1 },
        ...{ labels: LABELS, taint_sources: '[]', created_at: 0 },
      }),
    /** `isOwn`: handed on to another bot, as a work of its own. */
    run(name: string, talk: string, at: number, parent?: string, isOwn = false): string {
      const up =
        parent === undefined ? undefined : db.prepare('SELECT root_id FROM runs WHERE id = ?').get(parent);
      add('runs', {
        ...{
          id: id('run', name),
          root_id: isOwn ? id('run', name) : String(up?.['root_id'] ?? id('run', name)),
          parent_id: parent ?? null,
        },
        ...{ thread_id: id('thr', talk), bot: 'primary', space: 'personal', source: 'owner', mode: 'ask' },
        ...{ attended: 1, state: 'succeeded', model: '', lane: 'native', budget_micro: 0, spent_micro: 0 },
        ...{ generation: 0, created_at: at, ended_at: at },
      });
      return id('run', name);
    },
    says: (device: string, run: string, talk: string, at: number) =>
      add('messages', {
        ...{
          id: id('msg', String((n += 1))),
          thread_id: id('thr', talk),
          run_id: run,
          role: 'owner',
          source: 'owner',
        },
        ...{ origin: 'owner', blocks: '[]', device_id: id('dev', device), created_at: at },
      }),
    answers: (device: string, run: string, talk: string, at: number, kind: string) =>
      add('cards', {
        ...{
          id: id('crd', String((n += 1))),
          thread_id: id('thr', talk),
          run_id: run,
          kind,
          state: 'resolved',
        },
        ...{ body: '{}', created_by: 'bot', labels: LABELS, resolved_by: id('dev', device) },
        ...{ resolved_at: at, created_at: at },
      }),
    session(name: string, talk: string, at: number, reason = 'idle', step?: string): void {
      add('sessions', {
        ...{
          id: name,
          thread_id: id('thr', talk),
          session_no: (n += 1),
          reason,
          prefix_sha: '',
          prefix_blob: '',
        },
        ...{ started_at: at, labels: LABELS, created_at: at },
      });
      if (step === undefined) return;
      add('steps', {
        ...{ id: id('stp', name), run_id: step, n, kind: 'model', labels: LABELS, status: 'done' },
        ...{ started_at: at, created_at: at, session_id: name },
      });
    },
    out: (device: string, at: number) =>
      db
        .prepare(
          `UPDATE devices SET disowned_at = ?, out_run = (SELECT ifnull(max(rowid), 0) FROM runs),
             out_session = (SELECT ifnull(max(rowid), 0) FROM sessions) WHERE id = ?`,
        )
        .run(at, id('dev', device)),
    vouched: (device: string) =>
      db.prepare('UPDATE devices SET vouched_at = 1 WHERE id = ?').run(id('dev', device)),
  };
  x.device('mine');
  x.device('s1', id('dev', 'mine'));
  x.device('s2', id('dev', 'mine'));
  x.talk('one');
  x.talk('two');
  return x;
}
const goesOn = (r: Tx, run: string, talk: string, session: string): boolean =>
  heardStranger(r, { id: run, threadId: id('thr', talk) }, session);

test('in_question.ends: with "This was not me" for the runs that begin after it, and for no other', () => {
  const x = rows();
  const before = x.run('a', 'one', 100);
  const heard = x.run('b', 'one', 200);
  x.says('s1', heard, 'one', 200);
  const after = x.run('c', 'one', 300);
  assert.deepEqual(
    [before, heard, after].map((run) => inQuestion(x.r, run)),
    [true, true, true],
  );
  assert.equal(inQuestion(x.r, before, 150), false);
  x.out('s1', 400);
  // What came after it says the number of a run, also in the same moment and once the clock was put back.
  const [same, next] = [x.run('d', 'one', 400), x.run('e', 'one', 150)];
  assert.deepEqual(
    [heard, after, same, next].map((run) => inQuestion(x.r, run)),
    [true, true, false, false],
  );
  // The word of another one that is still asked about counts on.
  x.says('s2', next, 'one', 500);
  assert.equal(inQuestion(x.r, next), true);
  assert.equal(new Strangers(x.r).heardBy(next, undefined, 'out'), false);
  x.vouched('s2');
  assert.equal(inQuestion(x.r, next), false);
});

test('in_question.cards: an answer of such a device is a word, whichever card it answers', () => {
  for (const kind of ['question', 'secret_form', 'redact_review', 'file_handoff', 'draft']) {
    const x = rows();
    const [before, heard] = [x.run('a', 'two', 100), x.run('b', 'one', 100)];
    x.answers('s1', heard, 'one', 200, kind);
    const after = x.run('c', 'one', 300);
    assert.deepEqual(
      [before, heard, after].map((run) => inQuestion(x.r, run)),
      [false, true, true],
      kind,
    );
    // What ends with the device when the owner removes it.
    assert.deepEqual(runsOf(x.r, [id('dev', 's1')]), [heard], kind);
  }
});

test('in_question.above: what a run above had heard goes down with it, and what a helper heard comes back', () => {
  const x = rows();
  const above = x.run('a', 'one', 100);
  const helper = x.run('b', 'two', 150, above);
  x.says('s1', helper, 'two', 160);
  const later = x.run('c', 'one', 200);
  assert.deepEqual(
    [above, helper, later].map((run) => inQuestion(x.r, run)),
    [true, true, true],
  );
  x.session('first', 'one', 50, 'new', above);
  x.out('s1', 300);
  const [child, next] = [x.run('d', 'two', 400, above), x.run('e', 'one', 500)];
  assert.deepEqual(
    [child, next].map((run) => inQuestion(x.r, run)),
    [true, false],
  );
  // And its talk is begun again for that, though the stranger never wrote there.
  assert.equal(goesOn(x.r, next, 'one', 'first'), true);
});

test('in_question.handed_on: the result of what another bot was given comes back with what was said there', () => {
  const x = rows();
  const gives = x.run('a', 'one', 100);
  const task = x.run('b', 'two', 150, gives, true);
  assert.equal(inQuestion(x.r, x.run('c', 'one', 160)), false);
  x.says('s1', task, 'two', 200);
  // The run that tells of the end, and what the owner says after it.
  const [told, later] = [x.run('d', 'one', 250, gives), x.run('e', 'one', 300)];
  assert.deepEqual(
    [told, later].map((run) => inQuestion(x.r, run)),
    [true, true],
  );
  x.session('first', 'one', 300, 'new', later);
  x.out('s1', 400);
  const next = x.run('f', 'one', 500);
  assert.deepEqual(
    [later, next].map((run) => inQuestion(x.r, run)),
    [true, false],
  );
  assert.equal(goesOn(x.r, next, 'one', 'first'), true);
});

test('in_question.given: a talk to which work was given holds what was known where it came from, and nothing later', () => {
  const x = rows();
  // Of another work, so that only what stood in the talk brings it along.
  x.says('s1', x.run('z', 'one', 50), 'one', 50);
  const gives = x.run('a', 'one', 100);
  const before = x.run('b', 'two', 120);
  x.run('c', 'two', 150, gives, true);
  const after = x.run('d', 'two', 200);
  assert.deepEqual([inQuestion(x.r, before, 130), inQuestion(x.r, after)], [false, true]);
  x.session('first', 'two', 150, 'new', before);
  x.out('s1', 300);
  const next = x.run('e', 'two', 400);
  assert.equal(inQuestion(x.r, next), false);
  assert.equal(goesOn(x.r, next, 'two', 'first'), true);
  // Said there after it was given away.
  x.says('s2', x.run('f', 'one', 500), 'one', 500);
  assert.deepEqual([inQuestion(x.r, next), inQuestion(x.r, x.run('g', 'one', 600))], [false, true]);
});

test('in_question.compacted: a run that goes on over the answer hands on nothing by its compaction', () => {
  const x = rows();
  const run = x.run('a', 'one', 100);
  x.says('s1', run, 'one', 100);
  x.session('first', 'one', 100, 'new', run);
  x.out('s1', 200);
  // For itself one new session is enough, else it would lose its work each time that it waits.
  assert.equal(goesOn(x.r, run, 'one', 'first'), true);
  // Also when the clock was put back since.
  x.session('compacted', 'one', 150, 'compaction', run);
  assert.equal(goesOn(x.r, run, 'one', 'compacted'), false);
  const next = x.run('b', 'one', 300);
  assert.equal(goesOn(x.r, next, 'one', 'compacted'), true);
  x.session('clean', 'one', 310, 'purge', next);
  assert.equal(goesOn(x.r, next, 'one', 'clean'), false);
  assert.equal(goesOn(x.r, x.run('c', 'one', 400), 'one', 'clean'), false);
});

test('in_question.reset: a reset begins with nothing', () => {
  const x = rows();
  const run = x.run('a', 'one', 100);
  x.says('s1', run, 'one', 100);
  x.session('reset', 'one', 200, 'reset');
  const next = x.run('b', 'one', 300);
  assert.deepEqual([inQuestion(x.r, run, 150), inQuestion(x.r, next)], [true, false]);
});

test('in_question.quick: no table is gone through, however long the talk is', () => {
  const x = rows();
  const run = x.run('a', 'one', 100);
  x.says('s1', run, 'one', 100);
  x.out('s1', 200);
  x.asked.length = 0;
  inQuestion(x.r, run);
  goesOn(x.r, run, 'one', 'none');
  assert.ok(x.asked.length >= 5);
  for (const sql of x.asked) {
    const plan = x.db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all();
    for (const { detail } of plan)
      assert.doesNotMatch(String(detail), /^SCAN (?:m|c|s|r|h|above|runs|messages|cards|steps)\b/, sql);
  }
});
