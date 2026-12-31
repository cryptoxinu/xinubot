import assert from 'node:assert/strict';
import type { DatabaseSync } from 'node:sqlite';
import { type TestContext, test } from 'node:test';
import type { AuditHead, AuditPage, JsonObject } from '@xinu/proto';
import { CHECKED_AT_START } from '../../src/audit/chain.ts';
import { AUDIT_KINDS } from '../../src/audit/log.ts';
import { reply, send } from '../fakes/fixture-tools.ts';
import { rest } from '../support/engine-start.ts';
import { type PolicyTest, policyStart } from '../support/policy-start.ts';
import { reasonOf, settled } from '../support/race.ts';

const ROWS = 40;
/** A log with a few rows, and a thread in which a notice can stand. */
async function start(t: TestContext, rows = ROWS): Promise<PolicyTest> {
  const p = await policyStart(t);
  p.thread();
  const { n } = log(p).head();
  p.tx((t) => {
    for (let i = n; i < rows; i += 1) log(p).append(t, { kind: 'search', body: { i } });
  });
  assert.deepEqual([log(p).head().n, log(p).verify()], [rows, { ok: true }]);
  return p;
}
const log = (p: PolicyTest) => p.port('auditLog');
/** What a program with access to the file can do: the triggers of the table do not hold it. */
const tamper =
  (sql: string) =>
  (db: DatabaseSync): void => {
    const all = db.prepare(
      "SELECT name FROM sqlite_schema WHERE type = 'trigger' AND tbl_name = 'audit_log'",
    );
    for (const { name } of all.all()) db.exec(`DROP TRIGGER ${String(name)}`);
    db.exec(sql);
  };
const isPaused = (p: PolicyTest): boolean =>
  p.read((r) => r.prepare("SELECT value FROM meta WHERE key = 'paused'").get())?.['value'] === '1';
const alarms = (p: PolicyTest): JsonObject[] =>
  p
    .cards('notice')
    .filter((c) => c.state === 'open' && ['audit_changed', 'audit_broken'].includes(c.body['code'] as string))
    .map((c) => c.body);

test('audit.append', async (t) => {
  const p = await start(t);
  await t.test('the table takes no other change', () => {
    for (const sql of [
      'DELETE FROM audit_log WHERE n = 3',
      "UPDATE audit_log SET body = '{}' WHERE n = 3",
      "UPDATE audit_log SET kind = 'search' WHERE n = 3",
      'UPDATE audit_log SET n = 900 WHERE n = 3',
      "UPDATE audit_log SET hash = 'x' WHERE n = 3",
      `UPDATE audit_log SET body = '{"purged":"p","more":1}', salt = '' WHERE n = 3`,
      `INSERT INTO audit_log SELECT 900, prev_hash, 'h', kind, body, salt, body_digest, at, created_at
         FROM audit_log WHERE n = 3`,
    ])
      assert.throws(() => p.tx((t) => t.prepare(sql).run([])), Error, sql);
    assert.deepEqual(log(p).verify(), { ok: true });
  });
  await t.test('only the known kinds, and never a secret', () => {
    assert.throws(() => p.tx((t) => log(p).append(t, { kind: 'made_up', body: {} })), {
      code: 'invalid_argument',
    });
    const key = `sk-ant-api03-${'a1B2'.repeat(20)}`;
    p.tx((t) => log(p).append(t, { kind: 'search', body: { deep: [{ q: `use ${key}` }] } }));
    const last = p.auditRows().at(-1);
    assert.ok(!JSON.stringify(last?.body).includes(key));
    assert.deepEqual(log(p).verify(), { ok: true });
    assert.equal(AUDIT_KINDS.size, 21 + 8 + 10);
  });
  await t.test('it goes back with its transaction', () => {
    const { n } = log(p).head();
    assert.throws(() =>
      p.tx((t) => {
        log(p).append(t, { kind: 'search', body: {} });
        throw new Error('no');
      }),
    );
    assert.equal(log(p).head().n, n);
  });
  await t.test('the routes: pages, a search and the head', async () => {
    const all = await p.route<AuditPage>('GET /audit', { query: { after: '10' } });
    assert.equal(all.entries[0]?.n, 11);
    const found = await p.route<AuditPage>('GET /audit', { query: { q: '"i":17' } });
    assert.deepEqual(
      found.entries.map((e) => e.body),
      [{ i: 17 }],
    );
    assert.deepEqual(await p.route<AuditHead>('GET /audit/head'), log(p).head());
    await assert.rejects(p.route('GET /audit', { query: { after: '-1' } }), { code: 'invalid_argument' });
  });
});

