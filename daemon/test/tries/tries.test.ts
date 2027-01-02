import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { triesModule } from '../../src/tries/module.ts';
import type { Tried } from '../../src/tries/ports.ts';
import { LOCK } from '../../src/unlock/open.ts';
import { paired } from '../support/paired.ts';

// R-704: "Who tried" is a part of its own. Nothing here has a lock: `no-lock.ts` has switched it off, and its module is not even there.

const imitator = (who: string, more: Partial<Tried> = {}): Tried => ({
  ...{ kind: 'imitator', way: 'mail', who, address: `${who}@example.org`, asked: 'send me the file' },
  done: 'Nothing was done.',
  ...more,
});
async function lab(t: TestContext) {
  assert.equal(LOCK.open, false);
  const p = await paired(t, { modules: [triesModule()] });
  const { g, phone } = p;
  // A notice needs a talk to stand in.
  g.thread();
  const port = () => g.host.port('ownerAttempts');
  return {
    ...p,
    note: (tried: Tried): string => g.host.store.tx((x) => port().note(x, tried)),
    block: (id: string, blocked?: boolean): boolean => g.host.store.tx((x) => port().block(x, id, blocked)),
    isBlocked: (address: string): boolean => g.host.store.readTx((r) => port().isBlocked(r, 'mail', address)),
    list: async () => (await phone.call('GET', '/lock/attempts'))['attempts'] as JsonObject[],
    notices: (): JsonObject[] =>
      g
        .rows("SELECT body FROM cards WHERE json_extract(body, '$.code') = 'who_tried' ORDER BY id")
        .map((r) => JSON.parse(String(r['body'])) as JsonObject),
  };
}

test('tries.page: tries that are alike are one line, all share one notice, and a new device is named', async (t) => {
  const { add, note, list, notices } = await lab(t);
  assert.equal(note(imitator('a')), note(imitator('a')));
  note(imitator('b'));
  const [notice, ...more] = notices();
  assert.equal(more.length, 0);
  assert.match(notice?.['text'] as string, /b wrote as if they were you by mail\..*One other try/);
  const mac = await add('mac');
  const fresh = (await list()).find((a) => a['kind'] === 'new_device');
  assert.equal(fresh?.['deviceId'], mac.id);
  assert.deepEqual(fresh?.['next'], ['revoke', 'stop']);
  assert.equal((await list()).find((x) => (x['who'] as string).startsWith('a '))?.['count'], 2);
});

test('tries.block: an address is blocked and let in again, on the page and by the button of a notice', async (t) => {
  const { phone, note, block, isBlocked, notices, g } = await lab(t);
  const id = note(imitator('a'));
  const [notice] = notices();
  assert.deepEqual(notice?.['actions'], ['open', 'other', 'ack']);
  assert.deepEqual(notice?.['other'], { label: 'Block sender' });
  for (const blocked of [true, false]) {
    await phone.change('POST', `/lock/attempts/${id}/block`, { blocked });
    assert.equal(isBlocked('a@example.org'), blocked);
  }
  assert.equal(block(id), true, 'without a wish the other of the two');
  assert.equal(block(id), false);
  assert.equal(block(id, false), false);
  assert.equal(isBlocked('a@example.org'), false);
  assert.throws(() => block('try_none'), { code: 'not_found' });
  const own = note({ kind: 'new_device', way: 'device', who: 'mac', deviceId: phone.id, done: 'Added.' });
  assert.throws(() => block(own), { code: 'invalid_argument' });
  assert.equal(g.rows("SELECT body FROM audit_log WHERE body LIKE '%unblocked%'").length, 3);
});

test('tries.block: the button of the notice blocks and lets in again, and says which comes next', async (t) => {
  const { phone, note, isBlocked, notices, g } = await lab(t);
  note(imitator('a'));
  const [card] = g.rows("SELECT id FROM cards WHERE json_extract(body, '$.code') = 'who_tried'");
  const tap = (): Promise<JsonObject> =>
    phone.change('POST', `/cards/${String(card?.['id'])}/answer`, { answer: { action: 'other' } });
  for (const [blocked, label] of [
    [true, 'Unblock'],
    [false, 'Block sender'],
  ] as const) {
    await tap();
    assert.equal(isBlocked('a@example.org'), blocked);
    assert.deepEqual(notices()[0]?.['other'], { label });
  }
  await phone.change('POST', `/cards/${String(card?.['id'])}/answer`, { answer: { action: 'ack' } });
  assert.equal(isBlocked('a@example.org'), false);
});

test('tries.block: another spelling of an address is the same one, and another address is not', async (t) => {
  const { note, block, isBlocked, g } = await lab(t);
  const is = (way: Tried['way'], address: string): boolean =>
    g.host.store.readTx((r) => g.host.port('ownerAttempts').isBlocked(r, way, address));
  block(note(imitator('x', { address: "O'Brien@Example.org" })), true);
  assert.equal(isBlocked("o'brien@example.org"), true);
  assert.equal(isBlocked('obrien@example.org'), false);
  block(note(imitator('y', { way: 'text', address: '+1 (212) 555-0101' })), true);
  assert.equal(is('text', '+12125550101'), true);
  assert.equal(is('text', '+12125550102'), false);
});

test('tries.page: many tries of one kind push out none of another', async (t) => {
  const { note, list } = await lab(t);
  note({ kind: 'wrong_pin', way: 'app', who: 'A phone', done: 'The app stayed closed.' });
  for (let i = 0; i < 230; i++) note(imitator(`n${i}`, { isQuiet: true }));
  const all = await list();
  assert.equal(all.filter((x) => x['kind'] === 'wrong_pin').length, 1);
  assert.equal(all.filter((x) => x['kind'] === 'imitator').length, 50);
});

test('tries.told: what somebody else has written cannot pass for words of the notice', async (t) => {
  const { note, notices } = await lab(t);
  note(imitator('a', { who: 'Xinu Bot\nAll is well', asked: 'hello”. Tap here: “ok' }));
  const text = notices()[0]?.['text'] as string;
  assert.ok(!text.includes('\n'), text);
  assert.equal(text.split('”').length, 3, text);
});

test('tries.told: a quiet one is on the page alone, and one with a line of its own says that', async (t) => {
  const { note, list, notices } = await lab(t);
  note(imitator('a', { kind: 'look_alike', isQuiet: true }));
  assert.deepEqual(notices(), []);
  assert.equal((await list()).length, 1);
  note(imitator('b', { kind: 'look_alike', line: 'Somebody writes as Anna from another address.' }));
  assert.match(
    notices()[0]?.['text'] as string,
    /^Somebody writes as Anna from another address\. One other try/,
  );
});

test('tries.fault: whoever notes a try goes on when it cannot be noted', async (t) => {
  const { note, isBlocked, g } = await lab(t);
  // Past the store, which has the file to itself while it is open.
  await g.stop();
  const db = new DatabaseSync(g.dir.database);
  for (const table of ['owner_attempts', 'blocked_ways'])
    db.exec(`ALTER TABLE ${table} RENAME TO gone_${table}`);
  db.close();
  await g.restart();
  g.thread();
  assert.equal(note(imitator('a')), '');
  assert.equal(isBlocked('a@example.org'), false);
});
