import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validateEventFrame } from '@xinu/proto/validators';
import { XinuError } from '../../src/errors.ts';
import { type EventRow, type NewEvent, openOf } from '../../src/store/index.ts';
import { shippedMigrations } from '../../src/store/migrate.ts';
import { codeIs, randomFrom, tempStore, typed } from '../support/temp-store.ts';

const paused: NewEvent = { type: 'system.paused', payload: { by: 'owner' } };

test('events.upgrade: an ordinary event survives adding the Vault audience column', (t) => {
  const shipped = shippedMigrations();
  const chip = shipped.findIndex((m) => m.name.endsWith('_vault_event_chip.sql'));
  assert.ok(chip > 0);
  const old = tempStore(t, { migrations: shipped.slice(0, chip) });
  const before = old.store.tx((tx) => tx.append(paused));
  old.close();
  const now = tempStore(t, { dir: old.dir });
  assert.deepEqual(now.store.readEvents({ after: before.seq - 1, limit: 1 }), [before]);
  now.raw((db) => {
    const row = db.prepare('SELECT vault_chip_thread FROM events WHERE seq = ?').get(before.seq);
    assert.equal(row?.['vault_chip_thread'], null);
  });
});

test('events.gap_free_property: any mix of appends, rollbacks and threads leaves 1..n and 1..m', (t) => {
  const seed = Number(process.env['XINU_SEED'] ?? Date.now() % 1_000_000);
  t.diagnostic(`seed ${seed}`);
  const random = randomFrom(seed);
  const s = tempStore(t);
  const threads = [s.thread(), s.thread(), s.thread()];
  const heard: number[] = [];
  s.store.onCommit((events) => heard.push(...events.map((e) => e.seq)));
  let wanted = s.store.head().seq;
  const first = wanted;
  const cases = 1_200;
  for (let i = 0; i < cases; i++) {
    const count = random(4);
    const fails = random(3) === 0;
    try {
      s.store.tx((tx) => {
        for (let n = 0; n < count; n++) {
          const threadId = threads[random(4)];
          tx.append({ ...paused, ...(threadId === undefined ? {} : { threadId }) });
        }
        if (fails) throw new Error('on purpose');
      });
      wanted += count;
    } catch (e) {
      assert.equal((e as Error).message, 'on purpose');
    }
    assert.equal(s.store.head().seq, wanted, `case ${i}, seed ${seed}`);
  }
  const all = s.store.readEvents({ after: 0, limit: 10_000 });
  assert.deepEqual(
    all.map((e) => e.seq),
    Array.from({ length: wanted }, (_, i) => i + 1),
  );
  assert.deepEqual(heard, all.map((e) => e.seq).slice(first));
  for (const threadId of threads) {
    const own = s.store.readEvents({ after: 0, limit: 10_000, threadId });
    assert.ok(own.length > 100);
    assert.deepEqual(
      own.map((e) => e.tseq),
      own.map((_, i) => i + 1),
    );
  }
});

test('events.commit_order: listeners hear committed events only, once, in order, also when one writes or throws', (t) => {
  const s = tempStore(t);
  const heard: EventRow[][] = [];
  s.store.onCommit(() => {
    throw new XinuError('timeout', 'a listener failed');
  });
  s.store.onCommit((events) => {
    if (events.length === 2) s.store.tx((tx) => tx.append(paused));
  });
  const stop = s.store.onCommit((events) => heard.push(events));
  s.store.tx((tx) => {
    tx.append(paused);
    tx.append(paused);
    assert.equal(heard.length, 0);
  });
  assert.throws(() =>
    s.store.tx((tx) => {
      tx.append(paused);
      throw new Error('no');
    }),
  );
  assert.deepEqual(
    heard.map((h) => h.map((e) => e.seq)),
    [[1, 2], [3]],
  );
  stop();
  s.store.tx((tx) => tx.append(paused));
  assert.equal(heard.length, 2);
  assert.ok(s.lines.some((l) => l.includes('store.listener') && l.includes('a listener failed')));
});