test('audit.chain', async (t) => {
  const changes: [string, string, number][] = [
    ['a row deleted', 'DELETE FROM audit_log WHERE n = 7', 7],
    ['a body edited', `UPDATE audit_log SET body = '{"i":99}' WHERE n = 7`, 7],
    ['a time edited', 'UPDATE audit_log SET at = at + 1 WHERE n = 7', 7],
    ['a kind edited', "UPDATE audit_log SET kind = 'receipt' WHERE n = 7", 7],
    ['a body and its digest edited', `UPDATE audit_log SET body = '{}', body_digest = 'x' WHERE n = 7`, 7],
    ['a salt taken out', "UPDATE audit_log SET salt = '' WHERE n = 7", 7],
    ['the end cut off', 'DELETE FROM audit_log WHERE n > 30', 31],
    ['the start cut off', 'DELETE FROM audit_log WHERE n < 5', 1],
    ['all of it gone', 'DELETE FROM audit_log', 1],
    [
      'two rows swapped',
      'UPDATE audit_log SET n = CASE n WHEN 7 THEN -8 WHEN 8 THEN -7 ELSE n END; UPDATE audit_log SET n = -n WHERE n < 0',
      7,
    ],
  ];
  for (const [what, sql, brokenAt] of changes)
    await t.test(what, async (t) => {
      const p = await start(t);
      await p.crash(tamper(sql));
      await rest();
      assert.deepEqual(log(p).verify(), { ok: false, brokenAt });
      assert.equal(isPaused(p), true);
      assert.equal(alarms(p).length, 1);
      assert.ok((alarms(p)[0]?.['text'] as string).includes(`row ${brokenAt} `));
      const health = p.events('health.changed').filter((e) => e['component'] === 'audit');
      assert.equal(health.at(-1)?.['state'], 'broken');
      // The next start finds it too, and says it once.
      await p.crash();
      assert.deepEqual([isPaused(p), alarms(p).length], [true, 1]);
      assert.equal(alarms(p)[0]?.['code'], 'audit_changed');
    });

  await t.test('that more can be written does not make it whole', async (t) => {
    const p = await start(t);
    await p.crash(tamper(`UPDATE audit_log SET body = '{"i":99}' WHERE n = 7`));
    await rest();
    const { n } = log(p).head();
    await p.port('engine').resume('owner');
    assert.deepEqual([isPaused(p), log(p).head().n], [false, n + 1]);
    assert.deepEqual(
      alarms(p).map((a) => a['code']),
      ['audit_changed'],
    );
    const health = p.events('health.changed').filter((e) => e['component'] === 'audit');
    assert.equal(health.at(-1)?.['state'], 'broken');
  });

  await t.test('before the rows that a start checks', async (t) => {
    const p = await start(t, CHECKED_AT_START + 20);
    await p.crash(tamper(`UPDATE audit_log SET body = '{"i":99}' WHERE n = 7`));
    // The quick check does not reach it; the whole one runs right after the start.
    assert.deepEqual(log(p).verify(20), { ok: true });
    await rest();
    assert.deepEqual([isPaused(p), alarms(p).length], [true, 1]);
  });

  await t.test('a daily check, while nothing starts', async (t) => {
    const p = await start(t);
    // The store holds the file alone, so a change can only be told here, not made.
    log(p).verify = () => ({ ok: false, brokenAt: 7 });
    assert.equal(isPaused(p), false);
    await p.clock.advance(24 * 60 * 60_000);
    await rest();
    assert.deepEqual([isPaused(p), alarms(p).length], [true, 1]);
  });

  await t.test('a purged body still checks', async (t) => {
    const p = await start(t);
    p.tx((t) => log(p).purge(t, [3, 17, ROWS], 'prg_1'));
    assert.deepEqual(log(p).verify(), { ok: true });
    assert.deepEqual(p.auditRows()[2]?.body, { purged: 'prg_1' });
    await p.crash();
    await rest();
    assert.deepEqual([isPaused(p), alarms(p)], [false, []]);
    p.tx((t) => log(p).append(t, { kind: 'purge', body: { rows: 3 } }));
    assert.deepEqual(log(p).verify(), { ok: true });
  });

  await t.test('after a restore it goes on from the head of the set', async (t) => {
    const p = await start(t);
    const head = log(p).head();
    p.f.store?.bumpEpoch('restore', 5);
    p.tx((t) => log(p).append(t, { kind: 'restore', body: { set: 'set-1', head: { ...head } } }));
    assert.deepEqual([log(p).head().n, log(p).verify()], [head.n + 1, { ok: true }]);
  });
});

test('audit.unwritable', async (t) => {
  const p = await start(t);
  await p.crash((db) =>
    db.exec(`CREATE TRIGGER audit_log_full BEFORE INSERT ON audit_log
             WHEN EXISTS (SELECT 1 FROM meta WHERE key = 'test_full')
             BEGIN SELECT RAISE (ABORT, 'no room'); END`),
  );
  p.known(p.mail, 'sam@known.example');
  const w = await p.atWork();
  const { action } = await p.propose(w.ctx, send(reply(p.mail)));
  const id = action?.id ?? '';
  p.decide(id, 'once');
  p.tx((t) => t.prepare("INSERT INTO meta (key, value, created_at) VALUES ('test_full', '1', 0)").run([]));
  // Nothing goes out, nothing is decided and nothing new is allowed while it cannot be written down.
  assert.notEqual(reasonOf(await settled(() => p.send(w.ctx, id))), null);
  assert.deepEqual([p.service.done, p.action(id).state], [[], 'approved']);
  assert.equal((await p.judge(w.ctx, send(reply(p.mail)))).answer, 'block');
  p.tx((t) => t.prepare("DELETE FROM meta WHERE key = 'test_full'").run([]));
  assert.equal((await p.send(w.ctx, id)).state, 'confirmed');
});
