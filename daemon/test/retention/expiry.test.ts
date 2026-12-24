import assert from 'node:assert/strict';
import { existsSync, readdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { StoredAuditLog } from '../../src/audit/log.ts';
import { jobs } from '../../src/engine/registry.ts';
import { dearestSearch, overrunOf, ratioOf, usedSince } from '../../src/engine/usage-months.ts';
import { retentionModule } from '../../src/retention/module.ts';
import type { StoredCall } from '../../src/tools/stored.ts';
import { DAY_MS } from '../../src/retention/night.ts';
import { dataDir } from '../../src/store/datadir.ts';
import { allowed, atWork } from '../support/engine-start.ts';
import { type LoopTest, calls, filler, loopLab, says, textOf } from '../support/loop-lab.ts';
import { fakeTool, words } from '../support/tool-start.ts';

const MINUTE = 60_000;

/** The loop, and the retention beside it. The data folder is known once the engine has started. */
async function lab(t: TestContext): Promise<LoopTest> {
  let root = '';
  const notes = fakeTool('notes', { read: { does: () => words(filler(20_000, 'a lamp')) } });
  const own = retentionModule({
    get dir() {
      return dataDir(root);
    },
  });
  const x = await loopLab(t, [], { tools: [notes], more: [{ module: own, whenPaused: true }] });
  root = x.dir.root;
  x.policy.allow('notes.read');
  return x;
}
const night = async (): Promise<void> => {
  const job = jobs.get('retention');
  assert.ok(job !== undefined);
  await job.fn();
};
const rows = (x: LoopTest, sql: string, ...p: (string | number)[]): Record<string, unknown>[] =>
  x.store.readTx((r) =>
    r
      .prepare(sql)
      .all(p)
      .map((row) => ({ ...row })),
  );
const count = (x: LoopTest, table: string): number =>
  Number(rows(x, `SELECT count(*) AS n FROM ${table}`)[0]?.['n']);

/** Every row that names a file has one reference to it, and no file has more. */
async function refsAreRight(x: LoopTest): Promise<void> {
  const named = new Map<string, number>();
  const add = (v: unknown): void => {
    if (typeof v === 'string' && /^[0-9a-f]{64}$/.test(v)) named.set(v, (named.get(v) ?? 0) + 1);
  };
  for (const s of rows(x, 'SELECT prefix_blob AS a, observation_blob AS b FROM sessions'))
    for (const v of [s['a'], s['b']]) add(v);
  for (const a of rows(x, 'SELECT payload_blob AS a FROM actions')) add(a['a']);
  for (const s of rows(x, 'SELECT result_blob AS a FROM steps')) {
    add(s['a']);
    if (typeof s['a'] !== 'string') continue;
    const parts: Uint8Array[] = [];
    for await (const part of x.h.port('blobs').open(s['a'])) parts.push(part);
    const stored = JSON.parse(Buffer.concat(parts).toString()) as { holds?: string[] } & Partial<StoredCall>;
    for (const f of [...(stored.holds ?? []), ...(stored.result?.holds ?? [])]) add(f);
  }
  const kept = new Map(
    rows(x, 'SELECT sha256, refs FROM blobs WHERE refs > 0').map((b) => [
      String(b['sha256']),
      Number(b['refs']),
    ]),
  );
  assert.deepEqual([...kept].sort(), [...named].sort());
}

/** How many lines say just this: an exchange that is told word for word. */
const linesOf = (text: string, line: string): number => text.split('\n').filter((l) => l === line).length;

/** One conversation with a long result, and an action that no card shows. */
async function talk(x: LoopTest): Promise<{ thread: string; run: string }> {
  const thread = x.thread();
  x.script.add(calls({ name: 'notes', args: { op: 'read' } }), says('It is about a lamp.'));
  const run = await x.ask(thread, 'What do my notes say?');
  assert.equal(x.run(run).state, 'succeeded', x.f.lines.slice(-4).join(''));
  await x.clock.advance(1_000);
  return { thread, run };
}

test('retention.runs: with a clock at 8, 31 and 400 days the detail of a run goes, its totals and the messages stay (ST-186)', async (t) => {
  const x = await lab(t);
  const { thread, run } = await talk(x);
  const w = await atWork(x);
  const sent = await allowed(x, w, { text: 'See you at noon' });
  await x.send(w.ctx, sent.id);
  await w.end();
  const messages = rows(x, 'SELECT * FROM messages ORDER BY rowid');
  const events = rows(x, 'SELECT * FROM events ORDER BY seq');
  const [spent] = rows(x, 'SELECT sum(cost_micro) AS cost, count(*) AS n, sum(output) AS output FROM usage');
  const read = () =>
    x.store.readTx((r) => ({
      ...{ used: usedSince(r, 'fake', 0), ratio: ratioOf(r, 'fake', 'main') },
      ...{ overrun: overrunOf(r), search: dearestSearch(r, 'fake') },
    }));
  const known = read();
  assert.ok(known.used > 0 && known.ratio !== null);
  await refsAreRight(x);

  await x.clock.jump(8 * DAY_MS);
  const steps = count(x, 'steps');
  await night();
  assert.equal(count(x, 'steps'), steps, 'the detail of runs has thirty days');

  await x.clock.jump(23 * DAY_MS);
  await night();
  // One mark is left of the conversation, which says how far the owner was read.
  assert.deepEqual(
    rows(x, 'SELECT run_id, session_id IS NULL AS aside FROM steps').map((s) => [s['run_id'], s['aside']]),
    [[run, 0]],
  );
  assert.equal(count(x, 'usage') + count(x, 'reservations') + count(x, 'policy_log'), 0);
  const months = rows(x, 'SELECT month, bot, requests, cost_micro, output, private_to FROM usage_months');
  assert.deepEqual(months, [
    {
      month: '2027-01',
      bot: 'primary',
      requests: spent?.['n'],
      cost_micro: spent?.['cost'],
      output: spent?.['output'],
      private_to: '',
    },
  ]);
  assert.deepEqual(read(), known, 'what the next request is reserved by, and what is left of a payment');
  assert.deepEqual(rows(x, 'SELECT * FROM messages ORDER BY rowid'), messages);
  assert.deepEqual(rows(x, 'SELECT * FROM events ORDER BY seq').slice(0, events.length), events);
  // What a second send is known by is there, its words are not.
  const after = x.action(sent.id);
  assert.deepEqual(
    [after.state, after.targetKey, after.textDigest],
    ['confirmed', sent.targetKey, sent.textDigest],
  );
  assert.deepEqual(after.target, { purged: 'expired' });
  assert.ok(!JSON.stringify(rows(x, 'SELECT * FROM actions')).includes('chat-1'));
  assert.ok(rows(x, 'SELECT detail_gone_at AS at FROM runs').every((r) => r['at'] !== null));
  await refsAreRight(x);

  // Nothing is due any more, so nothing is written.
  await x.clock.jump(2 * DAY_MS);
  await night();
  const before = JSON.stringify([
    rows(x, 'SELECT * FROM runs'),
    rows(x, 'SELECT * FROM blobs'),
    rows(x, 'SELECT * FROM steps'),
  ]);
  await x.clock.jump(367 * DAY_MS);
  await night();
  assert.equal(
    JSON.stringify([
      rows(x, 'SELECT * FROM runs'),
      rows(x, 'SELECT * FROM blobs'),
      rows(x, 'SELECT * FROM steps'),
    ]),
    before,
  );
  assert.deepEqual(rows(x, 'SELECT * FROM messages ORDER BY rowid'), messages);

  // The owner writes again: the bot still has what was said, and does not take the old message for a new one.
  x.script.add(says('The lamp again.'));
  const again = await x.ask(thread, 'And now?');
  assert.equal(x.run(again).state, 'succeeded', x.f.lines.slice(-4).join(''));
  const asked = textOf(x.script.seen.at(-1));
  assert.match(asked, /It is about a lamp\./);
  assert.equal(linesOf(asked, 'What do my notes say?'), 1, asked);
  assert.match(asked, /And now\?$/);
  assert.deepEqual(
    x.sessions(thread).map((s) => s['reason']),
    ['new', 'idle'],
  );
  await refsAreRight(x);
  // Once that is as old, the session before it and its mark go too.
  await x.clock.jump(40 * DAY_MS);
  await night();
  assert.equal(x.sessions(thread).length, 1);
  assert.equal(count(x, 'steps'), 1);
  await refsAreRight(x);
});

test('retention.runs: a conversation that goes on keeps its steps, a month that runs its rows, and a tree at work all', async (t) => {
  const x = await lab(t);
  const { thread, run } = await talk(x);
  const old = count(x, 'steps');
  await x.clock.jump(20 * DAY_MS);
  x.script.add(says('Looked.'));
  // No quiet time ends the session for a run that nobody started by hand.
  await x.unattended(thread, 'Look at the news.');
  const usage = count(x, 'usage');
  await x.clock.jump(20 * DAY_MS);
  await night();
  assert.ok(old > 1 && count(x, 'steps') > old, 'the next request begins with them');
  assert.ok(count(x, 'usage') < usage && count(x, 'usage') > 0, 'its old usage is in the totals');
  const { history } = await x.context(thread);
  assert.match(JSON.stringify(history), /What do my notes say/);
  // A run below it has not ended for so long.
  const [child, below] = [x.e.newId('run'), x.thread()];
  x.tx((tx) => {
    tx.prepare(
      `INSERT INTO runs (id, root_id, parent_id, thread_id, bot, space, source, mode, attended, state, model, lane, budget_micro,
         spent_micro, generation, created_at)
       SELECT ?, id, id, ?, bot, space, source, mode, 0, 'needs_owner', model, lane, 0, 0, 0, created_at FROM runs WHERE id = ?`,
    ).run([child, below, run]);
  });
  await x.clock.jump(60 * DAY_MS);
  await night();
  assert.equal(rows(x, 'SELECT 1 FROM steps WHERE run_id = ?', run).length, old);
  assert.equal(rows(x, 'SELECT detail_gone_at AS at FROM runs WHERE id = ?', run)[0]?.['at'], null);
});

test('retention.runs: after a compaction the notes stay with a conversation whose steps have expired', async (t) => {
  const x = await lab(t);
  const { thread } = await talk(x);
  await x.clock.advance(31 * MINUTE);
  x.script.add(says('Blue.'));
  await x.ask(thread, 'Which colour?');
  assert.equal(x.sessions(thread).length, 2);
  await x.clock.jump(70 * DAY_MS);
  await night();
  x.script.add(says('Still blue.'));
  await x.ask(thread, 'Still?');
  const asked = textOf(x.script.seen.at(-1));
  // Each of them once: from the notes of the session before, or from the messages after them.
  for (const said of ['What do my notes say?', 'It is about a lamp.', 'Which colour?', 'Blue.'])
    assert.equal(linesOf(asked, said), 1, `${said} in ${asked}`);
  assert.equal(asked.split('the owner wrote: Which colour?').length, 2, asked);
  assert.doesNotMatch(asked, /a lamp 5 of a long text/);
});

test('retention.files: logs go after seven days, what nobody has touched in tmp/ after one, and a file that nothing refers to', async (t) => {
  const x = await lab(t);
  const now = x.clock.now();
  const at = (path: string, days: number): string => {
    writeFileSync(path, 'x');
    const time = (now - days * DAY_MS) / 1000;
    utimesSync(path, time, time);
    return path;
  };
  const log = (name: string): string => join(x.dir.root, 'logs', name);
  const [old, recent] = [at(log('run-1.md'), 8), at(log('daemon.log'), 6)];
  const [left, used] = [at(join(x.dir.temp, 'left'), 2), at(join(x.dir.temp, 'used'), 0)];
  const { sha256 } = x.tx((tx) =>
    x.h.port('blobs').putIn(tx, Buffer.from('unused'), {
      ...{ mediaType: 'text/plain', origin: 'agent' },
      labels: { spaces: [], private: false, untrusted: false, privateSources: [] },
    }),
  );
  await night();
  assert.deepEqual([old, recent].map(existsSync), [false, true]);
  assert.ok(readdirSync(x.dir.blobs).includes(sha256), 'an upload is not used yet');
  await x.clock.jump(2 * DAY_MS);
  await night();
  assert.deepEqual([left, used].map(existsSync), [false, false]);
  assert.ok(!readdirSync(x.dir.blobs).includes(sha256));
});

test('retention.audit: the bodies about runs go, the chain checks, and what the owner did stays whole', async (t) => {
  const x = await lab(t);
  const { run } = await talk(x);
  const audit = new StoredAuditLog({ store: () => x.store, clock: x.clock });
  x.tx((tx) => {
    for (let i = 0; i < 450; i++)
      audit.append(tx, { kind: 'decision', body: { runId: run, account: `mail-${i}` } });
    audit.append(tx, { kind: 'pairing', body: { deviceId: 'dev_1' } });
    audit.append(tx, { kind: 'approval', body: { grantId: 'grt_1' } });
  });
  await x.clock.jump(45 * DAY_MS);
  x.tx((tx) => audit.append(tx, { kind: 'decision', body: { runId: run, account: 'young' } }));
  await night();
  const bodies = rows(x, 'SELECT kind, body FROM audit_log ORDER BY n').map(
    (r) => `${String(r['kind'])} ${String(r['body'])}`,
  );
  assert.equal(bodies.filter((b) => b === 'decision {"purged":"expired"}').length, 450);
  assert.deepEqual(
    bodies.slice(-3).map((b) => b.split(' ')[0]),
    ['pairing', 'approval', 'decision'],
  );
  assert.ok(bodies.slice(-3).every((b) => !b.includes('purged')));
  assert.equal(audit.verify().ok, true);
});
