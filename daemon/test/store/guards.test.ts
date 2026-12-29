import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { test } from 'node:test';
import type { MessageBlock } from '@xinu/proto';
import { FileBlobStore } from '../../src/store/blobs.ts';
import { XinuError } from '../../src/errors.ts';
import type { EventRow, NewCard, OwnerStateRow, Tx } from '../../src/store/index.ts';
import { DEVICE, NO_LABELS, type TempStore, codeIs, tempStore, typed } from '../support/temp-store.ts';

const MAX_TEXT = 100_000;
const TABLES = ['messages', 'messages_fts', 'runs', 'events', 'cards', 'blobs'];
const counts = (s: TempStore): number[] =>
  s.store.readTx((r) => TABLES.map((x) => Number(r.prepare(`SELECT count(*) AS n FROM ${x}`).get()?.['n'])));
const missing: MessageBlock = {
  ...{ type: 'attachment', blob: 'b'.repeat(64), name: 'gone', mediaType: 'text/plain', size: 1 },
  inputKind: 'attached',
};

test('accept.limits: text that grows past the limit when it is cleaned is refused, and nothing is written', (t) => {
  const s = tempStore(t);
  const threadId = s.thread();
  const secret = ' login code 4821 and 5678';
  const grown = s.store.tx((tx) => tx.clean(secret, null)).length;
  assert.ok(grown > secret.length);
  const text = (cleanLength: number): string => 'x'.repeat(cleanLength - grown) + secret;
  let n = 0;
  const send = (blocks: MessageBlock[]): unknown =>
    s.store.tx((tx) =>
      tx.acceptOwnerMessage({ deviceId: DEVICE, clientOpId: `op-${n++}`, threadId, blocks }),
    );
  const before = counts(s);
  assert.ok(text(MAX_TEXT + 1).length < MAX_TEXT);
  const said = (words: string): unknown =>
    s.store.tx((tx) => {
      const about = { threadId, role: 'bot', source: 'bot', origin: 'agent' } as const;
      tx.putMessage({ ...about, blocks: [{ type: 'text', text: words }] });
    });
  assert.throws(() => said(text(MAX_TEXT + 1)), codeIs('invalid_argument'));
  assert.throws(() => send(typed('x'.repeat(MAX_TEXT + 1))), codeIs('invalid_argument'));
  // Nothing is cleaned in the owner's own words: what the intake left there is refused.
  assert.throws(() => send(typed(text(MAX_TEXT))), codeIs('intake_missed'));
  const key = `unsent:${threadId}`;
  const keep = (value: { text: string; attachments?: MessageBlock[] }): unknown =>
    s.store.tx((tx) => tx.putState({ key, value: value as never, deviceId: DEVICE }));
  assert.throws(() => keep({ text: text(MAX_TEXT + 1) }), codeIs('invalid_argument'));
  assert.throws(
    () => keep({ text: '', attachments: new Array<MessageBlock>(101).fill(missing) }),
    codeIs('invalid_argument'),
  );
  assert.deepEqual(counts(s), before);
  assert.deepEqual(s.store.ownerState({ after: 0 }), []);
  keep({ text: text(MAX_TEXT) });
  said(text(MAX_TEXT));
  const [created] = s.store.readEvents({ after: 0, limit: 1 });
  const { message } = created?.payload as { message: { blocks: { text: string }[] } };
  assert.equal(message.blocks[0]?.text.length, MAX_TEXT);
});

test('accept.limits: a sign-in code after an order number is kept nowhere, and the order number stays', (t) => {
  const s = tempStore(t);
  const threadId = s.thread();
  const blocks = typed('The verification code for order 738291 is 4821');
  const about = { threadId, role: 'bot', source: 'bot', origin: 'agent' } as const;
  s.store.tx((tx) => tx.putMessage({ ...about, blocks }));
  const found = (word: string): number =>
    s.store.readTx((r) =>
      Number(
        r.prepare('SELECT count(*) AS n FROM messages_fts WHERE messages_fts MATCH ?').get([word])?.['n'],
      ),
    );
  assert.deepEqual([found('738291'), found('4821')], [1, 0]);
  const rows = s.store.readTx((r) => JSON.stringify(r.prepare('SELECT blocks FROM messages').all()));
  for (const kept of [rows, JSON.stringify(s.store.readEvents({ after: 0, limit: 10 }))]) {
    assert.ok(kept.includes('for order 738291 is [removed: one_time_code]'), kept);
    assert.doesNotMatch(kept, /(?<![\w-])4821(?![\w-])/, 'an id may hold the digits, the code stands alone');
  }
});

