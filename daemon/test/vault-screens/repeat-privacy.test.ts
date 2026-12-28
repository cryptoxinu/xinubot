import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import type { SyncPage } from '@xinu/proto';
import { putNotice } from '../../src/engine/health.ts';
import { Visibility } from '../../src/gateway/private.ts';
import type { Row, SqlParams, SqlValue, Statement } from '../../src/store/index.ts';
import { chip } from '../../src/vault/chip.ts';
import { onEnd } from '../support/on-end.ts';
import { until } from '../support/scripted-client.ts';
import { says, withPaired } from '../support/strangers.ts';
import { chipsOf, vaultLab } from '../support/vault-lab.ts';
import { vaultOwner } from '../support/vault-owner.ts';

const first = 'netflix.com sam@example.com / Trout77!x';
const next = 'netflix.com sam@example.com / Salmon88!y';
const title = 'Juniper';

async function pair(t: TestContext, privateFirst = true) {
  const x = await vaultLab(t);
  await x.setUp();
  const mac = await x.add('mac');
  const shared = x.g.thread();
  const own = x.g.thread({ privateTo: x.phone.id });
  const original = await x.say(privateFirst ? own : shared, first);
  const id = x.items()[0]?.id ?? '';
  // A name the owner gave this login, absent from the words repeated in the other talk.
  const name = () =>
    x.g.host.store.tx((tx) =>
      tx.prepare("UPDATE vault_items SET title = ?, title_by = 'owner' WHERE id = ?").run([title, id]),
    );
  const path = `/vault/items/${id}`;
  const sees = async () => (await mac.raw('GET', path)).status;
  return { x, mac, own, shared, id, original, path, sees, name };
}

test('vault.repeat: the pending save stays private live and on replay after a confirmed repeat', async (t) => {
  const { x, mac, shared, id, sees, name } = await pair(t);
  name();
  await mac.sync();
  await mac.connect();
  const after = mac.cursor;
  const pending = await x.say(shared, first);
  assert.equal(await sees(), 404);
  await x.phone.sync();
  const saved = x.phone
    .applied()
    .find((e) => e.type === 'vault.saved' && e.payload.messageId === pending.messageId);
  assert.ok(saved?.type === 'vault.saved');
  assert.deepEqual([saved.payload.how, saved.payload.chip.title], ['pending', title]);
  const head = x.g.host.store.head().seq;
  await until(() => mac.cursor >= head);
  await x.choose(id, 'always', { places: [{ kind: 'site', origin: 'https://netflix.com' }] });
  const repeat = await x.say(shared, first);
  assert.equal(await sees(), 200);
  await x.phone.sync();
  const confirmed = x.phone
    .applied()
    .find((e) => e.type === 'vault.saved' && e.payload.messageId === repeat.messageId);
  assert.ok(confirmed?.type === 'vault.saved');
  const legacy = x.g.host.store.tx((tx) =>
    tx.append({ type: 'vault.saved', threadId: shared, payload: confirmed.payload }),
  );
  await until(() => mac.cursor >= legacy.seq);
  const replay = (await mac.call('GET', `/sync?after=${after}&epoch=${mac.epoch}`)) as unknown as SyncPage;
  for (const events of [mac.applied(), replay.events]) {
    assert.equal(events.find((e) => e.seq === saved.seq)?.type, 'withheld');
    const before = events.filter((e) => e.seq > after && e.seq <= head);
    assert.ok(!JSON.stringify(before).includes(title));
    const same = events.find((e) => e.type === 'vault.saved' && e.payload.messageId === repeat.messageId);
    assert.ok(same?.type === 'vault.saved' && same.payload.how === 'same');
    assert.equal(same.payload.chip.title, title);
    assert.equal(events.find((e) => e.seq === legacy.seq)?.type, 'vault.saved');
  }
});

test('vault.repeat: shared message blocks and the replacement receipt keep no private name', async (t) => {
  const { x, mac, shared, id, name } = await pair(t);
  name();
  const { messageId } = await x.say(shared, next);
  assert.equal(x.items()[0]?.state, 'pending_same');
  const blocks = x.g.rows('SELECT blocks FROM messages WHERE thread_id = ?', shared);
  assert.ok(blocks.length >= 2);
  assert.ok(!JSON.stringify(blocks).includes(title));
  assert.deepEqual(chipsOf(x, messageId), []);
  const visible = (await mac.snapshot()).messages.filter((m) => m.threadId === shared);
  assert.ok(visible.some((m) => m.id === messageId));
  assert.ok(!JSON.stringify(visible).includes(title));
  const own = (await x.phone.snapshot()).messages.find((m) => m.id === messageId);
  assert.deepEqual(
    own?.chips?.map((c) => c.item),
    [id],
  );
});

