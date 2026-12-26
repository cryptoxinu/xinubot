import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { idMaker } from '../../src/ids.ts';
import type { CardRecord, JsonObject, MessageRecord, Snapshot, ThreadRecord } from '@xinu/proto';
import { proofHolds } from '../../src/gateway/identity.ts';
import { putCard, question } from '../support/cards.ts';
import type { FakeGateway } from '../support/fake-gateway.ts';
import { isTheirs } from '../support/newcomers.ts';
import { paired } from '../support/paired.ts';
import { Refused, type ScriptedDevice, until } from '../support/scripted-client.ts';

const DAY = 86_400_000;

/** Commits this many events that say nothing. */
const fill = (g: FakeGateway, n: number): void =>
  g.host.store.tx((t) => {
    for (let i = 0; i < n; i++) t.append({ type: 'system.resumed', payload: { by: 'dev' } });
  });

interface Mirror {
  threads: Map<string, ThreadRecord>;
  messages: Map<string, MessageRecord>;
  cards: Map<string, CardRecord>;
}

/** What a client holds: its snapshot, if it had one, and every event it applied after it. */
function mirrorOf(d: ScriptedDevice): Mirror {
  const s = d.snapshots.at(-1);
  const m: Mirror = {
    threads: new Map(s?.threads.map((x) => [x.id, x])),
    messages: new Map(s?.messages.map((x) => [x.id, x])),
    cards: new Map(s?.cards.map((x) => [x.id, x])),
  };
  for (const { payload } of d.applied()) {
    const { thread, message, card } = payload as unknown as {
      thread?: ThreadRecord;
      message?: MessageRecord;
      card?: CardRecord;
    };
    if (thread !== undefined) m.threads.set(thread.id, thread);
    if (message !== undefined) m.messages.set(message.id, message);
    if (card?.state === 'open') m.cards.set(card.id, card);
    else if (card !== undefined) m.cards.delete(card.id);
  }
  return m;
}
const plain = (m: Mirror): object =>
  Object.fromEntries(
    Object.entries(m).map(([name, map]: [string, Map<string, unknown>]) => [
      name,
      [...map].sort(([a], [b]) => (a < b ? -1 : 1)),
    ]),
  );

test('sync.snapshot_cases: another epoch, a cursor above the head, and more than 5,000 missing', async (t) => {
  const { g, phone } = await paired(t);
  const page = (after: number, epoch = 1): Promise<JsonObject> =>
    phone.call('GET', `/sync?after=${after}&epoch=${epoch}`);
  const { seq } = g.host.store.head();
  assert.deepEqual((await page(seq))['events'], []);
  await assert.rejects(page(seq + 1), { code: 'snapshot_required' });
  await assert.rejects(page(0, 2), { code: 'snapshot_required' });
  await assert.rejects(page(0, 0), { code: 'snapshot_required' });
  fill(g, 5000);
  const first = await page(seq);
  assert.equal((first['events'] as unknown[]).length, 500);
  assert.deepEqual([first['next'], first['more']], [seq + 500, true]);
  await assert.rejects(page(seq - 1), { code: 'snapshot_required' });

  // On the stream the same three end the socket after the reason.
  for (const at of [{ after: seq + 9999 }, { after: 0 }, { after: seq + 5000, epoch: 7 }]) {
    await phone.connect(at);
    await until(() => phone.closed !== null);
    assert.equal(phone.closed?.code, 4409);
    assert.equal(phone.frames().at(-1)?.frame['code'], 'snapshot_required');
  }
});

test('sync.snapshot_cases: a snapshot and what came after it equal a full replay', async (t) => {
  const { g, phone, add } = await paired(t);
  const mac = await add('mac');
  const threads: string[] = [];
  const talk = async (n: number): Promise<void> => {
    const { thread } = await phone.change('POST', '/threads', { bot: 'primary', space: 'work' });
    const id = (thread as JsonObject)['id'] as string;
    threads.push(id);
    for (let i = 0; i < n; i++) await phone.send(id, `message ${i}`);
    const [a] = [putCard(g, id, question('first')), putCard(g, id, question('second'))];
    await phone.answer(a, { option: 'the red one' });
  };
  await talk(3);
  await mac.snapshot();
  await talk(4);
  await phone.send(threads[0] ?? '', 'one more');
  await mac.sync();
  await phone.sync();
  const [ofMac, ofPhone] = [mirrorOf(mac), mirrorOf(phone)];
  // The one card that the two do not share: the phone is asked about the Mac.
  const about = [...ofPhone.cards.values()].filter((c) => c.kind === 'notice');
  assert.deepEqual(
    about.map((c) => c.kind === 'notice' && c.body.device?.id),
    [mac.id],
  );
  for (const c of about) ofPhone.cards.delete(c.id);
  assert.deepEqual(plain(ofMac), plain(ofPhone));
  assert.equal(mirrorOf(mac).messages.size, 8);
  assert.equal(mirrorOf(mac).cards.size, 2);
  assert.ok(mac.applied().length < phone.applied().length);
});