test('store.whole_operations: one that fails half-way leaves nothing, also when its error is caught', (t) => {
  const s = tempStore(t);
  const threadId = s.thread();
  const about = { threadId, role: 'bot', source: 'bot', origin: 'agent' } as const;
  const key = `unsent:${threadId}`;
  const file = { mediaType: 'text/plain', origin: 'agent', labels: NO_LABELS } as const;
  const bad: [string, (tx: Tx) => unknown][] = [
    [
      'acceptOwnerMessage',
      (tx) =>
        tx.acceptOwnerMessage({
          ...{ deviceId: DEVICE, clientOpId: 'op-0', threadId },
          blocks: [...typed('half'), missing],
        }),
    ],
    ['putMessage', (tx) => tx.putMessage({ ...about, blocks: [...typed('half'), missing] })],
    [
      'putState',
      (tx) =>
        tx.putState({ key, value: { text: 'half', attachments: [missing] } as never, deviceId: DEVICE }),
    ],
    [
      'putCard',
      (tx) =>
        tx.putCard({
          ...{ threadId, createdBy: 'bot', labels: NO_LABELS },
          ...{ kind: 'file', body: { blob: missing.blob, name: 'gone' } },
        }),
    ],
  ];
  const heard: EventRow[] = [];
  const states: OwnerStateRow[] = [];
  s.store.onCommit((events) => heard.push(...events));
  s.store.onState((rows) => states.push(...rows));
  const before = counts(s);
  for (const [name, fn] of bad) {
    assert.throws(() => s.store.tx(fn), codeIs('not_found'), name);
    assert.deepEqual(counts(s), before, `${name}, uncaught`);
    const op = { deviceId: DEVICE, clientOpId: name, route: 'POST /threads', bodyDigest: 'd' } as const;
    const answer = s.store.runOp(op, (tx) => {
      assert.throws(() => fn(tx), codeIs('not_found'), name);
      return { status: 404, response: {} };
    });
    assert.equal(answer.status, 404);
    assert.deepEqual(counts(s), before, `${name}, caught`);
  }
  assert.deepEqual([heard, states], [[], []]);

  // What came before the failed operation, and what comes after it, stays.
  s.store.tx((tx) => {
    tx.putMessage({ ...about, blocks: typed('first') });
    s.blobs.putIn(tx, Buffer.from('first'), file);
    for (const [, fn] of bad) assert.throws(() => fn(tx));
    tx.putMessage({ ...about, blocks: typed('second') });
  });
  assert.deepEqual(
    heard.map((e) => [e.seq, e.type]),
    [
      [1, 'message.created'],
      [2, 'message.created'],
    ],
  );
  assert.deepEqual(readdirSync(s.dir.blobs), [createHash('sha256').update('first').digest('hex')]);
});

test('store.whole_operations: a file that cannot be written leaves no row, also when the error is caught', (t) => {
  const s = tempStore(t);
  const file = { mediaType: 'text/plain', origin: 'agent', labels: NO_LABELS } as const;
  const elsewhere = new FileBlobStore({ dir: `${s.dir.blobs}/none`, store: () => s.store, clock: s.clock });
  s.store.tx((tx) => assert.throws(() => elsewhere.putIn(tx, Buffer.from('lost'), file)));
  assert.equal(counts(s)[TABLES.indexOf('blobs')], 0);
});

