import assert from 'node:assert/strict';
import { test } from 'node:test';
import { XinuError } from '../../src/errors.ts';
import { consequences } from '../../src/finders/consequences.ts';
import { choicesOf } from '../../src/finders/shown.ts';
import { changeFind, readFind } from '../../src/finders/rows.ts';
import { possibleReply, answeredBy, optionalMail, withdraw } from '../../src/finders/look-mail.ts';
import { cameFrom } from '../../src/memory/purge/accounts.ts';
import { rowPlaces, removeRows } from '../../src/memory/purge/rows.ts';
import { findRows } from '../../src/finders/purge.ts';
import { legLine } from '../../src/finders/ahead.ts';
import { segmentOf } from '../../src/trackers/segments.ts';
import { momentOf } from '../../src/trackers/values.ts';
import { readOf, NOW } from './support/read.ts';
import { findLab } from './support/lab.ts';
import { NINE, MINUTE } from '../support/scheduler-lab.ts';

test('finders.expected: only an answer from the right correspondent counts', () => {
  const answer = (from: string, proof: 'pass' | 'fail') =>
    answeredBy(readOf({ text: 'Yes.', from, proof }).w, 'no_answer', {
      handle: 'dana@firm.example',
      askedAt: NOW - 1,
    });
  assert.ok(answer('dana@firm.example', 'pass'));
  assert.ok(!answer('dana@firm.example', 'fail'));
  assert.ok(!answer('someone@firm.example', 'pass'));
  assert.ok(
    !answeredBy(readOf({ text: 'Yes.', sent: true }).w, 'waits_for_you', { handle: 'other@firm.example' }),
  );
});
test('finders.deleted: missing individual messages yield no messages, other failures remain visible', async () => {
  assert.equal(await optionalMail(Promise.reject(new XinuError('not_found', 'Gone'))), null);
  await assert.rejects(optionalMail(Promise.reject(new Error('Offline'))), /Offline/);
});
test('finders.provenance: a second copy and a refreshed sheet keep the account that must be forgotten', async (t) => {
  const x = await findLab(t);
  const { b } = x.lab;
  const copy = (accountId: string) => ({
    accountId,
    from: [{ kind: 'mail' as const, label: 'Mail', accountId, threadId: 'talk', messageId: 'one' }],
    labels: { private: true, untrusted: true, spaces: ['personal'], privateSources: [accountId + '/talk'] },
  });
  x.offer({ ...copy('acc_01JZ0000000000000000000001'), kind: 'promise', key: 'same' });
  x.offer({ ...copy('acc_01JZ0000000000000000000002'), kind: 'promise', key: 'same' });
  assert.deepEqual(
    x.all().map((f) => f.from.map((s) => s.accountId)),
    [['acc_01JZ0000000000000000000001', 'acc_01JZ0000000000000000000002']],
  );
  const f = x.offer({
    kind: 'meeting',
    key: 'room',
    clock: NINE + MINUTE,
    ...copy('acc_01JZ0000000000000000000003'),
  });
  x.sweep();
  const live = x.all().find((it) => it.id === f.id) ?? assert.fail();
  b.tx((tx) =>
    x.finds.renew(tx, live, {
      title: live.title,
      why: live.why,
      endsAt: live.endsAt,
      labels: copy('acc_01JZ0000000000000000000002').labels,
      fields: { lines: ['A new subject', 'An attachment'] },
    }),
  );
  const fail = () => assert.fail('unexpected table');
  const places = [
    ...findRows,
    ...rowPlaces({
      action: fail,
      audit: fail,
      contact: fail,
      grant: fail,
      denial: fail,
      rule: fail,
      vaultItem: fail,
      mandate: fail,
    }).filter((p) => p.table === 'cards'),
  ];
  const refs = b.read((r) => cameFrom(r, ['acc_01JZ0000000000000000000002'], { places, digest: (v) => v }));
  const card = live.cardId ?? assert.fail('no meeting card');
  assert.ok(refs.includes(f.id) && refs.includes(card));
  b.tx((tx) => {
    for (const place of places)
      removeRows(tx, place, { refs, tombstoneId: 'removed', now: NINE, digest: (v) => v });
  });
  assert.equal(x.all().length, 0);
  const after = b.read((r) => r.prepare('SELECT body,fallback FROM cards WHERE id=?').get([card]));
  assert.doesNotMatch(JSON.stringify(after), /A new subject|An attachment/);
});
test('finders.denied: a later no withdraws the told card but not an accepted one', async (t) => {
  const x = await findLab(t);
  x.offer({ kind: 'renewal', accountId: 'acc_01JZ0000000000000000000001', fields: { messageId: 'message' } });
  x.sweep();
  const f = x.all()[0] ?? assert.fail();
  assert.equal(f.state, 'told');
  x.lab.b.tx((tx) =>
    withdraw(tx, x.finds, 'personal', 'acc_01JZ0000000000000000000001', 'message', ['renewal']),
  );
  assert.equal(x.all()[0]?.state, 'ended');
  assert.ok(!x.cards().some((c) => c.state === 'open'));
  const accepted = x.offer({
    kind: 'renewal',
    key: 'other',
    accountId: 'acc_01JZ0000000000000000000001',
    fields: { messageId: 'another' },
  });
  x.lab.b.tx((tx) => {
    tx.prepare("UPDATE finds SET state='yes' WHERE id=?").run([accepted.id]);
    withdraw(tx, x.finds, 'personal', 'acc_01JZ0000000000000000000001', 'another', ['renewal']);
  });
  assert.equal(x.all().find((i) => i.id === accepted.id)?.state, 'yes');
});
test('finders.leg: connections give their own local clock and zone', () => {
  const leg = segmentOf({
    id: 'leg',
    rev: 1,
    data: { start: { local: '2027-03-14T11:30', timeZone: 'America/New_York' }, kind: 'flight' },
  });
  assert.match(legLine(leg), /11:30 · America\/New_York/);
});
test('finders.clocks: a gap moves forward and an overlap takes the first instant', () => {
  const at = (local: string, timeZone: string) => new Date(momentOf({ local, timeZone })).toISOString();
  assert.equal(at('2027-03-14T02:30', 'America/New_York'), '2027-03-14T07:30:00.000Z');
  assert.equal(at('2027-10-31T02:30', 'Europe/Vienna'), '2027-10-31T00:30:00.000Z');
});