test('sync.snapshot_paused: a snapshot past the pause still tells of it, and of its end', async (t) => {
  const { phone, add } = await paired(t);
  assert.equal((await phone.snapshot()).paused, false);
  await phone.change('POST', '/pause');
  assert.equal((await phone.snapshot()).paused, true);
  assert.equal(
    (await (await add('mac')).snapshot()).paused,
    true,
    'a device that was not there for the event',
  );
  const authority = phone.own({ kind: 'resume' }) as unknown as JsonObject;
  await phone.change('POST', '/resume', { authority });
  assert.equal((await phone.snapshot()).paused, false);
});

test('sync.epoch_change: the mirror goes, the outbox stays, and nothing old is sent unasked', async (t) => {
  const { g, phone } = await paired(t);
  const thread = g.thread();
  await phone.send(thread, 'before');
  await phone.sync();
  g.host.store.bumpEpoch('restore', 5);
  await assert.rejects(phone.send(thread, 'written before the restore'), { code: 'stale_epoch' });
  assert.equal(phone.outbox().length, 1);
  await assert.rejects(phone.sync(), { code: 'snapshot_required' });
  await phone.connect();
  await until(() => phone.closed?.code === 4409);
  await phone.snapshot();
  assert.equal(phone.epoch, 5);
  assert.deepEqual(phone.applied(), []);
  const [old = ''] = phone.outbox();
  await assert.rejects(phone.resend(old), { code: 'stale_epoch' });
  assert.equal(phone.outbox().length, 1);
  assert.equal(g.rows('SELECT id FROM messages').length, 1);
  await phone.send(thread, 'the owner sent it again');
  assert.equal(g.rows('SELECT id FROM messages').length, 2);
});

test('snapshot.purged_ids: what a client missed by far is in its snapshot, with the proofs', async (t) => {
  const p = await paired(t, { ledger: true });
  const { g, phone, add } = p;
  const mac = await add('mac');
  await isTheirs(p, mac);
  const cli = await add('cli');
  await phone.sync();
  const key = mac.approve?.keyId ?? '';
  g.host.store.tx((tx) => {
    const proof = g.ledger.add('purge', 'fct_1', ['fct_1', 'msg_1']);
    const payload = {
      n: 1,
      tombstoneId: idMaker(g.clock)('tmb'),
      refs: ['fct_1', 'msg_1'],
      seqs: [2, 3],
      proof,
    };
    tx.append({ type: 'purge.applied', payload });
  });
  await mac.change('POST', `/devices/${mac.id}/drop-approval`, { keyId: key });
  await mac.change('POST', `/devices/${cli.id}/revoke`);
  fill(g, 5001);
  await assert.rejects(phone.sync(), { code: 'snapshot_required' });
  const { missed, ledgerN } = await phone.snapshot(0);
  assert.equal(ledgerN, 3);
  assert.deepEqual(
    missed.map((m) => [m.n, m.kind, m.id, m.refs]),
    [
      [1, 'purge', 'fct_1', ['fct_1', 'msg_1']],
      [2, 'key', key, [mac.id]],
      [3, 'device', cli.id, []],
    ],
  );
  assert.deepEqual(missed[0]?.seqs, [2, 3]);
  for (const { kind, id, refs, proof } of missed) {
    assert.ok(proofHolds({ v: 1, kind, id, refs }, proof, [g.identity.publicKey]), id);
  }
  assert.deepEqual(
    (await phone.snapshot(2)).missed.map((m) => m.n),
    [3],
  );
});

