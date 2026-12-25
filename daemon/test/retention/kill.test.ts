import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { type TestContext, test } from 'node:test';
import { StoredAuditLog } from '../../src/audit/log.ts';
import { systemClock } from '../../src/clock.ts';
import { DAY_MS } from '../../src/retention/night.ts';
import { jsonBlob } from '../../src/tools/stored.ts';
import { startDaemon } from '../support/daemon-process.ts';
import { NO_LABELS, typed, tempStore } from '../support/temp-store.ts';

const ABOUT = { origin: 'agent', labels: NO_LABELS } as const;
const DAYS_AGO = 40;
const STEPS = 60;

/** The store as a daemon left it forty days ago: two conversations of many steps, each with a file of its own. */
function oldStore(t: TestContext): string {
  const s = tempStore(t);
  s.clock.set(systemClock.now() - DAYS_AGO * DAY_MS - s.clock.now());
  const audit = new StoredAuditLog({ store: () => s.store, clock: s.clock });
  for (const n of [1, 2]) {
    const thread = s.thread();
    const run = s.newId('run');
    s.store.tx((tx) => {
      const now = s.clock.now() + n;
      tx.prepare(
        `INSERT INTO runs (id, root_id, thread_id, bot, space, source, mode, attended, state, model, lane, budget_micro,
           spent_micro, generation, input_seq, ended_at, archived_at, created_at)
         VALUES (?1, ?1, ?2, 'main', 'work', 'owner', 'ask', 1, 'succeeded', '', 'native', 0, 0, 0, 0, ?3, ?3, ?3)`,
      ).run([run, thread, now]);
      tx.putMessage({
        threadId: thread,
        runId: run,
        role: 'bot',
        source: 'bot',
        origin: 'agent',
        blocks: typed(`Said ${n}`),
      });
      const prefix = jsonBlob(s.blobs, { prefix: n }, ABOUT);
      prefix.put(tx);
      const session = `ses_${n}`;
      tx.prepare(
        `INSERT INTO sessions (id, thread_id, session_no, reason, prefix_sha, prefix_blob, started_at, labels, created_at, from_seq)
         VALUES (?, ?, 1, 'new', '', ?, ?, ?, ?, 0)`,
      ).run([session, thread, prefix.sha256, now, JSON.stringify(NO_LABELS), now]);
      for (let i = 1; i <= STEPS; i++) {
        const file = jsonBlob(s.blobs, { file: [n, i] }, ABOUT);
        const step = {
          v: 2,
          sessionId: session,
          ref: null,
          input: [],
          output: null,
          through: i,
          holds: [file.sha256],
        };
        const blob = jsonBlob(s.blobs, step, ABOUT);
        for (const b of [file, blob]) b.put(tx);
        const id = s.newId('stp');
        tx.prepare(
          `INSERT INTO steps (id, run_id, n, kind, result_blob, labels, status, leg, started_at, ended_at, session_id, created_at)
           VALUES (?1, ?2, ?3, 'model', ?4, ?5, 'done', 1, ?6, ?6, ?7, ?6)`,
        ).run([id, run, i, blob.sha256, JSON.stringify(NO_LABELS), now, session]);
        tx.prepare(
          `INSERT INTO usage (id, run_id, step_id, attempt, reservation_id, bot, space, source, provider, model,
             input, cached_read, cache_write, output, units, request_bytes, cost_micro, estimated, created_at)
           VALUES (?, ?, ?, 1, 'none', 'main', 'work', 'owner', 'one', 'large', 100, 0, 0, 10, '{}', 400, 7, 0, ?)`,
        ).run([`use_${n}_${i}`, run, id, now]);
      }
      audit.append(tx, { kind: 'decision', body: { runId: run } });
    });
  }
  // It is due at the next start, and ran the day before.
  s.store.tx((tx) => {
    tx.prepare("INSERT INTO meta (key, value, created_at) VALUES ('retention_at', ?, 0)").run([
      String(systemClock.now() - DAY_MS),
    ]);
    tx.prepare(
      "INSERT INTO system_jobs (name, schedule, next_due_at, failure_count, created_at) VALUES ('retention', 'daily@04:40', 0, 0, 0)",
    ).run([]);
  });
  s.close();
  return s.dir.root;
}

function left(root: string) {
  const db = new DatabaseSync(`${root}/xinu.db`, { readOnly: true });
  const all = (sql: string): Record<string, unknown>[] =>
    db
      .prepare(sql)
      .all()
      .map((r) => ({ ...r }));
  try {
    return {
      steps: all('SELECT session_id FROM steps ORDER BY session_id'),
      totals: all('SELECT provider, requests, input, output, cost_micro FROM usage_months'),
      usage: all('SELECT count(*) AS n FROM usage'),
      done: all('SELECT detail_gone_at IS NOT NULL AS done FROM runs'),
      messages: all('SELECT count(*) AS n FROM messages'),
      bodies: all("SELECT DISTINCT body FROM audit_log WHERE kind = 'decision'"),
      // What nothing refers to waits for a day, so the files of the steps are still there; none may count as used.
      used: all('SELECT refs, count(*) AS n FROM blobs WHERE refs > 0 GROUP BY refs'),
    };
  } finally {
    db.close();
  }
}

test('retention.killed: a daemon that is killed between two slices goes on at the next start, and nothing counts twice', async (t) => {
  const cases = ['after_expired_talk:1', 'after_expired_steps:2', 'after_expired_run:1'];
  const ends = await Promise.all(
    cases.map(async (fault) => {
      const data = oldStore(t);
      const first = await startDaemon(t, { data, env: { XINU_FAULT: fault } });
      assert.equal((await first.ended).signal, 'SIGKILL', `${fault} ${first.lines().join('\n')}`);
      const db = new DatabaseSync(`${data}/xinu.db`);
      // As the owner's next night: the time that was due has been written before the job began.
      db.exec("UPDATE system_jobs SET next_due_at = 0 WHERE name = 'retention'");
      db.close();
      const second = await startDaemon(t, { data });
      await second.logged('retention.done');
      second.child.kill('SIGTERM');
      await second.ended;
      return left(data);
    }),
  );
  for (const [i, end] of ends.entries()) {
    assert.deepEqual(
      end,
      {
        steps: [{ session_id: 'ses_1' }, { session_id: 'ses_2' }],
        totals: [
          {
            provider: 'one',
            requests: 2 * STEPS,
            input: 200 * STEPS,
            output: 20 * STEPS,
            cost_micro: 14 * STEPS,
          },
        ],
        usage: [{ n: 0 }],
        done: [{ done: 1 }, { done: 1 }],
        messages: [{ n: 2 }],
        bodies: [{ body: '{"purged":"expired"}' }],
        used: [{ refs: 1, n: 4 }],
      },
      cases[i],
    );
  }
});
