import assert from 'node:assert/strict';
import { type ChildProcess, spawn } from 'node:child_process';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { type TestContext, test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { takeWriterLock } from '../../src/store/lock.ts';
import { killOnEnd } from '../support/on-end.ts';
import { DEVICE, type TempStore, codeIs, randomFrom, tempStore } from '../support/temp-store.ts';

const CHILD = join(import.meta.dirname, '..', 'support', 'child.ts');

interface Child {
  process: ChildProcess;
  said: string[];
  ended: Promise<{ code: number | null; signal: NodeJS.Signals | null; errors: string }>;
}

function child(t: TestContext, s: TempStore, ...args: string[]): Child {
  const env = { ...process.env };
  delete env['NODE_TEST_CONTEXT'];
  const p = spawn(process.execPath, [CHILD, s.dir.root, ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  killOnEnd(t, p);
  const said: string[] = [];
  createInterface(p.stdout).on('line', (l) => said.push(l));
  let errors = '';
  p.stderr.on('data', (d) => (errors += String(d)));
  const ended = once(p, 'close').then(() => ({ code: p.exitCode, signal: p.signalCode, errors }));
  return { process: p, said, ended };
}

const firstLine = async (c: Child): Promise<void> => {
  while (c.said.length === 0) {
    const { exitCode, signalCode } = c.process;
    assert.ok(exitCode === null && signalCode === null, 'the child ended early');
    await wait(5);
  }
};

/** What the child sends with each message. */
const OP = { deviceId: DEVICE, route: 'POST /threads/{id}/messages', bodyDigest: 'd' } as const;
interface Created {
  message: { id: string; clientOpId: string };
}

/** Every accepted message is there with its index entry, its event and its answer, or none of them is. */
function wholeMessages(s: TempStore): string[] {
  const list = (sql: string): string[] =>
    s.store
      .readTx((r) =>
        r
          .prepare(sql)
          .all()
          .map((x) => String(x['v'])),
      )
      .sort();
  const messages = list('SELECT client_op_id AS v FROM messages');
  assert.deepEqual(list('SELECT text AS v FROM messages_fts'), messages);
  assert.deepEqual(list('SELECT client_op_id AS v FROM client_ops'), messages);
  const events = s.store.readEvents({ after: 0, limit: 100_000 });
  assert.deepEqual(
    events.map((e) => e.seq),
    events.map((_, i) => i + 1),
  );
  const created = events
    .filter((e) => e.type === 'message.created')
    .map((e) => (e.payload as unknown as Created).message.clientOpId);
  assert.deepEqual(created.sort(), messages);
  const runs = s.store.readTx((r) => r.prepare('SELECT id, state, thread_id FROM runs').all());
  assert.equal(runs.length, messages.length > 0 ? 1 : 0);
  assert.equal(events.length, messages.length + runs.length);
  // The row, its event and every stored answer tell of the same run in the same state.
  assert.deepEqual(
    events.filter((e) => e.type === 'run.state').map((e) => [e.threadId, e.payload]),
    runs.map((r) => [r['thread_id'], { runId: r['id'], state: 'queued' }]),
  );
  assert.deepEqual(
    runs.map((r) => r['state']),
    runs.map(() => 'queued'),
  );
  const head = s.store.head();
  for (const clientOpId of messages) {
    // The same operation again: its answer is the stored one, and nothing is written.
    const again = s.store.runOp({ ...OP, clientOpId }, () => assert.fail('it ran a second time'));
    const event = events.find(
      (e) =>
        e.type === 'message.created' && (e.payload as unknown as Created).message.clientOpId === clientOpId,
    );
    const messageId = (event?.payload as unknown as Created | undefined)?.message.id;
    assert.deepEqual(again, {
      ...{ status: 202, repeated: true },
      response: { messageId, runId: runs[0]?.['id'], seq: event?.seq },
    });
  }
  assert.deepEqual(s.store.head(), head);
  return messages;
}

function prepared(t: TestContext): TempStore {
  const s = tempStore(t);
  s.thread();
  s.close();
  return s;
}

test('store.kill_during_commit: killed at each write of an accepted message, all of it is there or none', async (t) => {
  const once_ = prepared(t);
  const whole = child(t, once_, 'accept', 'never');
  const { code, errors } = await whole.ended;
  assert.equal(code, 0, errors);
  const writes = Number(whole.said.at(-1)?.split(' ')[1]);
  assert.ok(writes >= 7, `${writes} writes`);
  const points = Array.from({ length: writes }, (_, i) => [`before ${i + 1}`, `after ${i + 1}`]).flat();
  const kept: string[] = [];
  const one = async (point: string): Promise<void> => {
    const s = prepared(t);
    const { signal, errors: said } = await child(t, s, 'accept', point).ended;
    assert.equal(signal, 'SIGKILL', `${point}: ${said}`);
    s.reopen();
    if (wholeMessages(s).length === 1) kept.push(point);
    else assert.equal(s.store.head().seq, 0, point);
    s.close();
  };
  for (let i = 0; i < points.length; i += 8) await Promise.all(points.slice(i, i + 8).map(one));
  // Only a kill after the commit keeps the message.
  assert.deepEqual(kept.sort(), [`after ${writes}`, `before ${writes}`]);
});

test('store.kill_during_commit: killed at 100 random points, and each next start succeeds', async (t) => {
  const seed = Number(process.env['XINU_SEED'] ?? Date.now() % 1_000_000);
  t.diagnostic(`seed ${seed}`);
  const random = randomFrom(seed);
  const lane = async (): Promise<void> => {
    const s = prepared(t);
    const accepted: string[] = [];
    for (let i = 0; i < 10; i++) {
      const c = child(t, s, 'accept');
      await firstLine(c);
      await wait(random(40));
      c.process.kill('SIGKILL');
      assert.equal((await c.ended).signal, 'SIGKILL');
      // The last line may have been cut off by the kill.
      accepted.push(...c.said.filter((l) => /^kiwi\d+x\d+$/.test(l)));
      s.reopen();
      const there = new Set(wholeMessages(s));
      assert.deepEqual(
        accepted.slice(0, -1).filter((a) => !there.has(a)),
        [],
        `seed ${seed}`,
      );
      s.close();
    }
  };
  await Promise.all(Array.from({ length: 10 }, lane));
});

test('store.second_writer: a second process is refused until the first one has gone', async (t) => {
  const s = prepared(t);
  const first = child(t, s, 'hold');
  await firstLine(first);
  // Nobody may wait for the lock. A wait is in every try, and a slow machine only in some, so the quickest one tells.
  const tries = Array.from({ length: 10 }, () => {
    const began = process.hrtime.bigint();
    assert.throws(() => takeWriterLock(s.dir), codeIs('conflict'));
    return Number(process.hrtime.bigint() - began) / 1e6;
  });
  assert.ok(Math.min(...tries) < 50, `it took ${tries.join(', ')} ms to be refused`);
  const { code, errors } = await child(t, s, 'accept', 'never').ended;
  assert.notEqual(code, 0);
  assert.match(errors, /another process holds the database/);
  first.process.kill('SIGKILL');
  await first.ended;
  takeWriterLock(s.dir).release();
});

test('ops.transient: a claim and its state are there after a kill, and nothing else of the operation', async (t) => {
  const s = prepared(t);
  const op = { deviceId: DEVICE, clientOpId: 'op-1', route: 'POST /accounts/{id}/oauth/start' } as const;
  const accountId = s.newId('acc');
  for (const [argument, kept] of [
    ['claimed', { status: 'claimed' }],
    [accountId, { status: 'waiting', accountId, generation: 3 }],
  ] as const) {
    const ended = await child(t, s, 'transient', argument).ended;
    assert.equal(ended.signal, 'SIGKILL', ended.errors);
    s.reopen();
    assert.deepEqual(s.store.claimOp(op), { claimed: false, op: kept });
    s.close();
  }
  s.reopen();
  const row = s.store.readTx((r) => r.prepare('SELECT body_digest, response FROM client_ops').get());
  assert.deepEqual({ ...row }, { body_digest: null, response: null });
});

test('blob.put_in: after a rollback or a kill only a committed file is there', async (t) => {
  for (const [how, kept, signal] of [
    ['pear rolled back', false, null],
    ['pear before commit', false, 'SIGKILL'],
    ['pear before rename', true, 'SIGKILL'],
  ] as const) {
    const s = prepared(t);
    const ended = await child(t, s, 'blob', how).ended;
    assert.equal(ended.signal, signal, `${how}: ${ended.errors}`);
    s.reopen();
    const { kept: recovered } = s.blobs.recover();
    assert.equal(recovered, kept ? 1 : 0, how);
    const sha = createHash('sha256').update(how).digest('hex');
    assert.deepEqual(readdirSync(s.dir.blobs), kept ? [sha] : [], how);
    if (kept) assert.equal(Buffer.concat(await Array.fromAsync(s.blobs.open(sha))).toString(), how);
    s.close();
    assert.equal(s.everything().includes(how), kept, how);
    assert.equal(s.everything().includes(sha), kept, how);
  }
});