test('snapshot.runs: the runs that have not ended come with it, those of a private chat only to its device', async (t) => {
  const { g, phone, add } = await paired(t);
  const mac = await add('mac');
  const [works, waits, done] = [g.thread(), g.thread(), g.thread()];
  const hidden = g.thread({ privateTo: phone.id });
  for (const id of [works, waits, done, hidden]) await phone.send(id, 'hello');
  const set = (thread: string, sql: string): void =>
    g.host.store.tx((x) => void x.prepare(`UPDATE runs SET ${sql} WHERE thread_id = ?`).run([thread]));
  set(waits, "state = 'needs_owner', state_reason = 'asks first', needs = 'approval'");
  set(done, "state = 'succeeded'");
  const run = (thread: string): { id: string; at: number } => {
    const [row] = g.rows('SELECT id, created_at FROM runs WHERE thread_id = ?', thread);
    return { id: String(row?.['id']), at: Number(row?.['created_at']) };
  };
  const { runs } = await mac.snapshot();
  assert.deepEqual(runs, [
    { threadId: works, startedAt: run(works).at, run: { runId: run(works).id, state: 'queued' } },
    {
      ...{ threadId: waits, startedAt: run(waits).at },
      run: { runId: run(waits).id, state: 'needs_owner', reason: 'asks first', needs: 'approval' },
    },
  ]);
  assert.deepEqual(
    (await phone.snapshot()).runs.map((r) => r.threadId),
    [works, waits, hidden],
  );
});

test('snapshot.bounded: of a long ledger and a long list of bots no part reads more than it hands out', async (t) => {
  const BOTS = 256 * 1024;
  const bots = Array.from({ length: 5000 }, (_, i) => ({
    ...{ slug: `bot-${i}`, name: 'b'.repeat(100), state: 'active' as const },
    ...{ primary: i === 0, spaces: [] },
  }));
  const { g, phone } = await paired(t, {
    ledger: true,
    wire: (h) => h.provide('botList', { list: () => bots }),
  });
  for (let i = 0; i < 6000; i++) g.ledger.add('key', `key_${i}`, [phone.id]);
  const first = (await phone.call('GET', '/snapshot?ledger=0')) as unknown as Snapshot;
  assert.ok(first.next !== null);
  assert.ok(g.ledger.handed <= first.missed.length + 100, `${g.ledger.handed} for ${first.missed.length}`);
  g.ledger.handed = 0;
  // One line comes after the cut and is not in it.
  const whole = phone.snapshot(0);
  await until(() => g.ledger.handed > 0);
  g.ledger.add('key', 'too-late', []);
  const s = await whole;
  assert.deepEqual([s.ledgerN, s.missed.length, s.missed.at(-1)?.id], [6000, 6000, 'key_5999']);
  assert.ok(g.ledger.handed <= 6000 + 300, `${g.ledger.handed} in all`);
  g.ledger.handed = 0;
  assert.deepEqual((await phone.snapshot(6000)).missed.length, 1);
  assert.equal(g.ledger.handed, 1);

  // The bots alone stay in memory, so they have a size.
  assert.ok(Buffer.byteLength(JSON.stringify(s.bots)) <= BOTS);
  assert.deepEqual(s.bots, bots.slice(0, s.bots.length));
  assert.ok(Buffer.byteLength(JSON.stringify(bots.slice(0, s.bots.length + 1))) > BOTS);
  assert.ok(g.f.lines.some((l) => l.includes('gateway.too_many_bots')));
});

test('sync.next_expected: the time of the port, or null', async (t) => {
  let at: number | null = 1_800_000_500_000;
  const { phone } = await paired(t, { wire: (h) => h.provide('nextDelivery', { at: () => at }) });
  const both = async (d = phone): Promise<unknown[]> => [
    (await d.call('GET', '/sync?after=0&epoch=1'))['nextExpectedAt'],
    (await d.call('GET', '/snapshot'))['nextExpectedAt'],
  ];
  assert.deepEqual(await both(), [at, at]);
  at = null;
  assert.deepEqual(await both(), [null, null]);
  const other = await paired(t);
  assert.deepEqual(await both(other.phone), [null, null]);
});