test('vault.repeat: a legacy threadless pending direct change cannot establish a shared chip', async (t) => {
  const { x, mac, id } = await pair(t);
  await x.phone.change('POST', '/secrets/vault', {
    item: {
      kind: 'login',
      space: 'work',
      site: 'https://netflix.com',
      fields: [
        { name: 'user', value: 'sam@example.com' },
        { name: 'password', value: 'Salmon88!y' },
      ],
    },
  });
  await x.phone.sync();
  const change = x.phone.applied().find((e) => e.type === 'vault.changed' && e.payload.version === 2);
  assert.ok(change?.type === 'vault.changed');
  assert.equal(x.items()[0]?.version, 1);
  const legacy = x.g.host.store.tx((tx) => tx.append({ type: 'vault.changed', payload: change.payload }));
  await mac.sync();
  const live = mac.applied().find((e) => e.seq === legacy.seq)?.type;
  // 0197 leaves a lost message's provenance unknown. The pending direct version still has an empty origin.
  x.g.host.store.tx((tx) =>
    tx.prepare('UPDATE vault_versions SET source_thread = NULL WHERE item_id = ? AND version = 1').run([id]),
  );
  const replay = (await mac.call(
    'GET',
    `/sync?after=${legacy.seq - 1}&epoch=${mac.epoch}`,
  )) as unknown as SyncPage;
  assert.deepEqual([live, replay.events[0]?.type], ['withheld', 'withheld']);
});

for (const privateFirst of [true, false])
  test(`vault.repeat: Put Back leaves the confirmed ${privateFirst ? 'shared' : 'private'} origin`, async (t) => {
    const { x, own, shared, id, original, path, sees } = await pair(t, privateFirst);
    await x.choose(id, 'always');
    const survivor = privateFirst ? shared : own;
    const repeated = await x.say(survivor, first);
    assert.deepEqual(x.g.rows('SELECT how FROM vault_takes WHERE source = ?', repeated.messageId), [
      { how: 'same' },
    ]);
    assert.equal(await sees(), 200);
    await x.phone.change('POST', `${path}/put-back`, { messageId: original.messageId });
    assert.equal(await sees(), privateFirst ? 200 : 404);
    assert.deepEqual(x.g.rows('SELECT source_thread FROM vault_versions WHERE item_id = ?', id), [
      { source_thread: survivor },
    ]);
    assert.equal((await x.phone.raw('GET', path)).status, 200);
  });

for (const privateFirst of [true, false])
  test(`vault.repeat: Undo returns an open renewal to the ${privateFirst ? 'private' : 'shared'} version`, async (t) => {
    const { x, mac, own, shared, id, path } = await pair(t, privateFirst);
    await x.choose(id, 'always');
    const { messageId } = await x.say(privateFirst ? shared : own, next);
    assert.equal(x.items()[0]?.version, 2);
    const renewed = async () => (await mac.call('GET', '/vault/items'))['renewed'];
    assert.deepEqual(await renewed(), privateFirst ? [id] : undefined);
    await x.phone.change('POST', `${path}/put-back`, { messageId, valueOnly: true });
    assert.equal(x.items()[0]?.version, 1);
    assert.deepEqual(await renewed(), privateFirst ? undefined : [id]);
    assert.deepEqual((await x.phone.call('GET', '/vault/items'))['renewed'], [id]);
    const notices = x.g.rows(
      `SELECT h.private_to FROM cards c JOIN threads h ON h.id = c.thread_id
       WHERE c.state = 'open' AND json_extract(c.body, '$.code') = 'vault_new_value'`,
    );
    assert.deepEqual(notices, [{ private_to: privateFirst ? x.phone.id : null }]);
  });

