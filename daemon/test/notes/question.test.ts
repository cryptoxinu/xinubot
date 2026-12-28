import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import type { NotesSaid } from '../../src/gateway/notes.ts';
import { type FakeNotes, type NotesDesk, notesDesk, opened } from '../support/fake-notes.ts';
import { until } from '../support/scripted-client.ts';

const LOOK = { what: 'look' } as const;
const ask = (
  { d }: NotesDesk,
  mac: FakeNotes,
  o: { threadId?: string; signal?: AbortSignal } = {},
): Promise<NotesSaid> =>
  d.host.port('ownerNotes').ask({
    ...{ mac: mac.device.id, question: LOOK, signal: o.signal ?? new AbortController().signal },
    ...(o.threadId === undefined ? {} : { threadId: o.threadId }),
  });
const isAsked = (mac: FakeNotes, n = 1): Promise<void> =>
  until(() => mac.asked.length === n, `the Mac is asked ${n} times`);

/** Observe just the synchronous enqueue, before the Mac is asked. No GC or test port is needed. */
function queued(t: TestContext, mac: string, send: () => Promise<NotesSaid>) {
  const { mock } = t.mock.method(Map.prototype as Map<unknown, unknown>, 'set');
  try {
    const answer = send();
    const line = mock.calls.find((c) => c.arguments[0] === mac)?.result;
    assert.ok(line);
    const tail = line.get(mac);
    assert.ok(tail instanceof Promise);
    return { answer, line, tail };
  } finally {
    mock.restore();
  }
}

test('notes.queue_answer: only the caller receives the text and the idle Mac leaves the queue', async (t) => {
  const x = await notesDesk(t);
  const mac = x.mac.device.id;
  const note = x.mac.notes[0] ?? assert.fail();
  const { answer, line, tail } = queued(t, mac, () =>
    x.d.host.port('ownerNotes').ask({
      mac,
      question: { what: 'get', accounts: [note.account], id: note.id },
      signal: new AbortController().signal,
    }),
  );
  const said = await answer;
  assert.ok(typeof said === 'object');
  assert.equal(said.text, note.text);
  assert.equal(await tail, undefined, 'the queue carries completion alone');
  assert.equal(line.has(mac), false);
});

test('notes.queue_error: a rejected question clears its turn and the next one still runs', async (t) => {
  const x = await notesDesk(t);
  const mac = x.mac.device.id;
  const port = x.d.host.port('ownerNotes');
  const fail = (): never => {
    throw new Error('cannot list the Macs');
  };
  t.mock.method(port, 'macs', fail, { times: 1 });
  const { answer, line, tail } = queued(t, mac, () => ask(x, x.mac));
  const next = ask(x, x.mac);
  const last = line.get(mac);
  assert.ok(last instanceof Promise && last !== tail);
  await assert.rejects(answer, /cannot list the Macs/);
  assert.equal(await tail, undefined);
  assert.equal(line.get(mac), last);
  assert.equal(typeof (await next), 'object');
  await last;
  assert.equal(line.has(mac), false);
  assert.equal(x.mac.asked.length, 1);
});

test('notes.one_mac: only the Mac that is asked hears the question, and only it can answer, once', async (t) => {
  const x = await notesDesk(t);
  const other = await x.another();
  await x.d.phone.connect();
  x.mac.says = 'silent';
  const said = ask(x, x.mac);
  await isAsked(x.mac);
  const { askId } = x.mac.asked[0] ?? assert.fail();
  await assert.rejects(other.answer({ askId }), { code: 'not_found' });
  await assert.rejects(x.d.phone.call('POST', '/notes/answers', { askId }), { code: 'not_found' });
  await x.mac.answer({ askId, accounts: [] });
  assert.deepEqual(await said, { askId, accounts: [] });
  await assert.rejects(x.mac.answer({ askId, accounts: [] }), { code: 'not_found' }, 'only once');
  assert.deepEqual([other.asked.length, x.d.phone.frames('notes.asked').length], [0, 0]);
  assert.deepEqual(
    x.d.rows("SELECT seq FROM events WHERE type LIKE 'notes.%'"),
    [],
    'the question is live and stands in no log of events',
  );
});

test('notes.closed_midway: the app is closed while the Mac is asked, and nobody waits for the rest of the time', async (t) => {
  const x = await notesDesk(t);
  x.mac.says = 'silent';
  const said = ask(x, x.mac);
  await isAsked(x.mac);
  x.mac.device.drop();
  await until(() => !x.d.host.port('presence').connected(x.mac.device.id), 'the app is closed');
  await x.d.waited(5000);
  assert.equal(await said, 'left');
  assert.equal(await ask(x, x.mac), 'away');
  // Only the network has changed.
  await opened(x.d, x.mac.device);
  const again = ask(x, x.mac);
  await isAsked(x.mac, 2);
  x.mac.device.drop();
  await until(() => !x.d.host.port('presence').connected(x.mac.device.id), 'the stream has ended');
  await opened(x.d, x.mac.device);
  await x.d.waited(5000);
  const { askId } = x.mac.asked[1] ?? assert.fail();
  await x.mac.answer({ askId, accounts: [] });
  assert.deepEqual(await again, { askId, accounts: [] });
});

test('notes.one_at_a_time: a Mac gets the next question when it has answered the one before', async (t) => {
  const x = await notesDesk(t);
  x.mac.says = 'silent';
  const stop = new AbortController();
  const mac = x.mac.device.id;
  const { answer: first, line, tail } = queued(t, mac, () => ask(x, x.mac, { signal: stop.signal }));
  const skipped = ask(x, x.mac, { signal: AbortSignal.abort() });
  const second = ask(x, x.mac);
  const last = line.get(mac);
  assert.ok(last instanceof Promise && last !== tail);
  await isAsked(x.mac);
  stop.abort();
  assert.equal(await first, 'stopped');
  assert.equal(await skipped, 'stopped');
  await isAsked(x.mac, 2);
  const current = line.get(mac);
  const { askId } = x.mac.asked[1] ?? assert.fail();
  await x.mac.answer({ askId });
  assert.deepEqual(await second, { askId });
  await last;
  assert.equal(await tail, undefined);
  assert.equal(current, last);
  assert.equal(line.has(mac), false);
});

test('notes.private: a talk that is kept from the Mac asks it nothing', async (t) => {
  const x = await notesDesk(t);
  const thread = await x.d.thread();
  x.d.store.tx((tx) =>
    tx.prepare('UPDATE threads SET private_to = ? WHERE id = ?').run([x.d.phone.id, thread]),
  );
  assert.equal(await ask(x, x.mac, { threadId: thread }), 'private');
  assert.equal(x.mac.asked.length, 0);
  assert.notEqual(await ask(x, x.mac, { threadId: await x.d.thread() }), 'private');
});

test('notes.not_yet_theirs: a new Mac that nobody has said is the owner’s, or one that was removed, is asked nothing', async (t) => {
  const x = await notesDesk(t);
  const newer = await x.another(false);
  const macs = x.d.store.readTx((r) => x.d.host.port('ownerNotes').macs(r)).filter((m) => m.isOpen);
  assert.deepEqual(
    macs.map((m) => m.name),
    ['Desk'],
  );
  assert.equal(await ask(x, newer), 'away');
  x.d.store.tx((tx) =>
    tx.prepare("UPDATE devices SET state = 'revoked' WHERE id = ?").run([x.mac.device.id]),
  );
  assert.equal(await ask(x, x.mac), 'away');
  assert.deepEqual([x.mac.asked.length, newer.asked.length], [0, 0]);
});