test('store.reserved: of a message a module changes only the run that read it, and never the epoch', (t) => {
  const s = tempStore(t);
  const threadId = s.thread();
  const { messageId, runId } = s.store.tx((tx) =>
    tx.acceptOwnerMessage({ deviceId: DEVICE, clientOpId: 'op-1', threadId, blocks: typed('hi') }),
  );
  const row = (): unknown => s.store.readTx((r) => ({ ...r.prepare('SELECT * FROM messages').get() }));
  const before = row() as object;
  for (const column of Object.keys(before).filter((c) => c !== 'run_id')) {
    assert.throws(
      () => s.store.tx((tx) => tx.prepare(`UPDATE messages SET ${column} = NULL`).run()),
      codeIs('invalid_argument'),
      column,
    );
  }
  s.store.tx((tx) => tx.prepare('UPDATE messages SET run_id = ? WHERE id = ?').run([runId, messageId]));
  assert.deepEqual(row(), { ...before, run_id: runId });

  const raise = "UPDATE meta SET value = '2' WHERE key = 'epoch'";
  assert.throws(() => s.store.tx((tx) => tx.prepare(raise).run()), codeIs('invalid_argument'));
  assert.throws(() => s.store.tx((tx) => tx.prepare("DELETE FROM meta WHERE key = 'epoch'").run()));
  assert.equal(s.store.head().epoch, 1);
  s.store.tx((tx) => tx.prepare("UPDATE meta SET value = '0' WHERE key = 'paused'").run());
  assert.equal(s.store.bumpEpoch('restore', Number.MAX_SAFE_INTEGER), Number.MAX_SAFE_INTEGER);
  assert.throws(() => s.store.bumpEpoch('restore', 0), codeIs('invalid_argument'));
  assert.equal(s.store.head().epoch, Number.MAX_SAFE_INTEGER);
  s.store.tx((tx) => tx.prepare("UPDATE meta SET value = '0' WHERE key = 'paused'").run());
});

test('store.reserved: only words that came while the app was closed get an answer, and any other mark stays', (t) => {
  const s = tempStore(t);
  const threadId = s.thread();
  const marks = [undefined, 'session:s1', 'closed:siri', 'closed:mail', 'held:s1', 'denied:siri'];
  const ids = marks.map((proof, i) =>
    s.store.tx((tx) => {
      const said = { deviceId: DEVICE, clientOpId: `op-${i}`, threadId, blocks: typed(`word ${i}`) };
      return tx.acceptOwnerMessage({ ...said, ...(proof === undefined ? {} : { proof }) }).messageId;
    }),
  );
  const answer = (i: number, proof: 'held:s2:siri' | 'denied:mail'): void =>
    s.store.tx((tx) => tx.answerClosed(ids[i] ?? '', proof));
  answer(2, 'held:s2:siri');
  answer(3, 'denied:mail');
  // Also not a second time: a no stays a no.
  for (const i of ids.keys())
    assert.throws(() => answer(i, 'held:s2:siri'), codeIs('conflict'), String(marks[i]));
  assert.deepEqual(
    s.store.readTx((r) =>
      r
        .prepare('SELECT proof FROM messages ORDER BY n')
        .all()
        .map((m) => m['proof']),
    ),
    [null, 'session:s1', 'held:s2:siri', 'denied:mail', 'held:s1', 'denied:siri'],
  );
});

test('store.reserved: what the owner has called theirs they can still take back', (t) => {
  const s = tempStore(t);
  const said = { deviceId: DEVICE, clientOpId: 'op', threadId: s.thread(), blocks: typed('word') };
  const id = s.store.tx((tx) => tx.acceptOwnerMessage({ ...said, proof: 'closed:siri' }).messageId);
  s.store.tx((tx) => {
    tx.answerClosed(id, 'held:s2:siri');
    tx.answerClosed(id, 'denied:siri');
  });
  assert.throws(() => s.store.tx((tx) => tx.answerClosed(id, 'over:siri')), codeIs('conflict'));
});

test('store.read: nothing writes while a read is under way, so it sees one version', (t) => {
  const s = tempStore(t);
  s.thread();
  const threads = (r: Pick<Tx, 'prepare'>): unknown =>
    r.prepare('SELECT count(*) AS n FROM threads').get()?.['n'];
  s.store.readTx((r) => {
    assert.equal(threads(r), 1);
    s.store.readTx((inner) => assert.equal(threads(inner), 1));
    assert.throws(() => s.thread(), codeIs('conflict'));
    assert.equal(threads(r), 1);
  });
  s.store.tx((tx) => {
    assert.throws(() => s.thread(), codeIs('conflict'));
    s.store.readTx(() => assert.throws(() => tx.putMessage({} as never), codeIs('conflict')));
    assert.equal(threads(tx), 1);
  });
  assert.throws(() => s.store.readTx(() => assert.fail('no')), /no/);
  s.thread();
  assert.equal(s.store.readTx(threads), 2);
});

