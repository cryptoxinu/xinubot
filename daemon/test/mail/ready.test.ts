import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject, ReadyAnswer, ReadyDone } from '@xinu/proto';
import { automationApp } from '../support/automation-app.ts';
import { sam } from '../support/fake-auth/profiles.ts';
import { calls, says } from '../support/loop-lab.ts';
import { mailDaemon } from '../support/mail-daemon.ts';
import { until } from '../support/model-lab.ts';
import type { Turn } from '../support/scripted-provider/script.ts';

const HOUR = 60 * 60_000;
const tool = (name: string, operation: string, args: JsonObject): Turn =>
  calls({ name: 'tool_call', args: { op: 'call', name, operation, args } });

test('ready.receipts: with a mailbox connected it is offered, switched on with one signature, and puts a receipt into the list', async (t) => {
  const next: Turn[] = [];
  const x = await mailDaemon(t, () => next.shift());
  const { d, mails } = x;
  const app = automationApp(d.phone);
  const list = async () => (await d.phone.call('GET', '/automations/ready')) as unknown as ReadyAnswer;
  const offered = async (): Promise<string[]> => (await list()).ready.map((i) => i.id);
  assert.ok(!(await offered()).includes('receipts'), 'without a mailbox nobody hears of it');

  mails.box(sam).put({
    ...{ id: 'm-7', at: Date.now() - HOUR, from: 'Lamps <shop@lamps.example>', subject: 'Your receipt' },
    text: 'Thank you. One lamp, paid 49.90 EUR.',
  });
  await x.connect('google', sam);
  assert.ok((await offered()).includes('receipts'));

  const on = { bot: 'primary', space: 'personal', act: 'on', at: '20:00' };
  const done = (await d.phone.change('POST', '/automations/ready/receipts', on)) as unknown as ReadyDone;
  const sheet = done.sheet ?? assert.fail('it reads mail, so the owner signs');
  assert.ok(sheet.text.includes('Receipts into a list'), sheet.text);
  await app.enable(sheet.ref);
  assert.equal((await list()).ready.find((i) => i.id === 'receipts')?.on?.slug, 'receipts');

  next.push(
    tool('mail', 'search', { query: { text: 'receipt' } }),
    tool('tracker', 'upsert', {
      collection: 'receipts',
      key: { shop: 'Lamps', date: '2026-12-01', total: { minor: 4990, currency: 'EUR' } },
      values: { what: 'One lamp' },
      source: 'm-7',
    }),
    says('One receipt is in the list.'),
  );
  await app.run('receipts');
  const ended = () =>
    d.rows("SELECT state FROM occurrences WHERE automation = 'receipts' AND state = 'done'");
  await until('it is done', () => ended().length === 1);
  const rows = d.rows("SELECT data FROM records WHERE collection = 'receipts'");
  assert.deepEqual(
    rows.map((r) => JSON.parse(String(r['data'])) as JsonObject),
    [{ shop: 'Lamps', date: '2026-12-01', total: { minor: 4990, currency: 'EUR' }, what: 'One lamp' }],
    d.lines.slice(-8).join(''),
  );
  assert.deepEqual(mails.writes(), []);
});
