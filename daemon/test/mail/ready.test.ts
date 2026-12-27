import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject, ReadyAnswer, ReadyDone } from '@xinu/proto';
import { clockTime, ownerZone } from '../../src/engine/zone.ts';
import { automationApp } from '../support/automation-app.ts';
import { sam } from '../support/fake-auth/profiles.ts';
import { calls, says } from '../support/loop-lab.ts';
import { mailDaemon } from '../support/mail-daemon.ts';
import { until } from '../support/model-lab.ts';
import type { Turn } from '../support/scripted-provider/script.ts';

const HOUR = 60 * 60_000;
const tool = (name: string, operation: string, args: JsonObject): Turn =>
  calls({ name: 'tool_call', args: { op: 'call', name, operation, args } });

test('ready.receipts: with a mailbox connected it is offered, switched on with one signature, and quietly saves a receipt', async (t) => {
  const x = await mailDaemon(t, []);
  const { d, mails } = x;
  const app = automationApp(d.phone);
  const list = async () => (await d.phone.call('GET', '/automations/ready')) as unknown as ReadyAnswer;
  const offered = async (): Promise<string[]> => (await list()).ready.map((i) => i.id);
  assert.ok(!(await offered()).includes('receipts'), 'without a mailbox nobody hears of it');

  const now = d.host.clock.now();
  const date = new Date(now - HOUR).toISOString().slice(0, 10);
  mails.box(sam).put({
    ...{ id: 'm-7', at: now - HOUR, from: 'Lamps <shop@lamps.example>', subject: 'Your receipt' },
    text: `Thank you. One lamp, paid 49.90 EUR on ${date}.`,
  });
  await x.connect('google', sam);
  assert.ok((await offered()).includes('receipts'));

  // Keep the daily firing clear of the one the owner starts below.
  const at = clockTime(now + 6 * HOUR, d.store.readTx(ownerZone));
  const on = { bot: 'primary', space: 'personal', act: 'on', at };
  const done = (await d.phone.change('POST', '/automations/ready/receipts', on)) as unknown as ReadyDone;
  const sheet = done.sheet ?? assert.fail('it reads mail, so the owner signs');
  assert.ok(sheet.text.includes('Receipts into a list'), sheet.text);
  await app.enable(sheet.ref);
  assert.equal((await list()).ready.find((i) => i.id === 'receipts')?.on?.slug, 'receipts');

  d.script.add(
    tool('mail', 'search', { query: { text: 'receipt' } }),
    tool('tracker', 'upsert', {
      collection: 'receipts',
      key: { shop: 'Lamps', date, total: { minor: 4990, currency: 'EUR' } },
      values: { what: 'One lamp' },
      source: 'm-7',
    }),
    says('One receipt is in the list.'),
  );
  await app.run('receipts');
  const firings = () => d.rows("SELECT state, ended_at FROM occurrences WHERE automation = 'receipts'");
  await until('the receipt run ends', () => firings().some((r) => typeof r['ended_at'] === 'number'));
  // Only an unreadable receipt calls for a result card. A quiet run ends as nothing_to_do.
  assert.deepEqual(
    firings().map((r) => r['state']),
    ['nothing_to_do'],
    d.lines.slice(-8).join(''),
  );
  d.script.check();
  const rows = d.rows(
    `SELECT r.data, h.evidence ->> '$[0].kind' AS kind, h.evidence ->> '$[0].ref' AS ref
     FROM records r LEFT JOIN record_history h ON h.record_id = r.id AND h.rev = 1
     WHERE r.collection = 'receipts'`,
  );
  assert.deepEqual(
    rows.map((r) => JSON.parse(String(r['data'])) as JsonObject),
    [{ shop: 'Lamps', date, total: { minor: 4990, currency: 'EUR' }, what: 'One lamp' }],
    d.lines.slice(-8).join(''),
  );
  assert.deepEqual(
    rows.map((r) => [r['kind'], r['ref']]),
    [['mail', 'm-7']],
  );
  assert.deepEqual(mails.writes(), []);
});
