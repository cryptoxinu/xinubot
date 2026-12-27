import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ClientOp } from '../../src/store/index.ts';
import { type TempStore, codeIs, tempStore, typed } from '../support/temp-store.ts';

const ROUTE = 'POST /threads/{id}/messages';
const START = 'POST /accounts/{id}/oauth/start';

const count = (s: TempStore, table: string): number =>
  s.store.readTx((r) => Number(r.prepare(`SELECT count(*) AS n FROM ${table}`).get()?.['n']));

test('ops.repeat: fifty repeats give one message, one run and the same answer', (t) => {
  const s = tempStore(t);
  const threadId = s.thread();
  const op: ClientOp = { deviceId: s.newId('dev'), clientOpId: 'op-1', route: ROUTE, bodyDigest: 'd1' };
  const send = () =>
    s.store.runOp(op, (tx) => {
      const { messageId, runId, seq } = tx.acceptOwnerMessage({ ...op, threadId, blocks: typed('hello') });
      return { status: 202, response: { messageId, runId, seq } };
    });
  const first = send();
  assert.equal(first.repeated, false);
  const seq = s.store.head().seq;
  for (let i = 0; i < 50; i++) assert.deepEqual(send(), { ...first, repeated: true });
  s.reopen();
  assert.deepEqual(send(), { ...first, repeated: true });
  assert.deepEqual([count(s, 'messages'), count(s, 'runs'), s.store.head().seq], [1, 1, seq]);
  assert.throws(() => s.store.runOp({ ...op, bodyDigest: 'd2' }, () => assert.fail()), codeIs('conflict'));
  assert.throws(
    () => s.store.runOp({ ...op, route: 'POST /threads' }, () => assert.fail()),
    codeIs('conflict'),
  );
});

test('ops.repeat: nothing is stored when the work throws', (t) => {
  const s = tempStore(t);
  const threadId = s.thread();
  const op: ClientOp = { deviceId: s.newId('dev'), clientOpId: 'op-1', route: ROUTE, bodyDigest: 'd1' };
  const bad = () =>
    s.store.runOp(op, (tx) => {
      tx.acceptOwnerMessage({ ...op, threadId, blocks: typed('hello') });
      throw new Error('no');
    });
  assert.throws(bad, /no/);
  assert.deepEqual(
    [count(s, 'messages'), count(s, 'runs'), count(s, 'client_ops'), count(s, 'messages_fts')],
    [0, 0, 0, 0],
  );
});

test('ops.transient: only the state is kept, and a repeat after a restart gives it', (t) => {
  const s = tempStore(t);
  const op = { deviceId: s.newId('dev'), clientOpId: 'op-1', route: START } as const;
  assert.deepEqual(s.store.claimOp(op), { claimed: true, op: { status: 'claimed' } });
  assert.deepEqual(s.store.claimOp(op), { claimed: false, op: { status: 'claimed' } });
  const accountId = s.newId('acc');
  s.store.setOp(op, { status: 'waiting', accountId, generation: 3 });
  s.reopen();
  assert.deepEqual(s.store.claimOp(op), {
    claimed: false,
    op: { status: 'waiting', accountId, generation: 3 },
  });
  const canary = 'https://login.example/?state=canary';
  assert.throws(() => s.store.setOp(op, { status: canary }), codeIs('invalid_argument'));
  assert.throws(() => s.store.setOp(op, { accountId: canary }), codeIs('invalid_argument'));
  assert.throws(() => s.store.setOp({ ...op, clientOpId: 'op-2' }, { status: 'done' }), codeIs('not_found'));
  const other = { deviceId: op.deviceId, clientOpId: 'op-3', bodyDigest: 'd' };
  assert.throws(
    () => s.store.runOp({ ...other, route: START }, () => assert.fail()),
    codeIs('invalid_argument'),
  );
  assert.throws(() => s.store.claimOp({ ...other, route: ROUTE }), codeIs('invalid_argument'));
  s.raw((db) => {
    const rows = db.prepare('SELECT body_digest, response FROM client_ops').all();
    assert.deepEqual(
      rows.map((r) => ({ ...r })),
      [{ body_digest: null, response: null }],
    );
  });
  assert.ok(!s.everything().includes('state=canary'));
});

test('ops.transient: one operation is for one address, and of its body nothing is kept', (t) => {
  const s = tempStore(t);
  const op = { deviceId: s.newId('dev'), clientOpId: 'op-1', route: START, blindDigest: 'one' } as const;
  assert.equal(s.store.claimOp(op).claimed, true);
  s.reopen();
  assert.equal(s.store.claimOp(op).claimed, false);
  assert.throws(() => s.store.claimOp({ ...op, blindDigest: 'another' }), codeIs('conflict'));
});

