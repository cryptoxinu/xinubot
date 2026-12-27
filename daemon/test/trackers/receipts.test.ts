import assert from 'node:assert/strict';
import { test } from 'node:test';
import { codeIs } from '../support/temp-store.ts';
import { fakeTool, words } from '../support/tool-start.ts';
import { eur, trackerLab } from './support/lab.ts';

const purchase = { shop: 'Lamps', date: '2026-12-01', total: eur(4990) };
const mail = () =>
  fakeTool('mail', {
    search: {
      labels: { readsPrivate: true, returnsUntrusted: true },
      does: () => words('mail-A: One lamp, EUR 49.90. mail-a: One lamp, EUR 49.90.', { origin: 'untrusted' }),
    },
  });

for (const schema of ['shipped', 'original']) {
  test(`receipts.${schema}: equal purchases stay separate and replaying either mail changes nothing`, async (t) => {
    const x = await trackerLab(t, { tools: [mail()] });
    if (schema === 'original')
      x.tracker(
        'receipts',
        `
fields:
  - { name: shop, type: text }
  - { name: date, type: date }
  - { name: total, type: money }
  - { name: what, type: text }
key: [shop, date, total]
writers: [primary]
`,
      );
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
}

test('receipts.number: without mail, printed numbers distinguish equal purchases', async (t) => {
  const x = await trackerLab(t);
  const thread = x.chat();
  await x.tell(thread, 'Save the two receipts.');
  const put = async (number: string) => {
    const result = await x.use(thread, 'upsert', { collection: 'receipts', values: { ...purchase, number } });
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
});
