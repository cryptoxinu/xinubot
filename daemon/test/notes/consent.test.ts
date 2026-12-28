import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Json, PolicyPendingAnswer } from '@xinu/proto';
import { PolicyChanges } from '../../src/policy/changes.ts';
import { notesKey } from '../../src/policy/notes-items.ts';
import {
  CLOUD,
  HOUSE,
  type NotesDesk,
  OFFICE,
  PLAIN,
  WORK,
  allow,
  connectNotes,
  look,
  notes,
  notesDesk,
  says,
  sheet,
  works,
} from '../support/fake-notes.ts';
import { textOf } from '../support/loop-lab.ts';
import { Refused } from '../support/scripted-client.ts';

const change = async (x: NotesDesk, id: string, value: Json): Promise<PolicyPendingAnswer> => {
  const items = [{ kind: 'thing_setting', key: notesKey(id), value }];
  return (await x.d.phone.change('POST', '/policy/pending', { items })) as unknown as PolicyPendingAnswer;
};
const house = (x: NotesDesk) => ({
  v: 1,
  mac: { id: x.mac.device.id, name: 'Desk' },
  accounts: [{ ...CLOUD }],
  folders: [{ id: HOUSE.id, name: HOUSE.name }],
});
type Proposal = PolicyPendingAnswer & { words: string[] };
const pending = async (x: NotesDesk) =>
  (await x.d.phone.call('GET', '/policy'))['pending'] as unknown as Proposal[];

async function ask(x: NotesDesk, operation: string, thread?: string): Promise<string> {
  x.next.push(notes(operation, operation === 'choose' ? { folders: [HOUSE.id] } : {}), says('Done.'));
  assert.equal(await x.d.ask(thread ?? (await x.d.thread()), 'Check my notes'), 'succeeded');
  return textOf(x.d.script.seen.at(-1));
}

test('notes.account_limit: a full page needs an explicit end before a device or chat can offer access', async (t) => {
  const x = await notesDesk(t);
  const id = await connectNotes(x);
  for (let i = 1; i < 20; i++) x.mac.accounts.push({ id: `extra-${i}`, name: `Other ${i}` });
  const setup = await x.phone.add('apple_notes', 'work');
  await look(x, setup.id);
  const kind = async () => (await x.phone.list(`?choices=${setup.id}`)).choices?.[0]?.kind;
  assert.equal(await kind(), 'mac_partial');
  await assert.rejects(change(x, id, house(x)), { code: 'invalid_argument' });
  await ask(x, 'choose');
  assert.deepEqual(await pending(x), []);
  assert.match(await ask(x, 'find'), /Paint for the hall/);

  const answer = x.mac.answer;
  x.mac.answer = (said) => answer({ ...said, more: false });
  assert.equal(await kind(), 'mac');
  await allow(x, await change(x, id, house(x)));
  assert.doesNotMatch(await ask(x, 'find'), /Packing list/);
});

for (const from of ['device', 'chat']) {
  test(`notes.older_${from}: an earlier sheet cannot grant access and a fresh choice still works`, async (t) => {
    const x = await notesDesk(t);
    const id = await connectNotes(x);
    const thread = await x.d.thread();
    const choose = async () => {
      if (from === 'device') return change(x, id, house(x));
      await ask(x, 'choose', thread);
      return (await pending(x)).find((p) => p.diff.includes(notesKey(id))) ?? assert.fail();
    };
    const old = await choose();
    // A proposal as kept before selections were checked against the complete list.
    x.d.store.tx((tx) =>
      tx
        .prepare("UPDATE proposals SET source = json_remove(source, '$.notesChecked') WHERE id = ?")
        .run([old.pendingId]),
    );
    x.mac.folders = [HOUSE, { ...PLAIN, name: HOUSE.name }];
    const result = await allow(x, old).catch((e: unknown) => {
      if (e instanceof Refused) return e.code;
      throw e;
    });
    const before = await ask(x, 'find');
    assert.equal(result, 'conflict');
    assert.match(before, /Packing list/);

    const changes = x.d.host.port('policyChanges');
    assert.ok(changes instanceof PolicyChanges);
    x.d.store.tx((tx) => changes.dropOlder(tx));
    assert.ok(!(await pending(x)).some((p) => p.pendingId === old.pendingId));
    if (from === 'chat')
      assert.deepEqual(x.d.rows("SELECT id FROM cards WHERE kind = 'proposal' AND state = 'open'"), []);
    x.mac.folders = [PLAIN, HOUSE];
    const fresh = await choose();
    assert.notEqual(fresh.pendingId, old.pendingId);
    await allow(x, fresh);
    const read = await ask(x, 'find');
    assert.match(read, /Paint for the hall/);
    assert.doesNotMatch(read, /Packing list/);
  });
}

test('notes.revoke_one: the signed words and subsequent search concern only the chosen connection', async (t) => {
  const x = await notesDesk(t);
  const first = await connectNotes(x);
  x.mac.accounts.push(OFFICE);
  x.mac.folders.push(WORK);
  x.mac.notes.push({
    id: 'w',
    title: 'Agenda',
    text: 'Monday',
    account: OFFICE.id,
    folder: WORK.id,
    changed: 9,
  });
  const { id } = await x.phone.add('apple_notes', 'personal');
  await look(x, id);
  await allow(x, await sheet(x, id));
  await works(x, id);
  const before = await ask(x, 'find');
  assert.match(before, /Paint for the hall/);
  assert.match(before, /Agenda/);

  x.mac.asked.length = 0;
  const revoke = await change(x, first, null);
  const words = (await pending(x)).find((p) => p.pendingId === revoke.pendingId)?.words;
  await allow(x, revoke);
  assert.equal(x.mac.asked.length, 0);
  const after = await ask(x, 'find');
  assert.match(after, /Agenda/);
  assert.doesNotMatch(after, /Paint for the hall/);
  assert.deepEqual(
    x.mac.asked.map((q) => q.accounts),
    [[OFFICE.id]],
  );
  assert.match(revoke.diff, /Notes connection "Notes" in Personal/);
  assert.match(revoke.diff, /"iCloud" on the Mac "Desk"/);
  assert.doesNotMatch(revoke.diff, /Exchange|read nothing of Apple's Notes/);
  assert.match(words?.[0] ?? '', /Notes connection "Notes"/);
});