test('finders.carrier_first: a parcel is one thing in either order, even across replays', async (t) => {
  const x = await findLab(t);
  const number = '1Z999AA10123456784';
  const put = (domain: string) =>
    x.offer({ kind: 'delivery', key: domain + number, fields: { domain, number } });
  put('ups.com');
  put('shop.example');
  put('shop.example');
  assert.equal(x.all().length, 1);
  put('unrelated.example');
  assert.equal(x.all().length, 2);
});
test('finders.group: disallow one fallback, then the last, without leaving an old count or line', async (t) => {
  const x = await findLab(t);
  const accountId = 'acc_01JZ0000000000000000000001';
  for (const key of ['One', 'Two'])
    x.offer({ kind: 'renewal', key, title: key, accountId, fields: { messageId: key } });
  x.sweep();
  const cards = () =>
    x.lab.b
      .read((r) => r.prepare("SELECT body FROM cards WHERE state='open' AND kind='digest'").all([]))
      .map((r) => String(r['body']));
  const deny = (id: string) =>
    x.lab.b.tx((tx) => withdraw(tx, x.finds, 'personal', accountId, id, ['renewal']));
  assert.match(cards().join(), /2 renewals/);
  deny('One');
  assert.doesNotMatch(cards().join(), /One|2 renewals/);
  assert.match(cards().join(), /Two/);
  deny('Two');
  assert.deepEqual(cards(), []);
});

