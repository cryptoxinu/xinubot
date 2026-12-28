import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { automationApp } from '../support/automation-app.ts';
import { WHY, automation } from '../support/automations.ts';
import { mandateApp } from '../support/mandate-app.ts';
import { WAYS, next } from '../support/parts-lab.ts';
import { says } from '../support/strangers.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';

// What the owner signs or stops while the routines are away holds for them at the next start that has them (R-665).

const MONTH = 30 * 24 * 60 * 60_000;
const bot = () => says('Hello.');
const shop = automation({ slug: 'shop', name: 'The shop', prompt: 'Look at the shop.', why: WHY });
const looksAfterIt: JsonObject = {
  purpose: 'Looks after the shop.',
  balance: { modelDayMicro: 1_000_000, modelMonthMicro: 5_000_000 },
  add: [
    {
      ...{ tool: 'schedule', operation: 'create', covers: ['automation'] },
      subject: { kind: 'job', bot: 'primary', name: 'shop' },
    },
  ],
};
const holdsOf = async (d: WholeDaemon): Promise<string[]> => {
  assert.equal(await d.host.need('scheduler'), 'ready', d.lines.slice(-6).join(''));
  return (await automationApp(d.phone).one('shop')).holds.map((h) => h.cause);
};
async function signs(d: WholeDaemon, draft: JsonObject): Promise<string> {
  const app = mandateApp(d, d.phone);
  const [done] = await app.confirm(app.sign(await app.stage(draft)));
  assert.equal(done?.state, 'in_force');
  return done.mandateId;
}
/** The mandate has reached its end, and the round that looks for that has been made. */
function ends(d: WholeDaemon): void {
  d.store.tx((t) => {
    t.prepare('UPDATE mandates SET not_after = 1').run([]);
    (d.host.port('mandates') as unknown as { upkeep(t: unknown): void }).upkeep(t);
  });
}

for (const way of WAYS)
  test(`parts.mandates.${way}: a mandate that is signed again or stopped without the routines frees or holds them all the same`, async (t) => {
    const first = await wholeDaemon(t, bot);
    assert.equal(await first.host.need('scheduler'), 'ready');
    await automationApp(first.phone).on(shop);
    const mandateId = await signs(first, looksAfterIt);
    first.store.tx((x) => x.prepare('UPDATE automations SET mandate_id = ?').run([mandateId]));
    ends(first);
    assert.deepEqual(await holdsOf(first), ['mandate']);

    const second = await next(t, first, { [way]: 'scheduler' });
    assert.notEqual(await second.host.need('scheduler'), 'ready');
    assert.equal(
      await signs(second, { ...looksAfterIt, mandateId, notAfter: Date.now() + MONTH }),
      mandateId,
    );

    const third = await next(t, second, {});
    assert.deepEqual(await holdsOf(third), [], 'nobody has to switch it on again');

    const fourth = await next(t, third, { [way]: 'scheduler' });
    assert.notEqual(await fourth.host.need('scheduler'), 'ready');
    const app = mandateApp(fourth, fourth.phone);
    await app.stop((await app.all()).mandates.find((m) => m.mandateId === mandateId) ?? assert.fail());

    const last = await next(t, fourth, {});
    assert.deepEqual(await holdsOf(last), ['mandate']);
  });