test('accept.joins_active_run: a message joins the run that waits or works, and stays unread', (t) => {
  const s = tempStore(t);
  const threadId = s.thread();
  const deviceId = s.newId('dev');
  let n = 0;
  const send = () =>
    s.store.tx((tx) =>
      tx.acceptOwnerMessage({ deviceId, clientOpId: `op-${n++}`, threadId, blocks: typed('hi') }),
    );
  const { runId } = send();
  assert.equal(send().runId, runId);
  for (const state of ['running', 'needs_owner']) {
    s.store.tx((tx) => tx.prepare('UPDATE runs SET state = ? WHERE id = ?').run([state, runId]));
    assert.equal(send().runId, runId, state);
  }
  const read = s.store.readTx((r) => r.prepare('SELECT count(run_id) AS n FROM messages').get()?.['n']);
  assert.deepEqual([count(s, 'runs'), read], [1, 0]);
  s.store.tx((tx) => tx.prepare("UPDATE runs SET state = 'succeeded' WHERE id = ?").run([runId]));
  assert.notEqual(send().runId, runId);
  s.raw((db) => {
    const twice = "INSERT INTO runs SELECT 'run_' || substr(id, 5, 25) || 'Z'";
    const columns = db
      .prepare('PRAGMA table_info(runs)')
      .all()
      .map((c) => String(c['name']))
      .slice(1)
      .join(', ');
    assert.throws(() => db.exec(`${twice}, ${columns} FROM runs WHERE state = 'queued'`), /UNIQUE/);
  });
});

test('accept.stop_word: a message that stops a run is read by it and queues none', (t) => {
  const s = tempStore(t);
  const threadId = s.thread();
  const deviceId = s.newId('dev');
  const { runId } = s.store.tx((tx) =>
    tx.acceptOwnerMessage({ deviceId, clientOpId: 'a', threadId, blocks: typed('go') }),
  );
  s.store.tx((tx) => tx.prepare("UPDATE runs SET state = 'running' WHERE id = ?").run([runId]));
  const stop = s.store.tx((tx) =>
    tx.acceptOwnerMessage({ deviceId, clientOpId: 'b', threadId, blocks: typed('stop'), stops: runId }),
  );
  assert.equal(stop.runId, runId);
  const row = s.store.readTx((r) =>
    r.prepare('SELECT run_id FROM messages WHERE id = ?').get([stop.messageId]),
  );
  assert.equal(row?.['run_id'], runId);
  assert.equal(count(s, 'runs'), 1);
});

test('accept: what is refused, and that only this function writes as the owner', (t) => {
  const s = tempStore(t);
  const threadId = s.thread();
  const m = { deviceId: s.newId('dev'), clientOpId: 'a', threadId, blocks: typed('hi') };
  const accept = (change: object): void =>
    void s.store.tx((tx) => tx.acceptOwnerMessage({ ...m, ...change }));
  assert.throws(() => accept({ threadId: s.newId('thr') }), codeIs('not_found'));
  assert.throws(() => accept({ threadId: s.thread({ archived: true }) }), codeIs('conflict'));
  const text = { type: 'text', text: 'hello', inputKind: 'typed' };
  const range = { start: 0, end: 5, kind: 'pasted' };
  for (const blocks of [
    [],
    [{ type: 'text', text: 'hi' }],
    [{ ...text, ranges: [{ ...range, end: 6 }] }],
    [{ ...text, ranges: [{ ...range, start: 5 }] }],
    [{ ...text, ranges: [{ ...range, start: 0.5 }] }],
    [{ ...text, text: 'x'.repeat(100_001) }],
    [{ type: 'attachment', blob: 'a'.repeat(64), name: 'a', mediaType: 'x/y', size: 1 }],
    [{ type: 'card', cardId: s.newId('crd') }],
  ]) {
    assert.throws(() => accept({ blocks }), codeIs('invalid_argument'), JSON.stringify(blocks).slice(0, 80));
  }
  const bot = { threadId, role: 'bot', source: 'bot', origin: 'agent', blocks: typed('hi') } as const;
  for (const change of [{ origin: 'owner' }, { origin: undefined }, { role: 'owner' }, { source: 'owner' }]) {
    assert.throws(
      () => s.store.tx((tx) => tx.putMessage({ ...bot, ...(change as object) })),
      codeIs('invalid_argument'),
    );
  }
  assert.equal(count(s, 'messages'), 0);
});