test('finders.maybe: a plausible IMAP reply is neither proof nor silence', async (t) => {
  const x = await findLab(t);
  const handle = 'dana@firm.example';
  const fields = { handle, askedAt: NOW - 1, checkedAt: NINE };
  const head = readOf({ text: 'Yes.', from: handle, proof: 'none' }).w;
  assert.ok(possibleReply(head, 'no_answer', fields));
  assert.ok(!answeredBy(head, 'no_answer', fields));
  assert.ok(!possibleReply({ ...head, authenticated: 'fail' }, 'no_answer', fields));
  assert.ok(!possibleReply(head, 'no_answer', { ...fields, handle: 'other@firm.example' }));
  const f = x.offer({ kind: 'no_answer', fields, title: 'No answer from Dana' });
  x.lab.b.tx((tx) => x.finds.uncertainReply(tx, f));
  const [maybe] = x.all();
  assert.match(maybe?.title ?? '', /may have answered/);
  assert.equal(maybe?.fields.perhaps, true);
  assert.equal(maybe?.state, 'found');
});

test('finders.separate: each waiting person gets an independent choice and exact target', async (t) => {
  const targets: string[] = [];
  const x = await findLab(t, (h) =>
    h.provide('replyDrafts', {
      start(_tx, { item }) {
        targets.push(JSON.stringify(item));
        return { threadId: 'thr_01JZ0000000000000000000001', runId: 'run_01JZ0000000000000000000001' };
      },
    }),
  );
  const accountId = 'acc_01JZ0000000000000000000001';
  const guests = ['dana@firm.example', 'alex@firm.example'];
  for (const handle of guests)
    x.offer({
      kind: 'waits_for_you',
      accountId,
      key: handle,
      title: handle,
      fields: { handle, threadId: 'talk-' + handle, messageId: 'message-' + handle },
    });
  const result = x.lab.b.tx((tx) =>
    consequences(tx, 'personal', 'event', { guests, start: NINE, end: NINE + 60 * MINUTE }, undefined, {
      now: NINE,
      zone: 'UTC',
      complete: true,
      busy: [],
      reminders: null,
    }),
  );
  const f = x.offer({ kind: 'change', key: 'event', fields: { repairs: result.repairs } });
  const able = { draft: true, hold: true, remind: true };
  const drafts = choicesOf(f, able).extra.filter((c) => c.act === 'draft');
  assert.equal(new Set(drafts.map((c) => c.line)).size, 2);
  for (const c of drafts) {
    const target = result.repairs.find((r) => r.line === c.line);
    if (target?.act !== 'draft') return assert.fail();
    assert.equal(target.messageId, 'message-' + target.threadId.slice(5));
    assert.equal(target.account, accountId);
    assert.ok(c.label.includes(target.threadId.slice(5)));
  }
  const line = drafts[0]?.line ?? assert.fail();
  const choose = (n: number) =>
    x.lab.b.tx((tx) =>
      x.finds.act(
        tx,
        f.id,
        { state: 'yes', act: 'draft', line: n },
        { who: 'owner', deviceId: x.lab.b.phone.deviceId },
      ),
    ).find;
  const made = choose(line);
  const left = choicesOf(made, able).extra.filter((c) => c.act === 'draft');
  assert.equal(left.length, 1);
  assert.throws(() => choose(line), /choice/);
  choose(left[0]?.line ?? assert.fail());
  assert.equal(targets.length, 2);
  for (const handle of guests)
    assert.ok(
      targets.some(
        (item) =>
          item.includes('message-' + handle) && item.includes('talk-' + handle) && item.includes(accountId),
      ),
    );
  assert.throws(
    () => x.lab.b.tx((tx) => x.finds.act(tx, f.id, { state: 'yes', act: 'remind', line }, { who: 'owner' })),
    /choice/,
  );
});

test('finders.kept: the chosen time outlives the explanation until its own release', async (t) => {
  const x = await findLab(t);
  const f = x.offer({ kind: 'change' });
  const until = NINE + 5 * 24 * 60 * MINUTE;
  x.lab.b.tx((tx) => {
    changeFind(tx, f.id, {
      prepared: [{ kind: 'hold', text: 'Kept', hold: { key: 'picked', state: 'held', until } }],
    });
    x.finds.drop(tx, readFind(tx, f.id) ?? assert.fail());
  });
  assert.equal(x.all()[0]?.prepared[0]?.hold?.state, 'held');
  assert.deepEqual(
    x.lab.b.read((r) => x.finds.holds(r, until - 1)),
    [],
  );
  assert.equal(x.lab.b.read((r) => x.finds.holds(r, until))[0]?.p.hold?.key, 'picked');
});