test('vault.repeat: a recorded stand-in stays private in history, edits and snapshots', async (t) => {
  const { x, mac, shared, id, name } = await pair(t);
  name();
  const { messageId } = await x.say(shared, next);
  await x.phone.sync();
  const created = x.phone
    .applied()
    .find((e) => e.type === 'message.created' && e.payload.message.id === messageId);
  assert.ok(created?.type === 'message.created');
  // A message and block edit recorded by the old writer embedded the name beside the shared words.
  const text = `Before [vault: ${title}] after`;
  const range = { kind: 'vault' as const, item: id, start: 7, end: text.indexOf(']') + 1 };
  const blocks = [{ type: 'text' as const, inputKind: 'typed' as const, text, ranges: [range] }];
  const chips = [{ item: id, kind: 'login' as const, title, hint: {} }];
  const message = { ...created.payload.message, blocks, chips };
  const after = x.g.host.store.head().seq;
  x.g.host.store.tx((tx) => {
    tx.rewriteMessage(messageId, blocks);
    tx.append({ type: 'message.created', threadId: shared, payload: { message } });
  });
  const history = (await mac.call('GET', `/threads/${shared}/events`))['events'];
  const replay = (await mac.call('GET', `/sync?after=${after}&epoch=${mac.epoch}`))['events'];
  const snapshot = (await mac.snapshot()).messages.find((m) => m.id === messageId);
  const file = (await mac.call('GET', `/threads/${shared}/file`))['text'];
  for (const part of [history, replay, snapshot, file]) {
    assert.match(JSON.stringify(part), /Before .* after/u);
    assert.ok(!JSON.stringify(part).includes(title));
  }
  const own = (await x.phone.snapshot()).messages.find((m) => m.id === messageId);
  assert.deepEqual(own?.blocks, blocks);
  // A later shared copy makes the current chip visible, but the old name was never shared.
  x.g.host.store.tx((tx) => tx.prepare("UPDATE vault_items SET title = 'Spruce' WHERE id = ?").run([id]));
  await x.choose(id, 'always', { places: [{ kind: 'site', origin: 'https://netflix.com' }] });
  await x.say(shared, first);
  const later = (await mac.call('GET', `/threads/${shared}/events`))['events'];
  assert.match(JSON.stringify(later), /Spruce/u);
  assert.ok(!JSON.stringify(later).includes(title));
});

test('vault.repeat: Put Back cannot widen a legacy pending event or its stand-in', async (t) => {
  const { x, mac, shared, id, original, path, name, sees } = await pair(t);
  name();
  const { messageId } = await x.say(shared, next);
  await x.phone.sync();
  const saved = x.phone.applied().find((e) => e.type === 'vault.saved' && e.payload.messageId === messageId);
  assert.ok(saved?.type === 'vault.saved' && saved.payload.how === 'pending');
  const text = `Before [vault: ${title}] after`;
  const ranges = [{ kind: 'vault' as const, item: id, start: 7, end: text.indexOf(']') + 1 }];
  const legacy = x.g.host.store.tx((tx) => {
    tx.rewriteMessage(messageId, [{ type: 'text', text, ranges }]);
    return tx.append({ type: 'vault.saved', threadId: shared, payload: saved.payload });
  });
  await mac.sync();
  const read = async (device: typeof mac) => {
    const replay = (await device.call(
      'GET',
      `/sync?after=${legacy.seq - 1}&epoch=${device.epoch}`,
    )) as unknown as SyncPage;
    const message = (await device.snapshot()).messages.find((m) => m.id === messageId);
    return [replay.events[0]?.type, JSON.stringify(message).includes(title)];
  };
  assert.deepEqual(await read(mac), ['withheld', false]);
  await x.choose(id, 'always', { places: [{ kind: 'site', origin: 'https://netflix.com' }] });
  await x.say(shared, first);
  await x.phone.change('POST', `${path}/put-back`, { messageId: original.messageId });
  assert.equal(await sees(), 200);
  assert.deepEqual(await read(x.phone), ['vault.saved', true]);
  assert.deepEqual(await read(mac), ['withheld', false]);
});

test('vault.repeat: a pending take promoted alone keeps its original label audience', async (t) => {
  const { x, mac, shared, id, original, path, name, sees } = await pair(t);
  name();
  const { messageId } = await x.say(shared, next);
  const text = `Before [vault: ${title}] after`;
  const ranges = [{ kind: 'vault' as const, item: id, start: 7, end: text.indexOf(']') + 1 }];
  x.g.host.store.tx((tx) => tx.rewriteMessage(messageId, [{ type: 'text', text, ranges }]));
  await x.phone.change('POST', `${path}/put-back`, { messageId: original.messageId });
  assert.equal(await sees(), 200);
  assert.deepEqual(x.g.rows('SELECT version, how FROM vault_takes WHERE item_id = ?', id), [
    { version: 2, how: 'new' },
  ]);
  for (const device of [x.phone, mac]) {
    const message = (await device.snapshot()).messages.find((m) => m.id === messageId);
    const file = (await device.call('GET', `/threads/${shared}/file`))['text'];
    for (const part of [message, file]) {
      assert.match(JSON.stringify(part), /Before .* after/u);
      assert.equal(JSON.stringify(part).includes(title), device === x.phone);
    }
  }
});

