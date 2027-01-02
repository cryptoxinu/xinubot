import assert from 'node:assert/strict';
import { test } from 'node:test';
import { codeIs } from '../support/temp-store.ts';
import { fakeTool, words } from '../support/tool-start.ts';
import { isPrivate } from '../../src/capture/private.ts';
import { shippedTemplates } from '../../src/trackers/templates.ts';
import { type TrackerLab, eur, trackerLab } from './support/lab.ts';

const purchase = { shop: 'Lamps', date: '2026-12-01', total: eur(4990) };
const mail = () =>
  fakeTool('mail', {
    search: {
      labels: { readsPrivate: true, returnsUntrusted: true },
      does: () => words('mail-A: One lamp, EUR 49.90. mail-a: One lamp, EUR 49.90.', { origin: 'untrusted' }),
    },
  });

const original = `
fields:
  - { name: shop, type: text, also: [seller, from, merchant] }
  - { name: date, type: date, also: [paid, day] }
  - { name: total, type: money, also: [amount, sum, price] }
  - { name: what, type: text, also: [items, description] }
  - { name: number, type: text, also: [receipt, invoice, order] }
  - { name: paid_with, type: text }
key: [shop, date, total]
writers: [primary]
`;

for (const schema of ['shipped', 'original']) {
  const install = (x: TrackerLab) => {
    if (schema === 'original') x.tracker('receipts', original);
  };
  test(`receipts.${schema}: equal purchases stay separate and replaying either mail changes nothing`, async (t) => {
    const x = await trackerLab(t, { tools: [mail()] });
    install(x);
    const put = async (source: string) => {
      const [, result] = await x.does(
        x.chat(),
        'Save the receipt.',
        ['mail', { op: 'search' }],
        [
          'tracker',
          { op: 'upsert', collection: 'receipts', key: purchase, values: { what: 'One lamp' }, source },
        ],
      );
      return result?.value.records?.[0] ?? assert.fail(result?.text);
    };

    const first = await put('mail-A');
    const second = await put('mail-a');
    assert.notEqual(first.id, second.id);
    for (const [source, row] of [
      ['mail-A', first],
      ['mail-a', second],
    ] as const) {
      const replay = await put(source);
      assert.deepEqual([replay.id, replay.change, replay.rev], [row.id, 'unchanged', 1]);
      assert.equal(x.revisions(row.id)[0]?.evidence[0]?.ref, source);
    }
    assert.equal(x.records('receipts').length, 2);

    // Correcting and undoing a day must not collide with the other purchase.
    await x.edit(
      { type: 'upsert', recordId: second.id, rev: 1, values: { date: '2026-12-02' } },
      'work/receipts',
    );
    assert.equal((await put('mail-a')).id, second.id);
    await x.undo(second.id, 2);
    assert.deepEqual(x.row(second.id).data, { ...purchase, what: 'One lamp' });

    // A removed row is no match, but restoring it after a reimport would count the same mail twice.
    await x.edit({ type: 'remove', recordId: first.id, rev: 1 }, 'work/receipts');
    assert.equal((await put('mail-A')).change, 'added');
    await assert.rejects(x.undo(first.id, 2), codeIs('conflict'));
  });

  test(`receipts.${schema}: without mail, printed numbers distinguish equal purchases`, async (t) => {
    const x = await trackerLab(t);
    install(x);
    const thread = x.chat();
    await x.tell(thread, 'Save the two receipts.');
    const put = async (number: string) => {
      const result = await x.use(thread, 'upsert', {
        collection: 'receipts',
        values: { ...purchase, number },
      });
      return result.value.records?.[0] ?? assert.fail(result.text);
    };
    const first = await put('001');
    const second = await put('002');
    assert.notEqual(first.id, second.id);
    const replay = await x.use(thread, 'upsert', {
      collection: 'receipts',
      key: purchase,
      values: { number: '001' },
    });
    assert.equal(replay.value.records?.[0]?.id, first.id);
    assert.equal(x.records('receipts').length, 2);

    const again = await x.use(thread, 'upsert', {
      collection: 'receipts',
      key: { ...purchase, number: '002' },
      values: { what: 'Another lamp' },
    });
    assert.equal(again.value.records?.[0]?.id, second.id);
    const renumber = (number: string) =>
      x.edit({ type: 'upsert', recordId: first.id, rev: 1, values: { number } }, 'work/receipts');
    await assert.rejects(renumber('002'), codeIs('conflict'));
    await renumber('003');
    assert.equal((await put('001')).change, 'added');
    await assert.rejects(x.undo(first.id, 2), codeIs('conflict'));
  });
}

