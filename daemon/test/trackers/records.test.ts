import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import type { Values } from '../../src/trackers/types.ts';
import { codeIs } from '../support/temp-store.ts';
import { byHand, eur, trackerLab } from './support/lab.ts';

const KEY = { firm: 'Birch Capital', contact: 'Orla' };

test('store.of_a_talk: a row has a word as the vault left the conversation that it comes from', async (t) => {
  const x = await trackerLab(t);
  x.tracker('pipeline');
  const [here, there] = [x.chat(), x.chat()];
  x.f.redactor.withhold({
    threads: [here],
    swaps: [{ words: 'summer', standIn: '[vault: Know]', item: 'itm_1' }],
  });
  for (const [thread, firm, stands] of [
    [here, 'Birch Capital', '[vault: Know]'],
    [there, 'Aspen Capital', 'summer'],
  ] as const) {
    await x.tell(thread, `Orla of ${firm} has a meeting.`);
    const key = { firm, contact: 'Orla' };
    const values = { stage: 'meeting', next_step: 'Ask about summer' };
    const [row] =
      (await x.use(thread, 'upsert', { collection: 'pipeline', key, values })).value.records ?? [];
    assert.ok(row);
    assert.equal(x.row(row.id).data['next_step'], `Ask about ${stands}`, firm);
  }
});

test('records.upsert: one row for each key, only what is given changes, and the same again is nothing', async (t) => {
  const x = await trackerLab(t);
  x.tracker('pipeline');
  const thread = x.chat();
  await x.tell(thread, 'Orla of Birch Capital has a meeting, 12,000.50 euros.');
  const put = async (key: Values, values: Values) => {
    const [r] = (await x.use(thread, 'upsert', { collection: 'pipeline', key, values })).value.records ?? [];
    assert.ok(r);
    return r;
  };
  const added = await put(KEY, { stage: 'meeting', amount: eur(1_200_050) });
  assert.deepEqual([added.rev, added.change], [1, 'added']);
  const type = "SELECT payload FROM events WHERE type = 'record.changed' ORDER BY seq";
  const events = (): JsonObject[] =>
    x.store.readTx((r) =>
      r
        .prepare(type)
        .all()
        .map((e) => JSON.parse(String(e['payload'])) as JsonObject),
    );
  assert.deepEqual(events(), [{ space: 'work', collection: 'pipeline', recordId: added.id, rev: 1 }]);

  // Case and blanks around it do not make another one of the same name.
  const same = await put({ firm: '  birch capital ', contact: 'ORLA' }, { stage: 'Meeting' });
  assert.deepEqual([same.id, same.rev, same.change], [added.id, 1, 'unchanged']);
  assert.deepEqual([x.revisions(added.id).length, events().length], [1, 1]);

  const changed = await put(KEY, { next_step: 'Send the deck', amount: null });
  assert.deepEqual([changed.id, changed.rev, changed.change], [added.id, 2, 'changed']);
  assert.deepEqual(x.row(added.id).data, { ...KEY, stage: 'meeting', next_step: 'Send the deck' });

  // An empty field of the key is another row than a full one, and is found by an empty one alone.
  const firm = await put({ firm: 'Birch Capital' }, { notes: 'The front desk' });
  assert.equal(firm.change, 'added');
  assert.equal((await put({ firm: 'birch capital', contact: null }, { next_step: 'Call' })).id, firm.id);
  assert.equal(x.records().length, 2);

  // What is wrong writes nothing, of the row or of anything else.
  const wrong = { collection: 'pipeline', key: { firm: 'New' }, values: { stage: 'soon', notes: 'x' } };
  assert.equal(await x.refused(thread, 'upsert', wrong), 'invalid_argument: stage');
  assert.equal(
    await x.refused(thread, 'upsert', { ...wrong, values: { colour: 'red' } }),
    'invalid_argument: colour',
  );
  assert.equal(
    await x.refused(thread, 'upsert', { ...wrong, key: {}, values: {} }),
    'invalid_argument: firm',
  );
  assert.equal(x.records().length, 2);

  // A row that was removed is no match: the next one of this name is a new one.
  await x.use(thread, 'remove', { collection: 'pipeline', recordId: added.id, reason: 'They said no' });
  const again = await put(KEY, { stage: 'lead' });
  assert.deepEqual([again.change, again.id === added.id], ['added', false]);
  await assert.rejects(x.undo(added.id, 3), codeIs('conflict'));
});

