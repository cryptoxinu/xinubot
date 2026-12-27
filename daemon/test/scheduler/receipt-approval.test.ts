import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ReadyDone } from '@xinu/proto';
import { fileOf } from '../../src/scheduler/automation.ts';
import { automation, WHY } from '../support/automations.ts';
import { fakeModule } from '../support/fake-start.ts';
import { accountId } from '../support/policy-start.ts';
import { id, schedulerLab } from '../support/scheduler-lab.ts';
import { codeIs } from '../support/temp-store.ts';
import { fakeTool } from '../support/tool-start.ts';

for (const path of ['enable', 'proposal'] as const) {
  test(`ready.receipts: ${path} rechecks the writer and the mailbox before approving the sheet`, async (t) => {
    const lab = await schedulerLab(t, {
      modules: () => [
        fakeModule('receipt-tools', {
          requires: ['toolRegistry'],
          wire(h) {
            h.extend('toolRegistry', (registry) => {
              registry.register(fakeTool('mail', { search: {}, read: {} }));
              registry.register(fakeTool('tracker', { query: {}, upsert: {} }));
            });
          },
        }),
      ],
    });
    const { b, versions } = lab;
    const receipt = id('receipts');
    const mailbox = (paused: boolean) =>
      b.tx((tx) =>
        tx
          .prepare("UPDATE accounts SET space = 'personal', paused = ? WHERE id = ?")
          .run([Number(paused), accountId('mail')]),
      );
    const writers = (bots: string[]) =>
      b.tx((tx) =>
        tx
          .prepare(
            `INSERT INTO collections (space, slug, schema, views, created_at)
           VALUES ('personal', 'receipts', ?, '[]', ?)
           ON CONFLICT (space, slug) DO UPDATE SET schema = excluded.schema`,
          )
          .run([JSON.stringify({ fields: [], private: true, writers: bots }), b.clock.now()]),
      );
    mailbox(false);
    writers(['primary']);
    const { sheet } = await b.route<ReadyDone>('POST /automations/ready/{id}', {
      params: { id: receipt.slug },
      body: { clientOpId: 'receipts', bot: receipt.bot, space: 'personal', act: 'on', at: '20:00' },
    });
    assert.ok(sheet);
    const pending = () => b.read((r) => versions.waitingSheet(r, receipt)?.proposalId);
    const proposalId = pending() ?? assert.fail('a receipt proposal should be waiting');
    const approve = () =>
      path === 'proposal'
        ? b.accept(proposalId)
        : b.signedRoute(
            'POST /automations/enable',
            { kind: 'automation', purpose: 'enable', items: [{ ...sheet.ref }] },
            { beside: { clientOpId: 'sign-receipts' } },
          );
    const refused = async () => {
      await assert.rejects(approve(), codeIs('invalid_argument'));
      const stored = lab.stored(receipt.slug);
      assert.equal(stored.enabled, false);
      assert.equal(stored.approvedVersion, null);
      assert.equal(b.text(fileOf(receipt)), null);
      assert.equal(pending(), proposalId);
    };

    writers(['ada']);
    await refused();
    writers(['primary']);
    mailbox(true);
    await refused();
    mailbox(false);
    await approve();
    assert.equal(lab.stored(receipt.slug).enabled, true);
    assert.equal(pending(), undefined);
  });
}

test('ready.receipts: an owner automation of the same name needs no mailbox', async (t) => {
  const lab = await schedulerLab(t);
  await lab.make(automation({ slug: 'receipts', prompt: 'List my saved expenses.', why: WHY }));
  assert.equal(lab.stored('receipts').enabled, true);
});
