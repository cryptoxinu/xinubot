import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ConnectionChoice } from '@xinu/proto';
import { notesKey } from '../../src/policy/notes-items.ts';
import {
  CLOUD,
  HOUSE,
  OFFICE,
  PLAIN,
  WORK,
  type NotesDesk,
  look,
  notesDesk,
  works,
} from '../support/fake-notes.ts';
import { signs } from '../support/fake-telegram/desk.ts';
import { until } from '../support/scripted-client.ts';

const choices = async (x: NotesDesk, id: string): Promise<ConnectionChoice[]> =>
  (await x.phone.list(`?choices=${id}`)).choices ?? [];
const current = (x: NotesDesk, id: string): unknown => {
  const [row] = x.d.rows("SELECT value FROM policy_items WHERE key = ? AND state = 'in_force'", notesKey(id));
  return row === undefined ? null : JSON.parse(String(row['value']));
};
const named = ({ id, name }: typeof CLOUD) => ({ id, name });
const scope = (x: NotesDesk) => ({
  v: 1,
  mac: { id: x.mac.device.id, name: 'Desk' },
  accounts: [named(CLOUD)],
  folders: [named(HOUSE)],
});

test('notes.before_signing: the owner chooses among accounts and their folders before any proposal', async (t) => {
  const x = await notesDesk(t);
  x.mac.accounts.push(OFFICE);
  x.mac.folders.push(WORK);
  const { id } = await x.phone.add('apple_notes', 'personal');
  assert.equal((await look(x, id)).step?.n, 2);
  assert.equal((await x.phone.view(id))?.pendingId, undefined);
  const found = await choices(x, id);
  assert.deepEqual(
    found.map((c) => [c.id, c.title, c.kind]),
    [
      [x.mac.device.id, 'Desk', 'mac'],
      [CLOUD.id, CLOUD.name, 'account'],
      [PLAIN.id, PLAIN.name, `folder:${CLOUD.id}`],
      [HOUSE.id, HOUSE.name, `folder:${CLOUD.id}`],
      [OFFICE.id, OFFICE.name, 'account'],
      [WORK.id, WORK.name, `folder:${OFFICE.id}`],
    ],
  );
  assert.ok(found.every((c) => c.access !== 'read'));
  assert.equal(current(x, id), null);
  assert.ok(x.mac.asked.every((q) => q.what === 'look'));
  const diff = await signs(x, { kind: 'thing_setting', key: notesKey(id), value: scope(x) });
  assert.match(diff, /in the account "iCloud"\./);
  assert.match(diff, /Only this folder counts: "House"\./);
  assert.doesNotMatch(diff, /Every folder|Exchange/);
  await works(x, id);
  assert.deepEqual(current(x, id), scope(x));
  assert.deepEqual(x.mac.asked.at(-1)?.accounts, [CLOUD.id]);
  assert.deepEqual(x.mac.asked.at(-1)?.folders, [HOUSE.id]);
  const other = await x.phone.add('apple_notes', 'work');
  await look(x, other.id);
  assert.deepEqual(
    (await choices(x, other.id)).map((c) => c.id),
    [x.mac.device.id, OFFICE.id, WORK.id],
  );
});

async function connected(x: NotesDesk): Promise<string> {
  const { id } = await x.phone.add('apple_notes', 'personal');
  await look(x, id);
  await signs(x, { kind: 'thing_setting', key: notesKey(id), value: scope(x) });
  await works(x, id);
  return id;
}

test('notes.repair_folders: a missing folder does not become every folder or take in a new account', async (t) => {
  const x = await notesDesk(t);
  const id = await connected(x);
  x.mac.accounts.push(OFFICE);
  assert.equal((await look(x, id)).status, 'connected', 'checking a working connection is not repair');
  assert.deepEqual(current(x, id), scope(x));
  x.mac.folders = [PLAIN, WORK];
  await assert.rejects(look(x, id), /setup_incomplete/);
  assert.equal((await x.phone.view(id))?.reason, 'setup_incomplete');
  assert.equal((await look(x, id)).step?.n, 2);
  assert.equal((await x.phone.view(id))?.pendingId, undefined);
  const found = await choices(x, id);
  assert.deepEqual(
    found.filter((c) => c.access === 'read').map((c) => c.id),
    [CLOUD.id],
  );
  assert.deepEqual(current(x, id), scope(x));
  x.mac.folders.push(HOUSE);
  assert.deepEqual(
    (await choices(x, id)).filter((c) => c.access === 'read').map((c) => c.id),
    [CLOUD.id, HOUSE.id],
  );
  assert.equal((await look(x, id)).status, 'ready');
  assert.equal((await look(x, id)).status, 'connected');
  assert.deepEqual(current(x, id), scope(x));
});

test('notes.repair_mac: matching ids on another Mac confer no permission', async (t) => {
  const x = await notesDesk(t);
  const id = await connected(x);
  const other = await x.another();
  x.d.store.tx((tx) =>
    tx.prepare("UPDATE devices SET state = 'revoked' WHERE id = ?").run([x.mac.device.id]),
  );
  await assert.rejects(look(x, id));
  await until(
    () => x.d.rows('SELECT state FROM accounts WHERE id = ?', id)[0]?.['state'] === 'needs_sign_in',
    'needs repair',
  );
  assert.equal((await look(x, id)).step?.n, 2);
  assert.equal((await x.phone.view(id))?.pendingId, undefined);
  const found = await choices(x, id);
  assert.equal(found[0]?.id, other.device.id);
  assert.ok(found.every((c) => c.access !== 'read'));
  assert.deepEqual(current(x, id), scope(x));
  const value = { ...scope(x), mac: { id: other.device.id, name: 'Lap' } };
  await signs(x, { kind: 'thing_setting', key: notesKey(id), value });
  await works(x, id);
  assert.deepEqual(current(x, id), value);
});

test('notes.repair_cut: an incomplete list never proposes all folders', async (t) => {
  const x = await notesDesk(t);
  const id = await connected(x);
  x.mac.accounts = [OFFICE];
  await assert.rejects(look(x, id));
  x.mac.accounts = [CLOUD, OFFICE];
  x.mac.folders = [PLAIN, WORK];
  x.mac.more = true;
  assert.equal((await look(x, id)).step?.n, 2);
  assert.equal((await x.phone.view(id))?.pendingId, undefined);
  const found = await choices(x, id);
  assert.equal(found[0]?.kind, 'mac_partial');
  assert.deepEqual(
    found.filter((c) => c.access === 'read').map((c) => c.id),
    [CLOUD.id],
  );
  assert.deepEqual(current(x, id), scope(x));
});

test('notes.repair_first: a folder that disappears under the first signature can be chosen again', async (t) => {
  const x = await notesDesk(t);
  const { id } = await x.phone.add('apple_notes', 'personal');
  await look(x, id);
  assert.ok((await choices(x, id)).some((c) => c.id === HOUSE.id));
  x.mac.folders = [PLAIN];
  await signs(x, { kind: 'thing_setting', key: notesKey(id), value: scope(x) });
  await until(() => x.d.lines.some((l) => l.includes('notes.after_signature')), 'the proof failed');
  assert.equal((await look(x, id)).step?.n, 2);
  assert.equal((await x.phone.view(id))?.pendingId, undefined);
  assert.deepEqual(current(x, id), scope(x));
  const value = { ...scope(x), folders: [named(PLAIN)] };
  await signs(x, { kind: 'thing_setting', key: notesKey(id), value });
  await works(x, id);
  assert.deepEqual(current(x, id), value);
});