test('sync.next_expected: a pause before a planned stop says when the Mac is back', async (t) => {
  const later = 1_900_000_000_000;
  const { g, phone } = await paired(t, {
    realEngine: true,
    wire: (h) => h.provide('nextDelivery', { at: () => later }),
  });
  const both = async (): Promise<unknown[]> => [
    (await phone.call('GET', '/sync?after=0&epoch=1'))['nextExpectedAt'],
    (await phone.call('GET', '/snapshot'))['nextExpectedAt'],
  ];
  const pause = async (minutes: number): Promise<number> => {
    const at = g.clock.now() + minutes * 60_000;
    const ended = g.host.port('engine').pause('host', at);
    await g.clock.advance(2000);
    await ended;
    return at;
  };
  assert.deepEqual(await both(), [later, later]);
  const at = await pause(10);
  assert.deepEqual(await both(), [at, at]);
  await g.restart();
  assert.deepEqual(await both(), [at, at], 'the Mac came back, still paused');
  await g.host.port('engine').resume('host');
  assert.deepEqual(await both(), [later, later]);

  await pause(5);
  await g.clock.advance(5 * 60_000);
  assert.deepEqual(await both(), [later, later], 'the time has passed');
});

test('two_devices.long_silence: eight days by cursor, thirty-one without a mirror by snapshot', async (t) => {
  const p = await paired(t, { ledger: true });
  const { g, phone, add } = p;
  const mac = await add('mac');
  await isTheirs(p, mac);
  await mac.sync();
  const thread = g.thread();
  for (let day = 0; day < 8; day++) {
    await phone.send(thread, `day ${day}`);
    fill(g, 100);
    await g.clock.advance(DAY);
  }
  const before = mac.cursor;
  await mac.sync();
  assert.equal(mac.cursor, g.host.store.head().seq);
  assert.ok(mac.applied().length > before + 800);

  const resume = mac.own({ kind: 'resume' });
  for (let week = 0; week < 5; week++) {
    fill(g, 1200);
    await g.clock.advance(7 * DAY);
  }
  const late = mac.change('POST', '/resume', { authority: resume as unknown as JsonObject });
  await assert.rejects(late, { code: 'approval_expired' });
  await assert.rejects(mac.sync(), { code: 'snapshot_required' });
  const s = await mac.snapshot();
  assert.equal(s.messages.length, 8);
  await mac.sync();
  assert.deepEqual(mac.applied(), []);

  // A device that comes two days after a restore hands in what it kept before it reads anything.
  g.host.store.bumpEpoch('restore', 2);
  await g.clock.advance(2 * DAY);
  const second = await add('phone');
  g.ledger.waits.add(second.id);
  await assert.rejects(second.snapshot(), { code: 'conflict' });
  const refs = ['fct_9'];
  const proof = g.ledger.add('purge', 'fct_9', refs);
  const entry = { kind: 'purge', id: 'fct_9', refs, proof: { ...proof } };
  const answer = await second.call('POST', '/sync/ledger', { entries: [entry] });
  assert.deepEqual(answer, { applied: ['fct_9'], open: [] });
  assert.equal(g.ledger.applied.length, 1);
  assert.ok((await second.snapshot(0)).missed.some((m) => m.id === 'fct_9'));
});

const MB = 1024 * 1024;
/** Room for what stands around the rows. */
const LIMIT = MB + 1000;
const say = (g: FakeGateway, threadId: string, text: string): void =>
  g.host.store.tx((t) =>
    t.putMessage({
      ...{ threadId, role: 'bot', source: 'bot', origin: 'agent' },
      blocks: [{ type: 'text', text }],
    }),
  );

test('sync.page_bytes: a page ends before a megabyte, at a whole event, and nothing is left out', async (t) => {
  const { g, phone } = await paired(t);
  const thread = g.thread();
  // Two bytes for each letter, so that characters and bytes differ.
  for (let i = 0; i < 15; i++) say(g, thread, `${i} ${'é'.repeat(99_000)}`);
  fill(g, 700);
  g.host.store.tx((x) => x.append({ type: 'system.resumed', payload: { by: 'z'.repeat(MB - 1100) } }));
  fill(g, 3);
  const sizes: [number, number][] = [];
  for (let after = 0, more = true; more;) {
    const page = await phone.raw('GET', `/sync?after=${after}&epoch=1`);
    const { events, next } = page.body as unknown as { events: { seq: number }[]; next: number };
    assert.equal(events.at(-1)?.seq, next);
    assert.equal(events[0]?.seq, after + 1);
    sizes.push([events.length, page.bytes.length]);
    after = next;
    more = page.body['more'] === true;
  }
  assert.ok(
    sizes.every(([n, bytes]) => n <= 500 && bytes <= LIMIT),
    JSON.stringify(sizes),
  );
  assert.equal(
    sizes.reduce((sum, [n]) => sum + n, 0),
    g.host.store.head().seq,
  );

  const older = await phone.raw('GET', `/threads/${thread}/events?limit=100`);
  assert.ok(older.bytes.length <= LIMIT, `${older.bytes.length} bytes of older history`);
  assert.equal(older.body['more'], true);
});