test('daemon.vault_repeat: a shared pending label follows the shared replacement in a snapshot and file', async (t) => {
  const { d, other, threadId } = await withPaired(t, [says('Kept.'), says('Kept.'), says('Kept.')]);
  const owner = vaultOwner(d.phone, d.mac.vault);
  await owner.setUp();
  const own = await d.thread();
  d.store.tx((tx) => tx.prepare('UPDATE threads SET private_to = ? WHERE id = ?').run([d.phone.id, own]));
  await d.ask(own, first);
  const id = String(d.rows('SELECT id FROM vault_items')[0]?.['id']);
  await owner.choose(id, 'always');
  await d.ask(threadId, next);
  d.store.tx((tx) =>
    tx.prepare("UPDATE vault_items SET title = ?, title_by = 'owner' WHERE id = ?").run([title, id]),
  );
  await d.ask(threadId, 'netflix.com sam@example.com / Heron99!z');
  await other.sync();
  const saved = other.applied().find((e) => e.type === 'vault.saved' && e.payload.version === 3);
  assert.ok(saved?.type === 'vault.saved' && saved.payload.how === 'pending');
  assert.equal(saved.payload.chip.title, title);
  const message = (await other.snapshot()).messages.find((m) => m.id === saved.payload.messageId);
  const file = (await other.call('GET', `/threads/${threadId}/file`))['text'];
  assert.ok(typeof file === 'string' && file.includes(title));
  assert.deepEqual(
    message?.chips?.map((c) => c.item),
    [id],
  );
});

test('vault.repeat: a confirmed legacy repeat survives promotion to the original take', async (t) => {
  const { x, mac, shared, id, original, path } = await pair(t);
  await x.choose(id, 'always');
  const { messageId } = await x.say(shared, first);
  await x.phone.sync();
  const saved = x.phone.applied().find((e) => e.type === 'vault.saved' && e.payload.messageId === messageId);
  assert.ok(saved?.type === 'vault.saved' && saved.payload.how === 'same');
  const legacy = x.g.host.store.tx((tx) =>
    tx.append({ type: 'vault.saved', threadId: shared, payload: saved.payload }),
  );
  await x.phone.change('POST', `${path}/put-back`, { messageId: original.messageId });
  assert.deepEqual(x.g.rows('SELECT how FROM vault_takes WHERE source = ?', messageId), [{ how: 'new' }]);
  await mac.sync();
  const event = mac.applied().find((e) => e.seq === legacy.seq);
  const message = (await mac.snapshot()).messages.find((m) => m.id === messageId);
  assert.deepEqual([event?.type, message?.chips?.map((c) => c.item)], ['vault.saved', [id]]);
});

