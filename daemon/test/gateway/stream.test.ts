import assert from 'node:assert/strict';
import { setImmediate as turn } from 'node:timers/promises';
import { type TestContext, test } from 'node:test';
import type { WebSocket } from 'ws';
import type { HouseFrame } from '@xinu/proto';
import type { Device } from '../../src/gateway/devices.ts';
import { PresenceBook } from '../../src/gateway/presence.ts';
import { Streams } from '../../src/gateway/stream.ts';
import { idMaker } from '../../src/ids.ts';
import { MAX_ITEM_BYTES, openOf } from '../../src/store/index.ts';
import { sayMetric } from '../../../evals/src/say.ts';
import { putCard, question } from '../support/cards.ts';
import type { FakeGateway } from '../support/fake-gateway.ts';
import { HeldSocket } from '../support/held-socket.ts';
import { paired } from '../support/paired.ts';
import { until } from '../support/scripted-client.ts';

const event = (g: FakeGateway, by = 'dev'): void =>
  g.host.store.tx((t) => void t.append({ type: 'system.resumed', payload: { by } }));
const delta = (g: FakeGateway, threadId: string, text: string, messageId = 'msg_1'): void =>
  g.host.port('deltas').push({ threadId, messageId, blockIndex: 0, text });

test('stream.join_has_no_hole: what is committed during a replay arrives once', async (t) => {
  const { g, phone, add } = await paired(t);
  const mac = await add('mac');
  for (let i = 0; i < 4000; i++) event(g);
  let on = true;
  const writer = (async () => {
    while (on) {
      event(g);
      await turn();
      await turn();
    }
  })();
  // Each time from the start, so that the join falls at another place.
  for (let i = 0; i < 5; i++) {
    const from = g.host.store.head().seq - 700 * (i + 1);
    for (const d of [phone, mac]) {
      d.cursor = from;
      await d.connect();
    }
    const goal = g.host.store.head().seq + 50;
    await until(() => phone.cursor >= goal && mac.cursor >= goal);
    phone.drop();
    mac.drop();
  }
  on = false;
  await writer;
  // A repeat or a hole is a fault of the client, thrown at the end of the test.
  assert.deepEqual(phone.faults, []);
  await phone.sync();
  assert.equal(phone.cursor, g.host.store.head().seq);
});

test('stream.slow_client: text is dropped first, then the socket closes, and nobody else waits', async (t) => {
  const { g, phone, add } = await paired(t);
  const mac = await add('mac');
  const asked = g.host.store.head().seq;
  const thread = g.thread();
  await phone.sync();
  await mac.sync();
  await phone.connect();
  await mac.connect();
  event(g);
  await until(() => phone.frames().length > 0 && mac.frames().length > 0);
  phone.ws?.pause();
  const text = 'x'.repeat(64 * 1024);
  let pushed = 0;
  // Far more than any buffer of the system between the two takes.
  for (; pushed < 400; pushed++) {
    delta(g, thread, text);
    if (pushed % 20 === 0) await until(() => mac.frames('message.delta').length === pushed + 1);
  }
  event(g, 'after the text');
  await until(() => mac.applied().at(-1)?.payload !== undefined && mac.cursor === g.host.store.head().seq);
  assert.equal(mac.frames('message.delta').length, pushed);
  assert.equal(phone.closed, null, 'text alone never ends a socket');
  phone.ws?.resume();
  await until(() => phone.cursor === mac.cursor);
  assert.ok(phone.frames('message.delta').length < pushed, 'some of the text was dropped');

  phone.ws?.pause();
  const big = 'y'.repeat(60_000);
  for (let i = 0; i < 300; i++) {
    event(g, big);
    if (i % 20 === 19) await until(() => mac.cursor === g.host.store.head().seq);
  }
  phone.ws?.resume();
  await until(() => phone.closed !== null);
  assert.deepEqual(phone.closed, { code: 4408 });
  assert.ok(phone.cursor < mac.cursor);
  await phone.resume();
  await until(() => phone.cursor === mac.cursor);
  // Of the enrolment of the Mac, and of the question whose it is, only the phone is told.
  const same = (d: typeof phone): unknown[] => d.applied().filter((e) => e.seq > asked);
  assert.ok(same(phone).length > 300);
  assert.deepEqual(same(phone), same(mac));
});

