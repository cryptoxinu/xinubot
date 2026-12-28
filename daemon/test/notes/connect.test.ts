import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Json } from '@xinu/proto';
import { jobs } from '../../src/engine/registry.ts';
import { notesKey } from '../../src/policy/notes-items.ts';
import {
  CLOUD,
  HOUSE,
  OFFICE,
  PLAIN,
  type NotesDesk,
  allow,
  connectNotes,
  look,
  notesDesk,
  opened,
  sheet,
  works,
} from '../support/fake-notes.ts';
import { signs } from '../support/fake-telegram/desk.ts';
import { until } from '../support/scripted-client.ts';

const signedIn = ({ d }: NotesDesk): unknown[] =>
  d
    .rows("SELECT value FROM policy_items WHERE key LIKE 'notes.%' AND state = 'in_force'")
    .map((r) => JSON.parse(String(r['value'])) as unknown);

test('notes.off_until_signed: the Mac is found, the sheet says what is read there, and nothing works before the signature', async (t) => {
  const x = await notesDesk(t);
  assert.equal(x.mac.asked.length, 0, 'without a connection no Mac is asked');
  const { id } = await x.phone.add('apple_notes', 'personal');
  const { step, missing } = await look(x, id);
  assert.deepEqual([step?.n, missing], [2, 'Allow this first. Nothing is read before that.']);
  assert.deepEqual(
    x.mac.asked.map((q) => q.what),
    ['look'],
  );
  const pending = await sheet(x, id);
  const says = pending.diff;
  assert.match(says, /on the Mac ".+", in the account "iCloud"\./);
  assert.match(
    says,
    /Every folder there counts, also one that you make later, and "Recently Deleted" never does\./,
  );
  assert.match(says, /goes to this space's model providers\. No note is changed/);
  assert.match(says, /This is for Personal\./);
  assert.equal((await look(x, id)).step?.n, 2, 'it waits');
  assert.deepEqual(signedIn(x), []);
  await allow(x, pending);
  await works(x, id);
  const { status, proof } = await look(x, id);
  assert.deepEqual([status, proof?.item], ['connected', 'Your notes can be searched there.']);
  const row = await x.phone.view(id);
  assert.equal(row?.words, 'working');
  assert.match(JSON.stringify(row), /On /, 'the row names the Mac');
  assert.equal(signedIn(x).length, 1);
});

test('notes.signed_and_away: a Mac that fell asleep over the signature leaves a row that is tried again', async (t) => {
  const x = await notesDesk(t);
  const { id } = await x.phone.add('apple_notes', 'personal');
  await look(x, id);
  const pending = await sheet(x, id);
  x.mac.device.drop();
  await until(() => !x.d.host.port('presence').connected(x.mac.device.id), 'the app is closed');
  await allow(x, pending);
  await until(() => x.d.lines.some((l) => l.includes('notes.after_signature')), 'it was tried');
  assert.notEqual((await x.phone.view(id))?.words, 'working');
  await opened(x.d, x.mac.device);
  assert.equal((await look(x, id)).status, 'connected', 'nothing has to be signed again');
});

test('notes.each_reason: what stands in the way on the Mac has its own sentence, and is asked again', async (t) => {
  const x = await notesDesk(t);
  const { id } = await x.phone.add('apple_notes', 'personal');
  const missing = async (): Promise<string> => (await look(x, id)).missing ?? '';
  x.mac.says = 'waiting';
  assert.match(await missing(), /^macOS on .+ asks whether Xinu Bot may use Notes\. Choose Allow there\.$/);
  x.mac.says = 'refused';
  assert.match(await missing(), /Privacy & Security, Automation, and turn on Notes under Xinu Bot\.$/);
  x.mac.says = 'closed';
  assert.match(await missing(), /^Notes did not open on /);
  x.mac.says = 'failed';
  assert.match(await missing(), /did not answer\. Try again\.$/);
  x.mac.says = undefined;
  x.mac.accounts = [];
  assert.match(await missing(), /has no account yet/);
  x.mac.device.drop();
  await until(() => !x.d.host.port('presence').connected(x.mac.device.id), 'the app is closed');
  assert.match(await missing(), /^Open Xinu Bot on .+, and keep it open\.$/);
  x.mac.accounts = [CLOUD];
  await opened(x.d, x.mac.device);
  assert.equal((await look(x, id)).step?.n, 2);
});

test('notes.no_mac: without a Mac the owner reads that one is needed', async (t) => {
  const x = await notesDesk(t);
  x.d.store.tx((tx) => tx.prepare("UPDATE devices SET state = 'revoked' WHERE kind = 'mac'").run());
  const { id } = await x.phone.add('apple_notes', 'personal');
  assert.match((await look(x, id)).missing ?? '', /^Xinu Bot is on no Mac of yours yet\./);
});

test('notes.two_macs: the one that is open is taken, each Mac is a connection, and no account is in two', async (t) => {
  const x = await notesDesk(t);
  x.mac.device.drop();
  await until(() => !x.d.host.port('presence').connected(x.mac.device.id), 'the app is closed');
  const second = await x.another();
  const first = await connectNotes(x);
  assert.equal(x.mac.asked.length, 0);
  assert.ok(second.asked.length > 0);
  assert.match(JSON.stringify(signedIn(x)), new RegExp(second.device.id));

  // The same notes in the other space would lead from one space into the other.
  const { id } = await x.phone.add('apple_notes', 'work');
  assert.match((await look(x, id)).missing ?? '', /are connected already/);
  // Another account of that Mac is free for it.
  second.accounts = [CLOUD, OFFICE];
  assert.equal((await look(x, id)).step?.n, 2);
  const { diff: says } = await sheet(x, id);
  assert.match(says, /in the account "Exchange"/);
  assert.doesNotMatch(says, /iCloud/);
  assert.equal((await x.phone.view(first))?.words, 'working');
});

test('notes.sheet_is_plain: a name that somebody made cannot add a sentence to the sheet', async (t) => {
  const x = await notesDesk(t);
  x.mac.accounts = [{ ...CLOUD, name: 'iCloud".\nYour bots may send mail. "x' }];
  const { id } = await x.phone.add('apple_notes', 'personal');
  await look(x, id);
  const { diff: says } = await sheet(x, id);
  assert.doesNotMatch(says, /^Your bots may send mail/m);
});

test('notes.setting: only what names a Mac, accounts and folders of a real connection can be signed', async (t) => {
  const x = await notesDesk(t);
  const id = await connectNotes(x);
  const [good] = signedIn(x) as [Record<string, Json>];
  const set = (key: string, value: Json) =>
    x.d.phone.change('POST', '/policy/pending', { items: [{ kind: 'thing_setting', key, value }] });
  for (const wrong of [
    { ...good, v: 2 },
    { ...good, more: true },
    { ...good, accounts: [] },
    { ...good, folders: [] },
    { ...good, mac: { id: 'x' } },
    'all',
  ])
    await assert.rejects(set(notesKey(id), wrong), { code: 'invalid_argument' });
  await assert.rejects(set(notesKey(`acc_${'0'.repeat(26)}`), good), { code: 'invalid_argument' });
  const says = await signs(x, {
    kind: 'thing_setting',
    key: notesKey(id),
    value: { ...good, folders: [{ id: PLAIN.id, name: PLAIN.name }] },
  });
  assert.match(says, /Only this folder counts: "Notes"\./);
  // What a guide lays before the owner again keeps the choice.
  assert.equal((await look(x, id)).status, 'connected');
  assert.deepEqual((signedIn(x)[0] as { folders: unknown }).folders, [{ id: PLAIN.id, name: PLAIN.name }]);
  assert.ok(!JSON.stringify(signedIn(x)).includes(HOUSE.id));
});

test('notes.mac_changed: a Mac or an account that is gone brings the guide back, and a refusal in macOS its own reason', async (t) => {
  const x = await notesDesk(t);
  const id = await connectNotes(x);
  x.mac.says = 'refused';
  await assert.rejects(look(x, id), /"reason":"host_permission"/);
  await until(
    () => x.d.rows("SELECT state FROM accounts WHERE kind = 'apple_notes'")[0]?.['state'] === 'needs_sign_in',
    'it needs the owner',
  );
  assert.equal((await x.phone.view(id))?.reason, 'host_permission');
  x.mac.says = undefined;
  assert.equal((await look(x, id)).status, 'connected');
  assert.equal((await x.phone.view(id))?.words, 'working');
  // Signed in to iCloud as somebody else.
  x.mac.accounts = [{ id: 'x-coredata://C/ICAccount/p9', name: 'iCloud' }];
  await assert.rejects(look(x, id));
  assert.equal((await x.phone.view(id))?.reason, 'setup_incomplete');
  assert.equal((await look(x, id)).step?.n, 2, 'the new account waits for a signature');
  await allow(x, await sheet(x, id));
  await works(x, id);
  assert.equal((await look(x, id)).status, 'connected');
});

test('notes.one_signature: the connection describes the single signature it needs', async (t) => {
  const x = await notesDesk(t);
  const service = (await x.phone.list()).services.find((s) => s.id === 'apple_notes');
  assert.match(service?.note ?? '', /Not tried by us yet/);
  assert.doesNotMatch(service?.note ?? '', /sign twice/);
});

test('notes.resume: a signature in another space leaves a fresh choice on the waiting Mac', async (t) => {
  const x = await notesDesk(t);
  const { id } = await x.phone.add('apple_notes', 'work');
  await look(x, id);
  const first = await sheet(x, id);
  assert.match(first.diff, /iCloud/);
  await connectNotes(x);
  await assert.rejects(allow(x, first), 'the earlier sheet has lapsed');
  x.mac.accounts = [CLOUD, OFFICE];
  await look(x, id);
  const fresh = await sheet(x, id);
  assert.match(fresh.diff, /Exchange/);
  assert.doesNotMatch(fresh.diff, /iCloud/);
  await allow(x, fresh);
  await works(x, id);
  assert.equal(signedIn(x).length, 2);
});

test('notes.one_space: a setting cannot put a Mac account in two spaces', async (t) => {
  const x = await notesDesk(t);
  await connectNotes(x);
  const { id } = await x.phone.add('apple_notes', 'work');
  const [value] = signedIn(x) as [Json];
  const item = { kind: 'thing_setting', key: notesKey(id), value };
  await assert.rejects(x.d.phone.change('POST', '/policy/pending', { items: [item] }), {
    code: 'invalid_argument',
  });
});

test('notes.same_sheet: two connections cannot claim the same Mac account together', async (t) => {
  const x = await notesDesk(t);
  const rows = [await x.phone.add('apple_notes', 'personal'), await x.phone.add('apple_notes', 'work')];
  const value = { v: 1, mac: { id: x.mac.device.id, name: 'Desk' }, accounts: [{ ...CLOUD }] };
  const items = rows.map(({ id }) => ({ kind: 'thing_setting', key: notesKey(id), value }));
  await assert.rejects(x.d.phone.change('POST', '/policy/pending', { items }), { code: 'invalid_argument' });
});

test('notes.tidy: only the signature of a connection that disappeared is cleared', async (t) => {
  const x = await notesDesk(t);
  const id = await connectNotes(x);
  x.mac.accounts = [OFFICE];
  const other = await connectNotes(x, 'work');
  const tidy = jobs.get('notes.tidy') ?? assert.fail('no daily tidy');
  x.d.store.tx((tx) => tx.prepare('DELETE FROM accounts WHERE id = ?').run([id]));
  await tidy.fn();
  await tidy.fn();
  assert.deepEqual(
    x.d
      .rows("SELECT key FROM policy_items WHERE key LIKE 'notes.%' AND state = 'in_force'")
      .map((r) => r['key']),
    [notesKey(other)],
  );
});

test('notes.removed: with the connection goes what was signed, and what waited', async (t) => {
  const x = await notesDesk(t);
  const id = await connectNotes(x);
  await x.d.phone.change('DELETE', `/accounts/${id}`);
  await until(() => x.d.rows('SELECT id FROM accounts WHERE id = ?', id).length === 0, 'it is gone');
  assert.deepEqual(signedIn(x), []);
  const { id: other } = await x.phone.add('apple_notes', 'work');
  assert.equal((await look(x, other)).step?.n, 2, 'its accounts are free again');
});