test('records.attribution: every change names the run or the device that made it, and whose word it is', async (t) => {
  const x = await trackerLab(t);
  x.tracker('pipeline');
  const thread = x.chat();
  const [made] = await x.does(thread, 'Birch Capital: Orla is a lead.', [
    'tracker',
    { op: 'upsert', collection: 'pipeline', key: KEY, values: { stage: 'lead' } },
  ]);
  const id = made?.value.records?.[0]?.id ?? assert.fail(made?.text);
  await x.edit({ type: 'upsert', recordId: id, rev: 1, values: { stage: 'meeting' } });
  await x.does(thread, 'Next step: call them.', [
    'tracker',
    { op: 'upsert', collection: 'pipeline', key: KEY, values: { next_step: 'Call them' } },
  ]);
  const runs = x.store.readTx((r) =>
    r
      .prepare('SELECT id FROM runs ORDER BY id')
      .all()
      .map((r) => r['id']),
  );
  assert.deepEqual(
    x.revisions(id).map((r) => [r.runId, r.deviceId !== null, r.origin]),
    [
      [runs[0], false, 'agent'],
      [null, true, 'owner'],
      [runs[1], false, 'agent'],
    ],
  );
  // The words of a bot stand in it, so it is not the owner's alone.
  assert.equal(x.row(id).origin, 'agent');
  const { revisions } = (await x.history(id)) as { revisions: { by: string; origin: string }[] };
  assert.deepEqual(
    revisions.map((r) => r.by.startsWith('You')),
    [false, true, false],
  );
});

test('records.rev: an edit or an Undo of a row that has changed since is a conflict that shows the row', async (t) => {
  const x = await trackerLab(t);
  x.tracker('pipeline');
  const { id } = (await x.edit(byHand({ ...KEY, stage: 'lead' }))) as { id: string };
  await x.edit({ type: 'upsert', recordId: id, rev: 1, values: { stage: 'meeting' } });
  const old = async (work: Promise<unknown>, reason: string): Promise<void> => {
    await assert.rejects(work, (e: { code?: string; details?: JsonObject }) => {
      assert.deepEqual([e.code, e.details?.['reason']], ['conflict', reason]);
      assert.deepEqual([e.details?.['rev'], e.details?.['data']], [2, { ...KEY, stage: 'meeting' }]);
      return true;
    });
  };
  await old(x.edit({ type: 'upsert', recordId: id, rev: 1, values: { stage: 'passed' } }), 'changed_since');
  await old(x.edit({ type: 'remove', recordId: id, rev: 1 }), 'changed_since');
  await old(x.undo(id, 1), 'changed_since');
  // Adding by hand what is there already would write over what nobody has looked at.
  await old(x.edit(byHand({ ...KEY, stage: 'passed' })), 'exists');
  await assert.rejects(
    x.edit({ type: 'upsert', recordId: id, values: { stage: 'passed' } }),
    codeIs('invalid_argument'),
  );
  assert.equal(x.revisions(id).length, 2);
  // Two rows never get one key.
  const { id: other } = (await x.edit(byHand({ firm: 'Aspen' }))) as { id: string };
  await assert.rejects(
    x.edit({ type: 'upsert', recordId: other, rev: 1, values: { firm: 'birch capital', contact: 'orla' } }),
    codeIs('conflict'),
  );
});