test('stream.deltas: joined for 50 ms or 1 KB, never stored, and gone once the block is there', async (t) => {
  const { g, phone } = await paired(t);
  const thread = g.thread();
  await phone.sync();
  await phone.connect();
  event(g);
  await until(() => phone.frames().length > 0);
  const texts = (): string[] =>
    phone.frames('message.delta').map(({ frame }) => (frame['payload'] as { text: string }).text);
  for (const s of ['pa', 'pa', 'ya']) delta(g, thread, s);
  await g.clock.advance(49);
  assert.deepEqual(texts(), []);
  await g.clock.advance(1);
  await until(() => texts().length === 1);
  assert.deepEqual(texts(), ['papaya']);
  delta(g, thread, 'x'.repeat(1000));
  delta(g, thread, 'x'.repeat(24));
  await until(() => texts().length === 2);

  const id = idMaker(g.clock)('msg');
  delta(g, thread, 'too late', id);
  g.host.store.tx((tx) =>
    tx.append({
      type: 'message.block',
      threadId: thread,
      payload: { messageId: id, blockIndex: 0, block: { type: 'text', text: 'the whole' } },
    }),
  );
  await g.clock.advance(100);
  event(g);
  await until(() => phone.cursor === g.host.store.head().seq);
  assert.equal(texts().length, 2);
  assert.ok(!JSON.stringify(g.rows('SELECT payload FROM events')).includes('papaya'));
});

test('stream.restart: text that does not count any more goes from each device at once, also what still waited', async (t) => {
  const { g, phone } = await paired(t);
  const [thread, id] = [g.thread(), idMaker(g.clock)('msg')];
  await phone.sync();
  await phone.connect();
  event(g);
  await until(() => phone.frames().length > 0);
  const told = (): unknown[] => phone.frames('message.delta').map(({ frame }) => frame['payload']);
  delta(g, thread, "I'd rather", id);
  await g.clock.advance(50);
  await until(() => told().length === 1);
  delta(g, thread, ' not', id);
  g.host.port('deltas').restart({ threadId: thread, messageId: id });
  await until(() => told().length === 2);
  assert.deepEqual(told()[1], { messageId: id, blockIndex: 0, text: '', restart: true });
  await g.clock.advance(100);
  assert.equal(told().length, 2, 'what had not gone out does not follow it');
  assert.ok(!JSON.stringify(g.rows('SELECT payload FROM events')).includes('restart'));
});

test('stream.commit_order: a live stream gets a commit and what a hook of it writes', async (t) => {
  const { g, phone } = await paired(t);
  await phone.sync();
  await phone.connect();
  await until(() => phone.frames().length > 0);
  const paused = { type: 'system.paused', payload: { by: 'owner' } } as const;
  const from = g.host.store.head().seq;
  g.host.store.tx((tx) => {
    tx.append(paused);
    openOf(tx).afterCommit.push(() => g.host.store.tx((t2) => t2.append(paused)));
  });
  await g.clock.advance(100);
  await until(() => phone.cursor >= from + 2);
  const seqs = phone.frames().map(({ frame }) => Number(frame['seq']));
  assert.deepEqual(
    seqs.filter((n) => n > from),
    [from + 1, from + 2],
  );
});