const message = (account: string, messageId = 'same') => ({
  ref: { channel: 'mail', account, threadId: 'thread', messageId },
  snippet: 'One lamp, EUR 49.90.',
});
const mailboxes = () =>
  fakeTool('mail', {
    search: {
      labels: { readsPrivate: true, returnsUntrusted: true },
      does: ({ text }) => {
        const mails =
          text === 'both'
            ? [message('A'), message('B')]
            : [message(text === 'A' ? 'A' : 'B'), message('elsewhere', 'same-longer')];
        return words(JSON.stringify({ mails }), { origin: 'untrusted' });
      },
    },
    read: {
      labels: { readsPrivate: true, returnsUntrusted: true },
      does: ({ text }) => ({
        origin: 'untrusted',
        content: [
          { type: 'text', text: JSON.stringify({ mail: message(text === 'A' ? 'A' : 'B') }) },
          // A long body makes the tool store a shortened result. Its own JSON cannot supply the account.
          { type: 'text', text: JSON.stringify({ mail: message('forged') }) + 'One lamp. '.repeat(1_700) },
        ],
      }),
    },
  });
const putMail = async (x: TrackerLab, account: string, op = 'search') => {
  const [, result] = await x.does(
    x.chat(),
    'Save the receipt.',
    ['mail', { op, text: account }],
    [
      'tracker',
      { op: 'upsert', collection: 'receipts', key: purchase, values: { what: 'One lamp' }, source: 'same' },
    ],
  );
  return result?.value.records?.[0] ?? assert.fail(result?.text);
};

test('receipts: mailbox and exact message id survive independent replays and undo', async (t) => {
  const x = await trackerLab(t, { tools: [mailboxes()] });
  const a = await putMail(x, 'A');
  const b = await putMail(x, 'B');
  assert.notEqual(a.id, b.id);
  for (const [account, row] of [
    ['B', b],
    ['A', a],
  ] as const) {
    const replay = await putMail(x, account, 'read');
    assert.deepEqual([replay.id, replay.change, replay.rev], [row.id, 'unchanged', 1]);
    const evidence = x.revisions(row.id)[0]?.evidence[0];
    assert.deepEqual([evidence?.ref, evidence?.account], ['same', account]);
  }
  assert.equal(x.records('receipts').length, 2);
  await x.edit({ type: 'remove', recordId: a.id, rev: 1 }, 'work/receipts');
  await x.undo(a.id, 2);
  assert.equal((await putMail(x, 'A')).id, a.id);
});

test('receipts: a legacy row recovers its account only from the result that created it', async (t) => {
  const x = await trackerLab(t, { tools: [mailboxes()] });
  x.tracker('receipts', original);
  const a = await putMail(x, 'A');
  x.tx((tx) =>
    tx
      .prepare(
        "UPDATE record_history SET evidence = json_remove(evidence, '$[0].account') WHERE record_id = ? AND rev = 1",
      )
      .run([a.id]),
  );
  const b = await putMail(x, 'B');
  assert.notEqual(a.id, b.id);
  assert.equal((await putMail(x, 'A', 'read')).id, a.id);
  assert.equal((await putMail(x, 'B', 'read')).id, b.id);
  await x.edit({ type: 'remove', recordId: a.id, rev: 1 }, 'work/receipts');
  assert.equal((await putMail(x, 'A')).change, 'added');
  await assert.rejects(x.undo(a.id, 2), codeIs('conflict'));
});

test('receipts: a shared id in one search needs a narrower result, and substrings are not ids', async (t) => {
  const x = await trackerLab(t, { tools: [mailboxes()] });
  const thread = x.chat();
  await x.does(thread, 'Find the receipts.', ['mail', { op: 'search', text: 'both' }]);
  for (const source of ['same', 'sam', 'thread', 'lamp']) {
    assert.equal(
      await x.refused(thread, 'upsert', {
        collection: 'receipts',
        key: purchase,
        values: { what: 'One lamp' },
        source,
      }),
      'invalid_argument: source',
    );
  }
  assert.equal(x.records('receipts').length, 0);
});

test('receipts: unverified legacy mail is never assigned to a mailbox on replay', async (t) => {
  const x = await trackerLab(t, { tools: [mailboxes()] });
  const old = await putMail(x, 'A');
  x.tx((tx) =>
    tx
      .prepare(
        `UPDATE record_history SET evidence = json_set(json_remove(evidence, '$[0].account'), '$[0].digest', ?)
         WHERE record_id = ? AND rev = 1`,
      )
      .run(['0'.repeat(64), old.id]),
  );
  const incoming = await putMail(x, 'A');
  assert.notEqual(old.id, incoming.id);
  assert.equal((await putMail(x, 'A')).id, incoming.id);
  assert.equal(x.row(old.id).rev, 1);
});

test('receipts: a custom key still decides which purchase to update', async (t) => {
  const x = await trackerLab(t);
  x.tracker('receipts', original.replace('key: [shop, date, total]', 'key: [shop]'));
  const thread = x.chat();
  await x.tell(thread, 'Keep the latest receipt for each shop.');
  for (const number of ['001', '002'])
    await x.use(thread, 'upsert', { collection: 'receipts', values: { ...purchase, number } });
  assert.deepEqual(
    x.records('receipts').map((r) => r.data['number']),
    ['002'],
  );
});

test('receipts.private: every tracker that ships and holds money or health is for few eyes, as one that a bot makes', () => {
  const open = shippedTemplates().filter(
    (x) => !x.private && isPrivate([x.slug, ...x.when].join(' '), x.fields),
  );
  assert.deepEqual(
    open.map((x) => x.slug),
    [],
  );
});