test('events.commit_order: no listener can change what the next one hears', (t) => {
  const s = tempStore(t);
  const threadId = s.thread();
  const heard: string[] = [];
  s.store.onCommit(([e]) => {
    (e?.payload as { by: string }).by = 'changed';
  });
  s.store.onCommit(([e]) => heard.push((e?.payload as { by: string }).by));
  s.store.onState(([r]) => {
    (r?.value as { text: string }).text = 'changed';
  });
  s.store.onState(([r]) => heard.push((r?.value as { text: string }).text));
  const { event, state } = s.store.tx((tx) => ({
    event: tx.append({ type: 'system.paused', payload: { by: 'owner' } }),
    state: tx.putState({ key: `unsent:${threadId}`, value: { text: 'words' }, deviceId: DEVICE }),
  }));
  assert.deepEqual(heard, ['owner', 'words']);
  assert.deepEqual([event.payload, state.value], [{ by: 'owner' }, { text: 'words' }]);
});

test('events.commit_order: an edit inside the transaction does not reach a listener', (t) => {
  const s = tempStore(t);
  const threadId = s.thread();
  const heard: unknown[] = [];
  s.store.onCommit((events) => heard.push(events[0]?.payload));
  s.store.onState((rows) => heard.push(rows[0]?.value));
  s.store.tx((tx) => {
    const event = tx.append({ type: 'system.paused', payload: { by: 'owner' } });
    const state = tx.putState({ key: `unsent:${threadId}`, value: { text: 'words' }, deviceId: DEVICE });
    assert.throws(() => ((event.payload as { by: string }).by = 'changed'), TypeError);
    assert.throws(() => ((state.value as { text: string }).text = 'changed'), TypeError);
    assert.throws(() => (event.seq = 9), TypeError);
  });
  assert.deepEqual(heard, [{ by: 'owner' }, { text: 'words' }]);
  assert.deepEqual(s.store.readEvents({ after: 0, limit: 1 })[0]?.payload, { by: 'owner' });
});

test('item.size: a message, a card, a state or an event above a megabyte is refused, whatever its letters', (t) => {
  const s = tempStore(t);
  const threadId = s.thread();
  const refused = (fn: (tx: Tx) => unknown): void =>
    assert.throws(
      () => s.store.tx(fn),
      (e) =>
        e instanceof XinuError && e.code === 'invalid_argument' && e.details?.['maxBytes'] === 1024 * 1024,
    );
  // Three bytes for each letter: four such blocks fit and hold less than a million letters.
  const blocks = (n: number): MessageBlock[] =>
    Array.from({ length: n }, () => ({ type: 'text', text: '€'.repeat(80_000) }));
  const about = { threadId, role: 'bot', source: 'bot', origin: 'agent' } as const;
  s.store.tx((tx) => tx.putMessage({ ...about, blocks: blocks(4) }));
  refused((tx) => tx.putMessage({ ...about, blocks: blocks(5) }));
  const card = (text: string): NewCard => ({
    ...{ threadId, createdBy: 'engine', labels: NO_LABELS, kind: 'question' },
    body: { prompt: text, allowFreeText: true },
  });
  // A card has room left for its answer.
  refused((tx) => tx.putCard(card('x'.repeat(1024 * 1024 - 1000))));
  const id = s.store.tx((tx) => tx.putCard(card('x'.repeat(1024 * 1024 - 5000))));
  s.store.tx((tx) => tx.updateCard(id, { state: 'resolved', resolvedBy: DEVICE }));
  const attachments = Array.from({ length: 5 }, () => 'x'.repeat(250_000));
  refused((tx) => tx.putState({ key: 'roster', value: { attachments }, deviceId: DEVICE }));
  refused((tx) => tx.append({ type: 'system.resumed', payload: { by: '€'.repeat(400_000) } }));
  assert.equal(
    s.store.readEvents({ after: 0, limit: 10 }).filter((e) => e.type === 'message.created').length,
    1,
  );
});