test('stream.first_frame: due in five seconds, signed with the key of the device', async (t) => {
  const { g, phone } = await paired(t);
  await phone.connect({ silent: true });
  await g.clock.advance(4999);
  assert.equal(phone.closed, null);
  await g.clock.advance(1);
  await until(() => phone.closed !== null);
  assert.deepEqual(phone.closed, { code: 1008 });
  for (const words of ['{}', 'no json', JSON.stringify({ epoch: 1, after: 0, signature: 'AAAA' })]) {
    await phone.connect({ silent: true });
    phone.ws?.send(words);
    await until(() => phone.closed !== null);
    assert.equal(phone.closed?.code, 1008, words);
  }
  assert.deepEqual(phone.frames(), []);
});

test('stream.alive: pinged every fifteen seconds, and dead after forty-five without an answer', async (t) => {
  const { g, phone } = await paired(t);
  await phone.connect();
  await until(() => phone.cursor > 0);
  assert.equal(phone.frames()[0]?.frame['type'], 'ping', 'the first frame says that the stream is open');
  for (let i = 1; i <= 4; i++) {
    await g.clock.advance(15_000);
    await until(() => phone.frames('ping').length === 1 + i);
  }
  assert.equal(phone.closed, null);
  phone.ws?.pause();
  await g.clock.advance(60_000);
  await until(() => g.host.port('devices').list()[0]?.presence === 'offline');
});

test('stream.alive: offline forty-five seconds after the last sign of life, not at the next ping', async (t) => {
  const { g, phone } = await paired(t);
  const presence = (): string | undefined => g.host.port('devices').list()[0]?.presence;
  await phone.connect();
  await until(() => phone.cursor > 0);
  await g.clock.advance(1000);
  phone.presence('active');
  await until(() => presence() === 'active');
  phone.ws?.pause();
  await g.clock.advance(44_999);
  assert.equal(presence(), 'active');
  await g.clock.advance(1);
  await until(() => presence() === 'offline');
});

test('stream.deltas: who joins in the middle of a block gets the text from then on', async (t) => {
  const { g, phone, add } = await paired(t);
  const mac = await add('mac');
  const thread = g.thread();
  const texts = (d: typeof phone): string[] =>
    d.frames('message.delta').map(({ frame }) => (frame['payload'] as { text: string }).text);
  await mac.sync();
  await mac.connect();
  event(g);
  await until(() => mac.cursor === g.host.store.head().seq);
  delta(g, thread, 'before-');
  await phone.connect();
  await until(() => phone.cursor === g.host.store.head().seq);
  // One more commit that arrives live shows that the join is over.
  event(g);
  await until(() => phone.cursor === g.host.store.head().seq);
  delta(g, thread, 'after');
  await g.clock.advance(50);
  await until(() => texts(phone).length > 0 && texts(mac).length > 0);
  assert.deepEqual([texts(phone), texts(mac)], [['after'], ['before-after']]);
});

test('stream.large_events: a gap of many megabytes, with events of the largest size, arrives whole', async (t) => {
  const { g, phone } = await paired(t);
  for (let i = 0; i < 30; i++) event(g, 'y'.repeat(100_000));
  for (let i = 0; i < 5; i++) event(g, 'z'.repeat(MAX_ITEM_BYTES - 1100));
  event(g, 'the last');
  await phone.connect();
  await until(() => phone.closed !== null || phone.cursor === g.host.store.head().seq, 'the end of the gap');
  assert.equal(phone.closed, null);
  event(g, 'live');
  await until(() => phone.cursor === g.host.store.head().seq);
});