test('snapshot.parts: one cut in bounded parts, whatever is written meanwhile', async (t) => {
  const { g, phone, add } = await paired(t);
  const mac = await add('mac');
  const threads = Array.from({ length: 4 }, () => g.thread());
  for (const id of threads) for (let i = 0; i < 6; i++) say(g, id, `${i} ${'x'.repeat(90_000)}`);
  putCard(g, threads[0] ?? '', question());
  const part = (token: string, d = phone): ReturnType<ScriptedDevice['raw']> =>
    d.raw('GET', `/snapshot?part=${token}`);
  const first = await phone.raw('GET', '/snapshot');
  const all = [first];
  const seen = g.host.store.head().seq;
  for (let next = first.body['next']; typeof next === 'string'; next = all.at(-1)?.body['next']) {
    say(g, threads[0] ?? '', 'after the cut');
    const once = await part(next);
    // An answer that was lost is asked for again.
    assert.deepEqual((await part(next)).body, once.body);
    all.push(once);
  }
  assert.ok(all.length >= 3, `${all.length} parts`);
  for (const p of all) {
    assert.ok(p.bytes.length <= LIMIT, `${p.bytes.length} bytes`);
    assert.equal(p.body['seq'], seen);
  }
  const messages = all.flatMap((p) => p.body['messages'] as { id: string }[]);
  assert.equal(new Set(messages.map((m) => m.id)).size, 24);
  assert.ok(!JSON.stringify(messages).includes('after the cut'));
  // With the talk and the card that ask whose the Mac is.
  assert.equal(all.flatMap((p) => p.body['threads'] as unknown[]).length, threads.length + 1);
  assert.equal(all.flatMap((p) => p.body['cards'] as unknown[]).length, 2);
  await phone.snapshot();
  await phone.sync();
  assert.equal(mirrorOf(phone).messages.size, 24 + all.length - 1);

  // A cut belongs to one device, lives in memory only and does not outlive a purge.
  const refused = async (token: unknown, d = phone): Promise<void> => {
    const answer = await part(token as string, d);
    assert.throws(
      () => {
        throw new Refused(answer);
      },
      { code: 'snapshot_required' },
    );
  };
  const token = async (): Promise<unknown> => (await phone.raw('GET', '/snapshot')).body['next'];
  await refused(await token(), mac);
  const purged = await token();
  g.host.store.tx((x) => {
    const proof = { keyId: 'k', sig: 's' };
    const payload = { n: 1, tombstoneId: idMaker(g.clock)('tmb'), refs: ['msg_1'], seqs: [2], proof };
    x.append({ type: 'purge.applied', payload });
  });
  await refused(purged);
  const late = await token();
  await g.clock.advance(10 * 60_000);
  await refused(late);
  const before = await token();
  await g.restart();
  await refused(before);
});