/** Numbers that are the same in each run of the test. */
const numbers = (seed: number) => (): number => {
  seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
  return seed / 2_147_483_648;
};
test('records.undo: whatever was changed, taking it back step by step gives the rows of the start', async (t) => {
  const x = await trackerLab(t);
  x.tracker('pipeline');
  const { id } = (await x.edit(byHand({ firm: 'Aspen', stage: 'lead', amount: eur(500) }))) as { id: string };
  const state = () => {
    const { data, deletedAt } = x.row(id);
    return JSON.stringify([
      deletedAt === null ? Object.entries(data).sort(([a], [b]) => (a < b ? -1 : 1)) : 'gone',
    ]);
  };
  const [stages, steps] = [
    ['lead', 'contacted', 'meeting', 'passed', null],
    ['Call', 'Write', null, 'Meet'],
  ];
  for (const seed of [1, 2, 3, 4, 5, 6]) {
    const next = numbers(seed);
    const one = <T>(from: readonly T[]): T => from[Math.floor(next() * from.length)] as T;
    const before: string[] = [];
    for (let i = 0; i < 12; i++) {
      const { rev, deletedAt } = x.row(id);
      const was = state();
      if (deletedAt !== null) break;
      if (i === 11) await x.edit({ type: 'remove', recordId: id, rev });
      else {
        const values = {
          ...(next() < 0.6 ? { stage: one(stages) } : {}),
          ...(next() < 0.6 ? { next_step: one(steps) } : {}),
          ...(next() < 0.4 ? { amount: next() < 0.3 ? null : eur(Math.floor(next() * 1e6)) } : {}),
          ...(next() < 0.2 ? { firm: one(['Aspen', 'Aspen Partners', 'Aspen & Co']) } : {}),
        } as JsonObject;
        await x.edit({ type: 'upsert', recordId: id, rev, values });
      }
      if (x.row(id).rev !== rev) before.push(was);
    }
    assert.ok(before.length > 4);
    for (const was of before.toReversed()) {
      await x.undo(id, x.row(id).rev);
      assert.equal(state(), was, `seed ${seed}`);
    }
  }
  const all = x.revisions(id);
  // Nothing was taken out of the history: each change is there, marked, and so is what took it back.
  assert.equal(all.filter((r) => r.undoneBy !== null).length, (all.length - 1) / 2);
  assert.ok(all.every((r, i) => r.rev === i + 1 && r.origin === 'owner'));
  // The first of all was adding it. With that undone there is nothing left.
  await x.undo(id, x.row(id).rev);
  assert.notEqual(x.row(id).deletedAt, null);
  await assert.rejects(x.undo(id, x.row(id).rev), codeIs('conflict'));
});

test('records.undo: a value comes back as whose word it was, and a row that was removed comes back whole', async (t) => {
  const x = await trackerLab(t);
  x.tracker('pipeline');
  const thread = x.chat({ labels: { untrusted: true } });
  await x.tell(thread, 'Keep what the page says.');
  const [made] =
    (
      await x.use(thread, 'upsert', {
        collection: 'pipeline',
        key: { firm: 'Aspen' },
        values: { next_step: 'Wire the money' },
      })
    ).value.records ?? [];
  const { id } = made ?? assert.fail();
  assert.deepEqual([x.row(id).origin, x.row(id).labels.untrusted], ['untrusted', true]);
  await x.edit({ type: 'upsert', recordId: id, rev: 1, values: { firm: 'Aspen', next_step: 'Call them' } });
  await x.undo(id, 2);
  assert.equal(x.row(id).data['next_step'], 'Wire the money');
  // Taking something back does not make a stranger's words the owner's.
  assert.deepEqual([x.row(id).origin, x.row(id).labels.untrusted], ['untrusted', true]);

  await x.edit({ type: 'remove', recordId: id, rev: 3 });
  assert.equal(x.records().filter((r) => r.deletedAt === null).length, 0);
  assert.deepEqual(await x.undo(id, 4), { id, rev: 5, change: 'added' });
  assert.deepEqual(x.row(id).data, { firm: 'Aspen', next_step: 'Wire the money' });
  assert.equal(x.row(id).labels.untrusted, true);
});