test('state.changed_first: goes ahead of all the text that a slow client has not read', async (t) => {
  const { g, phone } = await paired(t);
  const threadId = g.thread();
  const { socket, streams } = over(t, g, phone.id, g.host.store.head().seq);
  const text = 'x'.repeat(1024);
  for (let i = 0; i < 500; i++) streams.push({ threadId, messageId: 'msg_1', blockIndex: 0, text });
  const key = `read:${threadId}`;
  for (const seq of [1, 2]) g.host.store.tx((tx) => tx.putState({ key, value: { seq }, deviceId: phone.id }));

  const frames: { type: string; payload: { value?: unknown } }[] = [];
  while (socket.sent.length > 0) {
    frames.push(...socket.sent.map((s) => JSON.parse(s.text) as (typeof frames)[number]));
    socket.take();
  }
  const changed = frames.filter((f) => f.type === 'state.changed');
  assert.deepEqual(
    changed.map((f) => f.payload.value),
    [{ seq: 2 }],
    'of one key only the newest is kept',
  );
  const after = frames.slice(frames.findIndex((f) => f.type === 'state.changed'));
  const texts = (of: typeof frames): number => of.filter((f) => f.type === 'message.delta').length;
  assert.equal(texts(frames), 500);
  assert.ok(texts(after) > 400, `it left before ${texts(after)} waiting deltas`);
});

test('stream.states_in_a_gap: what comes live during the gap has its own limit, and is read again as a page', async (t) => {
  const { g, phone, add } = await paired(t);
  const mac = await add('mac');
  for (let i = 0; i < 160; i++) event(g, 'y'.repeat(100_000));
  const keys = Array.from({ length: 24 }, () => `unsent:${g.thread()}`);
  await phone.connect();
  // The phone takes nothing while the other device writes: more than all buffers and the limit hold.
  phone.ws?.pause();
  const text = 'é'.repeat(100_000);
  for (const key of keys) await mac.putState(key, { text, ranges: [], attachments: [] }, 0);
  phone.ws?.resume();
  await until(() => phone.closed !== null || phone.cursor === g.host.store.head().seq, 'the end');
  assert.equal(phone.closed?.code, 4408);
  while (phone.cursor < g.host.store.head().seq) await phone.sync();
  await phone.resume();
  assert.deepEqual(Object.keys(phone.state()).sort(), [...keys].sort());
});

/** A stream over such a socket, from `after` on. */
function over(t: TestContext, g: FakeGateway, id: string, after: number) {
  const presence = new PresenceBook({ clock: () => g.clock, canApprove: () => false });
  const streams = new Streams({ host: g.host, devices: undefined as never, presence });
  t.after(() => streams.close());
  const socket = new HeldSocket();
  streams.open(socket as unknown as WebSocket, { id, kind: 'phone' } as Device, { epoch: 1, after });
  return { socket, streams };
}

/** One at the start of a gap that is larger than the limit by itself. */
async function held(t: TestContext) {
  const { g, phone } = await paired(t);
  for (let i = 0; i < 160; i++) event(g, 'y'.repeat(100_000));
  const { socket } = over(t, g, phone.id, 0);
  /** Three hundred kilobytes under a key of their own. */
  const put = (): void => {
    const value = { text: '€'.repeat(100_000), ranges: [], attachments: [] };
    const key = `unsent:${g.thread()}`;
    g.host.store.tx((tx) => void tx.putState({ key, value, deviceId: phone.id }));
  };
  return { socket, put };
}

test('stream.states_in_a_gap: a state counts until the socket has taken it, and no longer', async (t) => {
  const { socket, put } = await held(t);
  put();
  socket.take();
  assert.ok(socket.sent[0]?.text.includes('state.changed'), 'the first one is in the hands of the socket');
  for (let i = 0; i < 12; i++) put();
  assert.equal(socket.closed, null, 'thirteen are below the limit');
  put();
  assert.equal(socket.closed, 4408);

  const other = await held(t);
  for (let i = 0; i < 30; i++) {
    other.put();
    for (let j = 0; j < 2; j++) other.socket.take();
  }
  assert.equal(other.socket.closed, null, 'nine megabytes, never more than one of them waiting');
});

