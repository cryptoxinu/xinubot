import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { ConnectionChoice, PolicyPendingAnswer } from '@xinu/proto';
import { parseDocument, stringify } from 'yaml';
import { jobs } from '../../src/engine/registry.ts';
import { notesKey } from '../../src/policy/notes-items.ts';
import {
  CLOUD,
  HOUSE,
  OFFICE,
  PLAIN,
  WORK,
  type NotesDesk,
  allow,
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
const stage = async (x: NotesDesk, id: string, value: ReturnType<typeof scope>) => {
  const items = [{ kind: 'thing_setting', key: notesKey(id), value }];
  return (await x.d.phone.change('POST', '/policy/pending', { items })) as unknown as PolicyPendingAnswer;
};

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
  const pending = await stage(x, id, scope(x));
  assert.match(pending.diff, /Only this folder counts: "House"\./);
  assert.equal(current(x, id), null);
  x.mac.folders = [PLAIN];
  await allow(x, pending);
  await until(() => x.d.lines.some((l) => l.includes('notes.after_signature')), 'the proof failed');
  assert.deepEqual(x.mac.asked.at(-1)?.folders, [HOUSE.id]);
  assert.equal((await x.phone.view(id))?.reason, 'setup_incomplete');
  assert.equal((await look(x, id)).step?.n, 2);
  assert.equal((await x.phone.view(id))?.pendingId, undefined);
  assert.deepEqual(current(x, id), scope(x));
  assert.deepEqual(
    (await choices(x, id)).filter((c) => c.access === 'read').map((c) => c.id),
    [CLOUD.id],
  );
  const value = { ...scope(x), folders: [named(PLAIN)] };
  await allow(x, await stage(x, id, value));
  await works(x, id);
  assert.deepEqual(x.mac.asked.at(-1)?.folders, [PLAIN.id]);
  assert.deepEqual(current(x, id), value);
});

test('notes.same_name: the account travels with the chosen folder through the sheet and proof', async (t) => {
  const x = await notesDesk(t);
  x.mac.accounts.push(OFFICE);
  x.mac.folders = [
    { ...HOUSE, name: 'Receipts' },
    { ...WORK, name: ' Receipts\n' },
  ];
  const { id } = await x.phone.add('apple_notes', 'personal');
  await look(x, id);
  const rows = await choices(x, id);
  const title = (folder: string) => rows.find((c) => c.id === folder)?.title ?? assert.fail();
  assert.equal(title(HOUSE.id), 'Receipts (iCloud)');
  assert.equal(title(WORK.id), 'Receipts (Exchange)');
  const value = {
    ...scope(x),
    accounts: [named(OFFICE)],
    folders: [{ id: WORK.id, name: title(WORK.id) }],
  };
  await assert.rejects(stage(x, id, { ...value, folders: [{ id: HOUSE.id, name: title(WORK.id) }] }), {
    code: 'invalid_argument',
  });
  const pending = await stage(x, id, value);
  assert.match(pending.diff, /Only this folder counts: "Receipts \(Exchange\)"\./);
  assert.doesNotMatch(pending.diff, /iCloud/);
  await allow(x, pending);
  await works(x, id);
  assert.deepEqual(current(x, id), value);
  assert.deepEqual(x.mac.asked.at(-1)?.accounts, [OFFICE.id]);
  assert.deepEqual(x.mac.asked.at(-1)?.folders, [WORK.id]);
});

