import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Json, PolicyPendingAnswer } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { parseDocument, stringify } from 'yaml';
import { jobs } from '../../src/engine/registry.ts';
import { notesKey } from '../../src/policy/notes-items.ts';
import {
  CLOUD,
  HOUSE,
  type NotesDesk,
  OFFICE,
  allow,
  connectNotes,
  notes,
  notesDesk,
  opened,
} from '../support/fake-notes.ts';
import { until } from '../support/scripted-client.ts';

type Pending = PolicyPendingAnswer & { words?: string[]; lines?: { text: string }[] };
interface Policy {
  pending: Pending[];
  items: { key: string; counts: boolean; value: { mac: { id: string } } }[];
}
const policy = async (x: NotesDesk) => (await x.d.phone.call('GET', '/policy')) as unknown as Policy;
const device = async (x: NotesDesk, id: string, value: Json = null) => {
  const items = [{ kind: 'thing_setting', key: notesKey(id), value }];
  return (await x.d.phone.change('POST', '/policy/pending', { items })) as unknown as PolicyPendingAnswer;
};

async function earlierRemoval(x: NotesDesk, id: string): Promise<PolicyPendingAnswer> {
  const old = await device(x, id);
  const earlier = "Your bots in Personal read nothing of Apple's Notes any more.";
  const diff = [old.diff.split('\n')[0], earlier].join('\n');
  x.d.store.tx((tx) => tx.prepare('UPDATE proposals SET diff = ? WHERE id = ?').run([diff, old.pendingId]));
  return { ...old, diff, diffDigest: sha256Hex(diff) };
}

test('notes.revoke_upgrade: startup retires only the earlier wording and a fresh request can be signed', async (t) => {
  const x = await notesDesk(t);
  const id = await connectNotes(x);
  const old = await earlierRemoval(x, id);
  const current = await device(x, id);
  const before = (await policy(x)).items.find((i) => i.key === notesKey(id));
  assert.ok(before?.counts);

  await x.d.asProcess();
  const after = await policy(x);
  assert.deepEqual(
    after.pending.map((p) => p.pendingId),
    [current.pendingId],
  );
  assert.equal(after.pending[0]?.diffDigest, current.diffDigest);
  assert.deepEqual(
    after.items.find((i) => i.key === notesKey(id)),
    before,
  );
  await assert.rejects(allow(x, old), { code: 'conflict' });
  const fresh = await device(x, id);
  assert.notEqual(fresh.pendingId, old.pendingId);
  assert.equal(fresh.diff, current.diff);
  await allow(x, fresh);
  assert.ok(!(await policy(x)).items.some((i) => i.key === notesKey(id)));
});

test('notes.revoke_names: the signed line and spoken words keep each name inside its quotes', async (t) => {
  const x = await notesDesk(t);
  const prefix = 'Archive. '.repeat(10);
  x.mac.accounts = [
    { ...CLOUD, name: `${prefix}«East»` },
    { ...OFFICE, name: `${prefix}「West」` },
  ];
  x.d.store.tx((tx) =>
    tx.prepare('UPDATE devices SET name = ? WHERE id = ?').run(['Desk “A”, v1.2', x.mac.device.id]),
  );
  const id = await connectNotes(x);
  x.d.store.tx((tx) =>
    tx.prepare('UPDATE accounts SET label = ? WHERE id = ?').run(['Café”"\u202e: Notes\n2', id]),
  );
  const removal = await device(x, id);
  const current = (await policy(x)).pending.find((p) => p.pendingId === removal.pendingId) ?? assert.fail();
  const line = removal.diff.split('\n').find((s) => s.startsWith('Your bots may no longer')) ?? assert.fail();
  assert.ok(line.includes(`the Notes connection "Café'<U+202E>: Notes<U+000A>2" in Personal, added `), line);
  assert.ok(
    line.endsWith(
      `UTC, ID ending in ${id.slice(-8)} ("${prefix}'East'", "${prefix}'West'" on the Mac "Desk 'A', v1.2").`,
    ),
    line,
  );
  assert.equal(current.words?.[0], line.slice(0, -1));
  assert.equal(current.diffDigest, sha256Hex(removal.diff));
  await allow(x, removal);
  assert.ok(!(await policy(x)).items.some((i) => i.key === notesKey(id)));
});

function fileEditor(x: NotesDesk) {
  const path = join(x.d.root, 'home', 'rules', 'rules.yaml');
  const { items } = parseDocument(readFileSync(path, 'utf8')).toJS() as { items: { key: string }[] };
  const upkeep = jobs.get('policy.upkeep') ?? assert.fail();
  return async (id: string): Promise<Pending> => {
    writeFileSync(path, stringify({ items: items.filter((i) => i.key !== notesKey(id)) }));
    await upkeep.fn();
    return (await policy(x)).pending.find((p) => p.lines !== undefined) ?? assert.fail();
  };
}

