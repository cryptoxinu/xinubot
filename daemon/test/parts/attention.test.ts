import assert from 'node:assert/strict';
import { test } from 'node:test';
import { putNotice } from '../../src/engine/health.ts';
import { classOf } from '../../src/attention/classes.ts';
import { setWord } from '../../src/attention/less.ts';
import { dayOf } from '../../src/engine/zone.ts';
import type { AttentionItem } from '../../src/gateway/push/types.ts';
import { registerJob } from '../../src/scheduler/registries.ts';
import { automationApp } from '../support/automation-app.ts';
import { automation, every } from '../support/automations.ts';
import { until } from '../support/model-lab.ts';
import { next } from '../support/parts-lab.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';
import { says } from '../vault/catch-lab.ts';

// When the owner may be told of something holds in every start, whichever part is missing (R-665).

const HOUR = 60 * 60_000;
const STOCK = 'test_stock';
const SHOP = {
  rules: () =>
    registerJob(STOCK, () => Promise.resolve({ result: 'report', text: 'The shop has it again.' }), {
      effectOf: () => 'free',
    }),
};
/** Sets the time of day of this Mac, on a day of its own for each. */
function at(d: WholeDaemon, hour: number): void {
  const now = d.host.clock.now();
  d.setClock(dayOf(now, 'UTC').to + hour * HOUR - now);
}
const inUtc = (d: WholeDaemon): void =>
  void d.store.tx((x) => x.prepare("UPDATE devices SET time_zone = 'UTC'").run());
const notice = (id: string, code = 'credit_low'): AttentionItem => ({
  ...{ id, bot: null, space: null, kind: 'notice', class: code, subject: `card:${id}`, asked: false },
});

/** Twelve notices that nobody waits for, each a card of its own: how many are sent, held and left as cards. */
function twelve(d: WholeDaemon): Record<string, number> {
  const ids = d.store.tx((x) =>
    Array.from({ length: 12 }, (_, i) =>
      String(putNotice(x, { code: 'credit_low', text: `Money runs out (${i}).` })),
    ),
  );
  const gate = d.host.port('attention') as unknown as { ask(i: AttentionItem): { as: string } };
  const said = ids.map((id) => gate.ask(notice(id)).as);
  return Object.fromEntries(['send', 'hold', 'card'].map((as) => [as, said.filter((x) => x === as).length]));
}

for (const part of ['scheduler', 'attention'])
  test(`parts.attention: without ${part} the quiet hours and the most that a day may ring hold`, async (t) => {
    const d = await wholeDaemon(t, () => says('Hello.'), { missing: part });
    inUtc(d);
    await d.thread();
    at(d, 3);
    assert.deepEqual(twelve(d), { send: 0, hold: 12, card: 0 });
    at(d, 17);
    const { send = 0, card = 0, hold } = twelve(d);
    assert.deepEqual([send + card, hold], [12, 0]);
    assert.ok(send <= 8, `${send} have rung`);
    // What the owner has to know at once rings at night, too.
    at(d, 3);
    const gate = d.host.port('attention');
    assert.equal(gate.offer(notice('crd_x', 'audit_broken')).channel, 'urgent');
    assert.equal(d.host.moduleOf('port', 'attentionWork'), part === 'scheduler' ? null : 'scheduler');
  });

test('parts.attention: what the owner wants less of makes no sound without the part that they say it to', async (t) => {
  const first = await wholeDaemon(t, () => says('Hello.'), SHOP);
  inUtc(first);
  assert.equal(await first.host.need('scheduler'), 'ready');
  const app = automationApp(first.phone);
  await first.thread();
  await app.on(
    automation({
      slug: 'news',
      name: 'News',
      trigger: every('0 12 * * *'),
      job: { runner: STOCK, params: {} },
    }),
  );
  await app.run('news');
  const card = (): string | undefined =>
    first.rows('SELECT card_id FROM deliveries WHERE card_id IS NOT NULL')[0]?.['card_id'] as
      string | undefined;
  await until('it is told', () => card() !== undefined);
  const id = card() ?? '';
  const c = first.store.readTx((r) => classOf(r, id)) ?? assert.fail('it is a result');
  first.store.tx((x) => setWord(x, c, 'never', first.host.clock.now()));
  first.store.tx((x) => x.prepare('DELETE FROM attention_log').run());

  const d = await next(t, first, { ...SHOP, missing: 'attention' });
  at(d, 12);
  const item = { ...notice(id), kind: 'result', class: undefined };
  const said = d.host.port('attention').offer(item as unknown as AttentionItem);
  assert.equal(said.channel, 'card');
  await until(
    'it is written down',
    () => d.rows('SELECT 1 FROM attention_log WHERE item_id = ?', id).length > 0,
  );
  assert.deepEqual(
    d
      .rows('SELECT channel, reason FROM attention_log WHERE item_id = ?', id)
      .map((x) => [x['channel'], x['reason']]),
    [['row', 'less']],
  );
});