test('notes.ambiguous: names that look alike on the sheet cannot grant either id', async (t) => {
  const x = await notesDesk(t);
  const { id } = await x.phone.add('apple_notes', 'personal');
  await look(x, id);
  for (const [a, b] of [
    ['Receipts', 'Receipts'],
    ['June\t2025', 'June 2025'],
    ['Cafe\u0301', 'Café'],
    ['Sam"s', "Sam's"],
    ['Mom’s', "Mom's"],
    ['“Home”', "'Home'"],
    ['Home´', 'Home`'],
    ['a'.repeat(120) + '1', 'a'.repeat(120) + '2'],
    ['https://one.example/reset-password', 'https://two.example/reset-password'],
  ] as const) {
    x.mac.folders = [
      { ...PLAIN, name: a },
      { ...HOUSE, name: b },
    ];
    const rows = (await choices(x, id)).slice(2);
    assert.equal(rows.length, 2);
    assert.equal(rows[0]?.title, rows[1]?.title);
    for (const row of rows) {
      assert.doesNotMatch(row.title, /x-coredata|https:|example/);
      assert.equal(row.kind, `ambiguous_folder:${CLOUD.id}`);
      const value = { ...scope(x), folders: [{ id: row.id, name: row.title }] };
      await assert.rejects(stage(x, id, value), { code: 'invalid_argument' });
    }
  }
  x.mac.folders = [PLAIN, HOUSE];
  x.mac.accounts.push({ ...OFFICE, name: 'iCloud\n' });
  const accounts = (await choices(x, id)).filter((c) => c.kind === 'ambiguous_account');
  assert.deepEqual(
    accounts.map((a) => a.id),
    [CLOUD.id, OFFICE.id],
  );
  await assert.rejects(stage(x, id, scope(x)), { code: 'invalid_argument' });
  assert.equal(current(x, id), null);
  assert.equal((await x.phone.view(id))?.pendingId, undefined);
});

test('notes.renamed: an existing connection cannot add an ambiguous id under its old name', async (t) => {
  const x = await notesDesk(t);
  const id = await connected(x);
  x.mac.folders = [HOUSE, { ...PLAIN, name: HOUSE.name }];
  const changed = { ...scope(x), folders: [named(PLAIN)] };
  await assert.rejects(stage(x, id, changed), { code: 'invalid_argument' });
  assert.deepEqual(current(x, id), scope(x));
});

test('notes.repair_changed: a working row proves the new signature and reopens a lost selection', async (t) => {
  const x = await notesDesk(t);
  const id = await connected(x);
  const value = { ...scope(x), folders: [named(PLAIN)] };
  const pending = await stage(x, id, value);
  x.mac.folders = [HOUSE];
  await allow(x, pending);
  await until(() => x.d.lines.some((l) => l.includes('notes.after_signature')), 'proof of the new choice');
  assert.deepEqual(x.mac.asked.at(-1)?.accounts, [CLOUD.id]);
  assert.deepEqual(x.mac.asked.at(-1)?.folders, [PLAIN.id]);
  assert.equal((await x.phone.view(id))?.reason, 'setup_incomplete');
  assert.deepEqual(current(x, id), value);
  assert.equal((await look(x, id)).step?.n, 2);
  assert.ok((await choices(x, id)).some((c) => c.id === HOUSE.id));
  await allow(x, await stage(x, id, scope(x)));
  await works(x, id);
  assert.deepEqual(current(x, id), scope(x));
});

test('notes.partial_selection: a named folder in a partial list cannot establish a unique choice', async (t) => {
  const x = await notesDesk(t);
  const id = await connected(x);
  x.mac.more = true;
  const value = { ...scope(x), folders: [named(PLAIN)] };
  await assert.rejects(stage(x, id, value), { code: 'invalid_argument' });
  assert.deepEqual(current(x, id), scope(x));
  x.mac.more = false;
  assert.match((await stage(x, id, value)).diff, /Only this folder counts/);
});

test('notes.file_selection: an edit cannot supply the label or account of a folder', async (t) => {
  const x = await notesDesk(t);
  const id = await connected(x);
  const upkeep = jobs.get('policy.upkeep') ?? assert.fail();
  const path = join(x.d.root, 'home', 'rules', 'rules.yaml');
  const { items } = parseDocument(readFileSync(path, 'utf8')).toJS() as { items: { key: string }[] };
  const other = items.filter((i) => i.key !== notesKey(id));
  const pending = () => x.d.rows("SELECT id FROM proposals WHERE origin = 'untrusted' AND state = 'open'");
  for (const folder of [{ id: PLAIN.id, name: HOUSE.name }, named(WORK)]) {
    const item = { kind: 'thing_setting', key: notesKey(id), value: { ...scope(x), folders: [folder] } };
    writeFileSync(path, stringify({ items: [...other, item] }));
    await upkeep.fn();
    assert.deepEqual(pending(), []);
    assert.deepEqual(current(x, id), scope(x));
  }
  writeFileSync(path, stringify({ items: other }));
  await upkeep.fn();
  assert.equal(pending().length, 1, 'taking access away still goes to the owner');
});