for (const from of ['device', 'file']) {
  test(`notes.revoke_recovery_${from}: a pending removal survives until Host answers`, async (t) => {
    const x = await notesDesk(t);
    const id = await connectNotes(x);
    const old = await earlierRemoval(x, id);
    const current = from === 'device' ? await device(x, id) : await fileEditor(x)(id);
    assert.match(current.diff, /"iCloud" on the Mac "Desk"/);
    const grant = await device(x, id, {
      v: 1,
      mac: { id: x.mac.device.id, name: 'Desk' },
      accounts: [{ ...CLOUD }],
      folders: [{ id: HOUSE.id, name: HOUSE.name }],
    });
    x.d.store.tx((tx) =>
      tx
        .prepare("UPDATE proposals SET source = json_remove(source, '$.notesChecked') WHERE id = ?")
        .run([grant.pendingId]),
    );

    const unavailable = t.mock.method(x.d.mac.memory, 'known', () => {
      throw new Error('Host is unavailable');
    });
    await x.d.asProcess();
    const waiting = (await policy(x)).pending;
    assert.ok(unavailable.mock.callCount() > 0);
    assert.ok(!waiting.some((p) => p.pendingId === grant.pendingId));
    const kept = waiting.find((p) => p.pendingId === current.pendingId);
    assert.ok(kept, 'the original removal is still pending at startup');
    assert.equal(kept.diffDigest, current.diffDigest);
    assert.equal(kept.diff, current.diff);
    assert.ok(waiting.some((p) => p.pendingId === old.pendingId));
    await assert.rejects(allow(x, current), { code: 'approval_mismatch' });

    // Declining a separate request asks Host again without changing the policy version.
    const other = await device(x, id);
    unavailable.mock.restore();
    await x.d.phone.change('POST', `/policy/pending/${other.pendingId}/decline`, {});
    const after = (await policy(x)).pending;
    assert.ok(!after.some((p) => p.pendingId === old.pendingId));
    const recovered = after.find((p) => p.pendingId === current.pendingId);
    assert.ok(recovered, 'the original removal is still pending after recovery');
    assert.equal(recovered.diffDigest, current.diffDigest);
    assert.equal(recovered.diff, current.diff);
    await assert.rejects(allow(x, old), { code: 'conflict' });
    await allow(x, current);
    assert.ok(!(await policy(x)).items.some((i) => i.key === notesKey(id)));
  });

  test(`notes.revoke_twins_${from}: identical names have distinct signed words and only one signature ends`, async (t) => {
    const x = await notesDesk(t);
    const first = await connectNotes(x);
    x.mac.device.drop();
    await until(() => !x.d.host.port('presence').connected(x.mac.device.id), 'the first Mac is closed');
    const other = await x.another();
    x.d.store.tx((tx) => tx.prepare("UPDATE devices SET name = 'Desk' WHERE id = ?").run([other.device.id]));
    const second = await connectNotes(x);
    await opened(x.d, x.mac.device);
    const signed = async (id: string) => (await policy(x)).items.find((i) => i.key === notesKey(id));
    const kept = await signed(second);
    assert.ok(kept?.counts);
    assert.equal(kept.value.mac.id, other.device.id);
    assert.equal((await signed(first))?.value.mac.id, x.mac.device.id);

    const edit = from === 'file' ? fileEditor(x) : undefined;
    const request = async (id: string) => {
      if (edit !== undefined) return edit(id);
      const { pendingId } = await device(x, id);
      return (await policy(x)).pending.find((p) => p.pendingId === pendingId) ?? assert.fail();
    };
    const words = (p: Pending) => {
      assert.equal(p.diffDigest, sha256Hex(p.diff));
      const line = p.diff.split('\n').find((s) => s.startsWith('Your bots may no longer')) ?? assert.fail();
      assert.match(line, /Notes connection "Notes" in Personal/);
      assert.match(line, /"iCloud" on the Mac "Desk"/);
      if (from === 'file') assert.equal(p.lines?.[0]?.text.split('\n').at(-1), line);
      else assert.equal(p.words?.[0], line.slice(0, -1));
      return line;
    };
    const one = words(await request(first));
    const two = words(await request(second));
    assert.notEqual(one, two);
    assert.ok(one.includes(`UTC, ID ending in ${first.slice(-8)}`));
    assert.ok(two.includes(`UTC, ID ending in ${second.slice(-8)}`));
    const again = await request(first);
    assert.equal(words(again), one);
    await allow(x, again);
    assert.equal(await signed(first), undefined);
    assert.deepEqual(await signed(second), kept);
    x.mac.asked.length = 0;
    other.asked.length = 0;
    x.next.push(notes('find', {}));
    assert.equal(await x.d.ask(await x.d.thread(), 'Find my notes'), 'succeeded');
    assert.deepEqual(x.mac.asked, []);
    assert.deepEqual(
      other.asked.map((q) => q.accounts),
      [[CLOUD.id]],
    );
  });
}