test('snapshot.converges: whatever changes between two parts, the events after the cut settle it', async (t) => {
  const { g, phone, add } = await paired(t);
  const mac = await add('mac');
  const threads = Array.from({ length: 3 }, () => g.thread());
  const key = `unsent:${threads[0] ?? ''}`;
  const value = (text: string): JsonObject => ({ text, ranges: [], attachments: [] });
  const cards = Array.from({ length: 12 }, (_, i) =>
    putCard(g, threads[i % 3] ?? '', question(`${i} ${'x'.repeat(200_000)}`)),
  );
  for (const id of threads) for (let i = 0; i < 60; i++) say(g, id, `${i} ${'x'.repeat(20_000)}`);
  await mac.putState(key, value('before'), 0);
  await phone.sync();
  let next: string | null = null;
  const parts: Snapshot[] = [];
  do {
    const path = next === null ? '/snapshot' : `/snapshot?part=${next}`;
    const part = (await phone.call('GET', path)) as unknown as Snapshot;
    parts.push(part);
    next = part.next;
    // One that the client has, one that it does not have yet, and one that is new.
    await mac.answer(cards.shift() ?? '', { option: 'the red one' });
    await mac.answer(cards.pop() ?? '', { option: 'the red one' });
    putCard(g, threads[1] ?? '', question('new'));
    say(g, threads[2] ?? '', 'new');
    await mac.putState(key, value(`version ${parts.length}`), parts.length);
  } while (next !== null && cards.length > 1);
  assert.ok(parts.length > 3, `${parts.length} parts`);
  while (next !== null) {
    const part = (await phone.call('GET', `/snapshot?part=${next}`)) as unknown as Snapshot;
    parts.push(part);
    next = part.next;
  }
  const [first] = parts;
  assert.ok(first !== undefined);
  assert.ok(parts.every((p) => p.seq === first.seq && p.stateSeq === first.stateSeq));
  const whole = {
    ...first,
    threads: parts.flatMap((p) => p.threads),
    cards: parts.flatMap((p) => p.cards),
    messages: parts.flatMap((p) => p.messages),
    state: parts.flatMap((p) => p.state),
  };
  assert.equal(new Set(whole.messages.map((m) => m.id)).size, whole.messages.length);
  assert.equal(whole.messages.length, 150, 'the last fifty of each thread');
  const full = mirrorOf(phone);
  await phone.sync();
  const later = mirrorOf(phone);
  phone.take(whole);
  await phone.sync();
  const settled = mirrorOf(phone);
  assert.deepEqual([...settled.cards].sort(), [...later.cards].sort());
  assert.equal(settled.threads.size, threads.length + 1, 'and the talk that asks whose the Mac is');
  for (const [id, m] of settled.messages) assert.deepEqual(m, later.messages.get(id));
  for (const id of later.messages.keys()) assert.ok(full.messages.has(id) || settled.messages.has(id), id);
  await phone.readState();
  await mac.readState(0);
  assert.deepEqual(phone.state(), mac.state());
});

test('snapshot.memory: a cut holds no content, however much there is to send', async (t) => {
  setFlagsFromString('--expose-gc');
  const gc = runInNewContext('gc') as () => void;
  const { g, phone } = await paired(t);
  for (let n = 0; n < 6; n++) {
    const id = g.thread();
    for (let i = 0; i < 50; i++) say(g, id, `${i} ${'x'.repeat(100_000 - 4)}`);
  }
  await phone.raw('GET', '/inbox');
  gc();
  const before = process.memoryUsage().heapUsed;
  const { next } = (await phone.raw('GET', '/snapshot')).body;
  gc();
  const kept = (process.memoryUsage().heapUsed - before) / MB;
  t.diagnostic(`${kept.toFixed(1)} MB kept of 29`);
  assert.equal(typeof next, 'string');
  assert.ok(kept < 5, `${kept.toFixed(1)} MB`);
});

test('snapshot.restarts: a client whose cut is gone begins again, and gives up in the end', async (t) => {
  const { g, phone } = await paired(t);
  for (let i = 0; i < 30; i++) say(g, g.thread(), 'x'.repeat(90_000));
  const raw = phone.raw.bind(phone);
  let breaks = 1;
  phone.raw = async (method, path, ...rest) => {
    if (path.includes('part=') && breaks-- > 0) await raw('GET', '/snapshot');
    return raw(method, path, ...rest);
  };
  assert.equal((await phone.snapshot()).messages.length, 30);
  breaks = Number.POSITIVE_INFINITY;
  await assert.rejects(phone.snapshot(), { code: 'snapshot_required' });
});

test('snapshot.newest: what came last in a long talk is in the snapshot, also when the clock was put back before it', async (t) => {
  const { g, phone } = await paired(t);
  const id = g.thread();
  for (let i = 0; i < 60; i++) say(g, id, `message ${i}`);
  // Behind the messages, and not behind the start of the daemon, whose requests it would refuse.
  g.host.store.tx((x) => x.prepare('UPDATE messages SET created_at = created_at + 60000').run([]));
  say(g, id, 'the newest');
  await phone.snapshot();
  const texts = (phone.snapshots.at(-1)?.messages ?? []).flatMap((m) =>
    m.blocks.flatMap((b) => (b.type === 'text' ? [b.text] : [])),
  );
  assert.deepEqual(texts, [...Array.from({ length: 49 }, (_, i) => `message ${i + 11}`), 'the newest']);
});