test('stream.two_places: two questions for the place that wait for one socket both arrive', async (t) => {
  const { g, phone } = await paired(t);
  for (let i = 0; i < 160; i++) event(g, 'y'.repeat(100_000));
  const { socket, streams } = over(t, g, phone.id, 0);
  const asks = ['one', 'two'].map((askId) => ({
    ...{ askId, runId: `run_${askId}`, purpose: 'weather', revision: 1, until: 9e12 },
  }));
  for (const payload of asks) streams.ask(phone.id, { type: 'place.asked', payload } as never);
  const isAsk = ({ text }: { text: string }): boolean => text.includes('"place.asked"');
  assert.equal(socket.sent.some(isAsk), false, 'the socket is still busy with something else');
  const came: string[] = [];
  for (let i = 0; i < 10; i++) {
    came.push(...socket.sent.filter(isAsk).map(({ text }) => text));
    socket.take();
  }
  assert.deepEqual(
    came.map((text) => (JSON.parse(text) as { payload: { askId: string } }).payload.askId),
    ['one', 'two'],
  );
});

test('stream.shutdown: the sockets are closed with 1001', async (t) => {
  const { g, phone } = await paired(t);
  await phone.connect();
  await until(() => phone.cursor > 0);
  await g.stop();
  await until(() => phone.closed !== null);
  assert.equal(phone.closed?.code, 1001);
});

test('inbox.after_reconnect: right within two seconds, with no push', async (t) => {
  const { g, phone } = await paired(t);
  const thread = g.thread();
  await phone.connect();
  await until(() => phone.cursor > 0);
  phone.drop();
  const cards = [1, 2, 3].map((n) => putCard(g, thread, question(`question ${n}`)));
  const began = performance.now();
  await phone.resume();
  await until(() => phone.cursor === g.host.store.head().seq);
  const inbox = await phone.call('GET', '/inbox');
  const took = performance.now() - began;
  sayMetric(t, 'inbox.after_reconnect', took);
  assert.ok(took < 2000);
  assert.deepEqual((inbox['cards'] as { id: string }[]).map((c) => c.id).sort(), [...cards].sort());
  const told = phone
    .applied()
    .filter((e) => e.type === 'inbox.changed')
    .at(-1)?.payload;
  assert.deepEqual(told, { counts: inbox['counts'], badge: inbox['badge'] });
});

test('house.camera_look, stream.look: a look goes to the one device, of its pictures only the newest waits, and nothing of it comes after its end', async (t) => {
  const { g, phone, add } = await paired(t);
  const mac = await add('mac');
  for (const d of [phone, mac]) {
    await d.sync();
    await d.connect();
  }
  event(g);
  await until(() => phone.frames().length > 0 && mac.frames().length > 0);
  phone.presence('active');
  const deltas = g.host.port('deltas');
  await until(() => deltas.lookScreen(phone.id) !== undefined);
  const screen = deltas.lookScreen(phone.id);
  assert.ok(screen);
  const look = (n: number, piece: Pick<HouseFrame, 'picture' | 'sound' | 'over'>): void =>
    screen.show({ look: 'look-1', n, ...piece });
  phone.ws?.pause();
  // Far more than any buffer of the system between the two takes.
  const big = 'A'.repeat(512 * 1024);
  let n = 0;
  while (n < 200) {
    look(++n, { picture: `${big}${n}` });
    look(++n, { sound: `voice ${n}` });
    if (n % 20 === 0) await turn();
  }
  look(++n, { over: 'closed' });
  event(g, 'after the look');
  phone.ws?.resume();
  await until(() => phone.cursor === g.host.store.head().seq);
  assert.equal(phone.closed, null, 'pictures never end the socket');
  const got = phone.frames('house.frame').map((f) => f.frame['payload'] as unknown as HouseFrame);
  assert.deepEqual(got.at(-1), { look: 'look-1', n, over: 'closed' });
  assert.equal(got.filter((f) => f.over !== undefined).length, 1);
  assert.ok(got.length < n / 2, 'most were left out');
  assert.deepEqual(
    got.map((f) => f.n),
    got.map((f) => f.n).sort((a, b) => a - b),
    'and none came late',
  );
  assert.deepEqual(mac.frames('house.frame'), []);
});