test('records.history: five changes and an Undo, by whom, from what, the newest first, in pages', async (t) => {
  const x = await trackerLab(t);
  x.tracker('pipeline');
  const thread = x.chat();
  const { id } = (await x.edit(byHand({ firm: 'Aspen' }))) as { id: string };
  for (const [i, stage] of ['lead', 'contacted'].entries())
    await x.edit({ type: 'upsert', recordId: id, rev: i + 1, values: { stage } });
  for (const step of ['Call', 'Write'])
    await x.does(thread, `Next step: ${step}`, [
      'tracker',
      { op: 'upsert', collection: 'pipeline', key: { firm: 'Aspen' }, values: { next_step: step } },
    ]);
  await x.undo(id, 5);
  interface Shown {
    rev: number;
    change: string;
    undone: boolean;
    undoes?: number;
    changes: { field: string; was: string; now: string }[];
    evidence: { kind: string; says: string; messageId?: string }[];
  }
  const h = (await x.history(id)) as unknown as { title: string; canUndo: number; revisions: Shown[] };
  assert.deepEqual([h.title, h.canUndo], ['Aspen', 4]);
  assert.deepEqual(
    h.revisions.map((r) => [
      ...[r.rev, r.change, r.undone, r.undoes ?? null],
      r.changes.map((c) => `${c.field}: ${c.was} > ${c.now}`).join(),
    ]),
    [
      [6, 'undone', false, 5, 'next_step: Write > Call'],
      [5, 'changed', true, null, 'next_step: Call > Write'],
      [4, 'changed', false, null, 'next_step:  > Call'],
      [3, 'changed', false, null, 'stage: lead > contacted'],
      [2, 'changed', false, null, 'stage:  > lead'],
      [1, 'added', false, null, 'firm:  > Aspen'],
    ],
  );
  // The words of the owner that a value is from are one tap away.
  assert.match(String(h.revisions[1]?.evidence[0]?.messageId), /^msg_/);
  assert.ok(h.revisions.every((r) => r.evidence.length > 0));
  for (let i = 0; i < 55; i++)
    await x.edit({ type: 'upsert', recordId: id, rev: 6 + i, values: { notes: `Note ${i}` } });
  const first = (await x.history(id)) as { revisions: { rev: number }[]; next: number };
  assert.deepEqual([first.revisions.length, first.revisions[0]?.rev, first.next], [50, 61, 12]);
  const more = await x.route('GET /records/{id}/history', { id }, {}, { query: { after: first.next } });
  assert.deepEqual([(more['revisions'] as unknown[]).length, more['next']], [11, undefined]);
  await assert.rejects(x.history(`rec_${'0'.repeat(26)}`), codeIs('not_found'));
});

test('records.remove_bulk: the 21st removal of one run waits for the owner, and nothing goes before the answer', async (t) => {
  const x = await trackerLab(t);
  x.tracker('pipeline');
  const ids: string[] = [];
  for (let i = 0; i < 22; i++) ids.push(((await x.edit(byHand({ firm: `Firm ${i}` }))) as { id: string }).id);
  const thread = x.chat();
  const removes = (id: string) => ({
    tool_call: {
      name: 'tool_call',
      args: {
        ...{ op: 'call', name: 'tracker', operation: 'remove' },
        args: { collection: 'pipeline', recordId: id, reason: 'The owner said so' },
      },
    },
  });
  // One after the other: a call is judged by what the run has removed until then.
  x.script.add(...ids.map((id) => ({ events: [removes(id), { stop: 'tool_calls' as const }] })), {
    events: [{ text: 'Done.' }, { stop: 'end' }],
  });
  const run = await x.ask(thread, 'Remove all of them, please.');
  const { state, needs } = x.run(run);
  assert.deepEqual([state, needs], ['needs_owner', 'approval'], x.f.lines.slice(-6).join('\n'));
  assert.equal(x.records().filter((r) => r.deletedAt === null).length, 2);
  const [card] = x.openCards('approval');
  assert.match(JSON.stringify(card?.body), /Firm 20/);
});