test('daemon.vault_repeat: a shared repeat survives promotion between private devices', async (t) => {
  const { d, other, threadId } = await withPaired(t, [says('Kept.'), says('Kept.'), says('Kept.')]);
  const owner = vaultOwner(d.phone, d.mac.vault);
  await owner.setUp();
  const a = await d.thread();
  const b = await d.thread();
  d.store.tx((tx) => {
    const set = tx.prepare('UPDATE threads SET private_to = ? WHERE id = ?');
    set.run([d.phone.id, a]);
    set.run([other.id, b]);
  });
  const original = await d.phone.send(a, first);
  assert.ok(typeof original['runId'] === 'string' && typeof original['messageId'] === 'string');
  await d.settled(original['runId']);
  const item = String(d.rows('SELECT id FROM vault_items')[0]?.['id']);
  await owner.choose(item, 'always');
  const second = await other.send(b, first);
  assert.ok(typeof second['runId'] === 'string' && typeof second['messageId'] === 'string');
  await d.settled(second['runId']);
  const take = d.rows('SELECT how FROM vault_takes WHERE source = ?', second['messageId']);
  assert.equal(take[0]?.['how'], 'same');
  await d.ask(threadId, first);
  await d.phone.sync();
  const saved = d.phone.applied().find((e) => e.type === 'vault.saved' && e.threadId === threadId);
  assert.ok(saved?.type === 'vault.saved' && saved.payload.how === 'same');
  const { chip, version, messageId } = saved.payload;
  assert.ok(messageId);
  const legacy = d.store.tx((tx) => {
    const repeat = tx.append({ type: 'vault.saved', threadId, payload: saved.payload });
    const change = tx.append({ type: 'vault.changed', payload: { chip, version } });
    return { repeat, change };
  });
  await d.phone.change('POST', `/vault/items/${item}/put-back`, { messageId: original['messageId'] });
  const promoted = d.rows('SELECT source_thread FROM vault_versions WHERE item_id = ?', item);
  assert.equal(promoted[0]?.['source_thread'], b);
  for (const device of [d.phone, other]) {
    const replay = (await device.call(
      'GET',
      `/sync?after=${legacy.repeat.seq - 1}&epoch=${device.epoch}`,
    )) as unknown as SyncPage;
    const messages = (await device.snapshot()).messages;
    assert.ok(messages.some((m) => m.threadId === (device === other ? b : a)));
    assert.ok(!messages.some((m) => m.threadId === (device === other ? a : b)));
    assert.equal(replay.events.find((e) => e.seq === legacy.change.seq)?.type, 'withheld');
    assert.equal(replay.events.find((e) => e.seq === legacy.repeat.seq)?.type, 'vault.saved');
    assert.deepEqual(
      messages.find((m) => m.id === messageId)?.chips?.map((c) => c.item),
      [item],
    );
  }
  // A save whose original talk is lost cannot establish that the repeat was confirmed.
  d.store.tx((tx) => {
    tx.append({ type: 'vault.saved', payload: { chip, version, how: 'new' } });
    for (const device of [d.phone, other]) {
      const view = new Visibility(tx, device.id);
      assert.equal(view.event(legacy.repeat), false);
      assert.equal(view.standIn(item, messageId), false);
    }
  });
});

test('vault.repeat: same-version confirmations visit a bounded number of takes', async (t) => {
  const { x, own, shared, id } = await pair(t);
  await x.choose(id, 'always');
  const count = 32;
  const sources: string[] = [];
  for (let i = 0; i < count; i++)
    sources.push((await x.say(i === count - 1 ? shared : own, first)).messageId);
  const chip = { item: id, kind: 'login' as const, title, hint: {} };
  const repeats = x.g.host.store.tx((tx) =>
    sources.map((messageId, i) =>
      tx.append({
        type: 'vault.saved',
        threadId: i === count - 1 ? shared : own,
        payload: { chip, version: 1, how: 'same', messageId },
      }),
    ),
  );
  const copy = `${x.g.dir.database}.visits`;
  await x.g.host.store.snapshotInto(copy);
  const db = new DatabaseSync(copy, { readOnly: true });
  onEnd(t, () => db.close());
  // Count rows visited inside EXISTS too, even when the outer query returns only one row.
  let visits = 0;
  db.function('visited', () => ++visits);
  db.exec('CREATE TEMP VIEW vault_takes AS SELECT * FROM main.vault_takes WHERE visited()');
  const prepare = (sql: string): Statement => {
    const s = db.prepare(sql);
    const args = (p: SqlParams = []) => {
      assert.ok(Array.isArray(p));
      return p as SqlValue[];
    };
    return {
      get: (p) => s.get(...args(p)) as Row | undefined,
      all: (p) => s.all(...args(p)) as Row[],
      run: () => assert.fail('read only'),
    };
  };
  const view = new Visibility({ prepare }, x.phone.id);
  for (const repeat of repeats) assert.ok(view.event(repeat));
  t.diagnostic(`${visits} takes visited for ${count} repeats`);
  assert.ok(visits > 0 && visits <= 6 * count, `${visits} takes visited for ${count} repeats`);
});

test('vault.repeat: the same read serves two devices and a missing origin ends the evidence', async (t) => {
  const { x, mac, shared, id } = await pair(t);
  const { messageId } = await x.say(shared, next);
  await x.phone.sync();
  const saved = x.phone.applied().find((e) => e.type === 'vault.saved' && e.payload.messageId === messageId);
  assert.ok(saved?.type === 'vault.saved' && saved.payload.how === 'pending');
  x.g.host.store.tx((tx) => {
    const legacy = tx.append({ type: 'vault.saved', threadId: shared, payload: saved.payload });
    const read = () => [x.phone, mac].map((device) => new Visibility(tx, device.id).event(legacy));
    assert.deepEqual(read(), [true, false]);
    tx.prepare('UPDATE vault_versions SET source_thread = NULL WHERE item_id = ? AND version = 1').run([id]);
    assert.deepEqual(read(), [false, false]);
  });
});