test('events.commit_order: what a hook of a commit writes is told behind that commit', (t) => {
  const s = tempStore(t);
  const heard: number[][] = [];
  s.store.onCommit((events) => heard.push(events.map((e) => e.seq)));
  let before: number | null = null;
  s.store.tx((tx) => {
    tx.append(paused);
    openOf(tx).afterCommit.push(() => {
      s.store.tx((t2) => {
        t2.append(paused);
        openOf(t2).afterCommit.push(() => s.store.tx((t3) => t3.append(paused)));
      });
      // The files of the commit are settled before anybody hears of it.
      before = heard.length;
    });
  });
  assert.deepEqual([heard, before], [[[1], [2], [3]], 0]);
});

test('events.append_only: the database refuses a delete and every update but that of the payload', (t) => {
  const s = tempStore(t);
  s.store.tx((tx) => tx.append(paused));
  assert.throws(() => s.store.tx((tx) => tx.prepare('DELETE FROM events')), codeIs('invalid_argument'));
  s.raw((db) => {
    assert.throws(() => db.exec('DELETE FROM events'), /append-only/);
    for (const c of ['seq', 'thread_id', 'tseq', 'type', 'at', 'created_at', 'vault_chip_thread']) {
      assert.throws(() => db.exec(`UPDATE events SET ${c} = ${c}`), /append-only/, c);
    }
    db.exec(`UPDATE events SET payload = '{"withheld":true}'`);
  });
});

test('audit_log.append_only: only body and salt can change, for the purge', (t) => {
  const s = tempStore(t);
  s.store.tx((tx) =>
    tx.prepare(`INSERT INTO audit_log VALUES (1, 'p', 'h', 'k', '{}', 's', 'd', 1, 1)`).run(),
  );
  s.raw((db) => {
    assert.throws(() => db.exec('DELETE FROM audit_log'), /append-only/);
    for (const c of ['n', 'prev_hash', 'hash', 'kind', 'body_digest', 'at', 'created_at']) {
      assert.throws(() => db.exec(`UPDATE audit_log SET ${c} = ${c}`), /append-only/, c);
    }
    // A purge leaves its marker, and nothing else can stand in the place of what was done.
    assert.throws(() => db.exec(`UPDATE audit_log SET body = '{}', salt = ''`), /append-only/);
    db.exec(`UPDATE audit_log SET body = '{"purged":"tmb_1"}', salt = ''`);
  });
});

test('events: a live event is refused, and what is stored has the form that clients expect', (t) => {
  const s = tempStore(t);
  const thread = s.thread();
  const live = { type: 'message.delta', payload: {} } as unknown as NewEvent;
  assert.throws(() => s.store.tx((tx) => tx.append(live)), codeIs('invalid_argument'));
  s.store.tx((tx) => {
    tx.acceptOwnerMessage({
      deviceId: s.newId('dev'),
      clientOpId: 'op-1',
      threadId: thread,
      blocks: typed('hi'),
    });
    tx.putMessage({
      threadId: thread,
      role: 'bot',
      source: 'bot',
      origin: 'agent',
      blocks: [{ type: 'text', text: 'yes' }],
    });
    const card = tx.putCard({
      ...{
        threadId: thread,
        createdBy: 'bot',
        labels: { spaces: [], private: true, untrusted: false, privateSources: [] },
      },
      ...{ kind: 'question', body: { prompt: 'Which one?', allowFreeText: true } },
    });
    tx.updateCard(card, { state: 'resolved', resolvedBy: s.newId('dev') });
  });
  const events = s.store.readEvents({ after: 0, limit: 100 });
  assert.deepEqual(
    events.map((e) => e.type),
    ['message.created', 'run.state', 'message.created', 'card.created', 'card.updated'],
  );
  for (const e of events)
    assert.ok(validateEventFrame(e), `${e.type}: ${JSON.stringify(validateEventFrame.faults)}`);
});