test('vault.repeat: projecting legacy changes reads a bounded number of rows per version', async (t) => {
  const { x, mac, id } = await pair(t, false);
  const count = 32;
  const changes = x.g.host.store.tx((tx) => {
    const add = tx.prepare(
      `INSERT INTO vault_versions (item_id, version, envelope, fields, hint, plain, created_at, source_thread)
       VALUES (?, ?, '{}', '[]', '{}', '{}', 5, '')`,
    );
    return Array.from({ length: count }, (_, i) => {
      const version = i + 2;
      add.run([id, version]);
      const chip = { item: id, kind: 'login' as const, title, hint: {} };
      return tx.append({ type: 'vault.changed', payload: { chip, version } });
    });
  });
  x.g.host.store.readTx((r) => {
    let rows = 0;
    const prepare = (sql: string): Statement => {
      const s = r.prepare(sql);
      return {
        ...s,
        get(p) {
          rows++;
          return s.get(p);
        },
        all(p) {
          const result = s.all(p);
          rows += result.length;
          return result;
        },
      };
    };
    const seen = new Visibility({ prepare }, mac.id);
    for (const e of changes) assert.ok(seen.event(e));
    assert.ok(rows <= count * 8, `${rows} rows for ${count} changes`);
  });
});

test('vault.repeat: a confirmed shared repeat stays readable after shared replacement', async (t) => {
  const { x, mac, shared, id, name } = await pair(t);
  name();
  await x.choose(id, 'always', { places: [{ kind: 'site', origin: 'https://netflix.com' }] });
  const { messageId } = await x.say(shared, first);
  await x.phone.sync();
  const saved = x.phone.applied().find((e) => e.type === 'vault.saved' && e.payload.messageId === messageId);
  assert.ok(saved?.type === 'vault.saved' && saved.payload.how === 'same');
  const legacy = x.g.host.store.tx((tx) =>
    tx.append({ type: 'vault.saved', threadId: shared, payload: saved.payload }),
  );
  await x.say(shared, next);
  assert.equal(x.items()[0]?.version, 2);
  await mac.sync();
  const event = mac.applied().find((e) => e.seq === legacy.seq);
  const message = (await mac.snapshot()).messages.find((m) => m.id === messageId);
  assert.deepEqual([event?.type, message?.chips?.map((c) => c.item)], ['vault.saved', [id]]);
});

test('vault.repeat: acknowledging a renewal before Undo leaves it closed', async (t) => {
  const { x, mac, shared, id, path } = await pair(t);
  await x.choose(id, 'always');
  const { messageId } = await x.say(shared, next);
  const notices = () =>
    x.g.rows(
      "SELECT id FROM cards WHERE state = 'open' AND json_extract(body, '$.code') = 'vault_new_value'",
    );
  assert.equal(notices().length, 1);
  await x.phone.answer(String(notices()[0]?.['id']), { action: 'ack' });
  await x.phone.change('POST', `${path}/put-back`, { messageId, valueOnly: true });
  assert.equal(x.items()[0]?.version, 1);
  assert.deepEqual(notices(), []);
  for (const device of [x.phone, mac])
    assert.equal((await device.call('GET', '/vault/items'))['renewed'], undefined);
});

for (const privateFirst of [true, false])
  test(`vault.repeat: restart restores a ${privateFirst ? 'private' : 'shared'} alert`, async (t) => {
    const { x, mac, own, shared, id } = await pair(t, privateFirst);
    // The surviving version already has the right source, but an older app left its reminder elsewhere.
    x.g.host.store.tx((tx) => {
      const value = chip(tx, id);
      assert.ok(value);
      const card = putNotice(tx, {
        threadId: privateFirst ? shared : own,
        code: 'vault_new_value',
        text: 'This was on “Always”.',
        actions: ['open', 'ack'],
        chips: [value],
      });
      assert.ok(card);
    });
    await x.g.restart();
    for (const device of [x.phone, mac]) {
      const visible = device === x.phone || !privateFirst;
      const list = await device.call('GET', '/vault/items');
      assert.deepEqual(list['renewed'], visible ? [id] : undefined);
      const cards = (await device.snapshot()).cards.flatMap((c) =>
        c.kind === 'notice' && c.state === 'open' && c.body.code === 'vault_new_value'
          ? (c.body.chips ?? []).map((value) => [value.item, c.threadId === own])
          : [],
      );
      assert.deepEqual(cards, visible ? [[id, privateFirst]] : []);
    }
  });
