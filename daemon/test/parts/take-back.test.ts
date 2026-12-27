import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { Devices } from '../../src/gateway/devices.ts';
import { PARTS, TAKES_BACK } from '../../src/parts.ts';
import { automationApp } from '../support/automation-app.ts';
import { WHY, automation } from '../support/automations.ts';
import { until } from '../support/model-lab.ts';
import { next } from '../support/parts-lab.ts';
import { notMe, posting, told, withPaired } from '../support/strangers.ts';
import type { WholeDaemon } from '../support/whole-daemon.ts';

// "This was not me" while a part is missing: what that part would have taken back is owed, and done before it works again
// (R-665).

const NOT_YET = 'Not looked at yet: ';
const TOOLS = { tools: [posting()] };
const shop = automation({
  ...{ slug: 'shop', name: 'The shop', prompt: 'Look at the shop.', why: WHY, tools: ['post'] },
});
const owed = (d: WholeDaemon): number =>
  d.rows("SELECT 1 AS n FROM meta WHERE key = 'take_back_owed'").length;

/** The owner has paused a routine, and a phone that is not theirs has switched it on. */
async function switchedOn(t: TestContext) {
  const { d, other } = await withPaired(t, [], TOOLS);
  assert.equal(await d.host.need('scheduler'), 'ready');
  const [mine, theirs] = [automationApp(d.phone), automationApp(other)];
  await mine.enable((await mine.put(shop)).ref);
  await mine.state('shop', 'pause');
  await theirs.enable((await theirs.one('shop')).again?.ref ?? assert.fail('it can be started'));
  return { d, other };
}
const holdsOfShop = async (d: WholeDaemon): Promise<string[]> => {
  assert.equal(await d.host.need('scheduler'), 'ready', d.lines.slice(-6).join(''));
  return (await automationApp(d.phone).one('shop')).holds.map((h) => h.cause);
};

test('parts.take_back.list: each part that may be missing and takes something back is in the list, so that it is owed', async (t) => {
  const { d } = await withPaired(t, []);
  const takers = (d.host.port('devices') as Devices).takers();
  assert.deepEqual(takers.filter((part) => part in PARTS).sort(), [...TAKES_BACK].sort());
  assert.ok(!takers.includes(''), 'each says whose it is');
});

for (const way of ['missing', 'unwired', 'torn'] as const)
  test(`parts.take_back.scheduler: a routine that a stranger switched on stands still, though the scheduler was ${way} at the tap`, async (t) => {
    const { d: first, other } = await switchedOn(t);
    const second = await next(t, first, { ...TOOLS, [way]: 'scheduler' });
    await notMe(second, other);
    assert.ok(
      told(second).some((l) => l.startsWith(`${NOT_YET}${PARTS['scheduler']}.`)),
      told(second).join('\n'),
    );
    const third = await next(t, second, TOOLS);
    const lines = told(third);
    assert.ok(
      lines.includes('Paused, for it had switched them on: “The shop” of primary.'),
      lines.join('\n'),
    );
    assert.ok(!lines.some((l) => l.startsWith(NOT_YET)), lines.join('\n'));
    assert.equal(owed(third), 0);
    assert.deepEqual(await holdsOfShop(third), ['device']);
    const mine = automationApp(third.phone);
    await assert.rejects(mine.run('shop'), /never yours/);
    await mine.enable((await mine.one('shop')).again?.ref ?? assert.fail('the owner can start it'));
    assert.deepEqual(await holdsOfShop(third), []);
    await mine.run('shop');
  });

test('parts.take_back.judge: the signature of a stranger gives no right, also when nothing holds the routine', async (t) => {
  const { d: first, other } = await switchedOn(t);
  const second = await next(t, first, { ...TOOLS, missing: 'scheduler' });
  await notMe(second, other);
  second.store.tx((x) => x.prepare("DELETE FROM meta WHERE key = 'take_back_owed'").run());
  const third = await next(t, second, TOOLS);
  assert.deepEqual(await holdsOfShop(third), []);
  const mine = automationApp(third.phone);
  await assert.rejects(mine.run('shop'), /never yours switched it on/);
  await mine.enable((await mine.one('shop')).again?.ref ?? assert.fail('the owner can start it'));
  await mine.run('shop');
});

test('parts.take_back.put_away: what is found after the owner has put the card away gets a card of its own', async (t) => {
  const { d: first, other } = await switchedOn(t);
  const second = await next(t, first, { ...TOOLS, missing: 'scheduler' });
  await notMe(second, other);
  const [card] = second.rows(
    "SELECT id FROM cards WHERE json_extract(body, '$.code') = 'device_ended' AND state = 'open'",
  );
  await second.phone.answer(String(card?.['id']), { action: 'ack' });
  assert.deepEqual(told(second), []);
  const third = await next(t, second, TOOLS);
  assert.deepEqual(told(third), [
    '“A phone” is out.',
    'Paused, for it had switched them on: “The shop” of primary.',
  ]);
});

test('parts.take_back.all: each of these parts does its own at the next start that has it, whichever were missing', async (t) => {
  const { d: first, other } = await withPaired(t, [], TOOLS);
  assert.equal(await first.host.need('model-control'), 'ready');
  await first.phone.change('POST', '/models/automatic', { carefulFromMicro: 2_000_000 });
  await other.change('POST', '/models/automatic', { carefulFromMicro: 9_000_000 });
  first.store.tx((x) => {
    x.prepare(
      `INSERT INTO folders (id, space, label, path, opened_by, access, device_id, body, key_id, signature, created_at)
       VALUES (?, 'personal', 'Papers', '/papers', 'daemon', 'write', ?, '{}', 'k', 'x', 0)`,
    ).run([`fld_${'0'.repeat(26)}`, other.id]);
    x.prepare('INSERT INTO device_deeds (device_id, route, what, created_at) VALUES (?, ?, ?, 0)').run([
      ...[other.id, 'POST /secrets/{name}', `connector.acc_${'0'.repeat(26)}`],
    ]);
  });
  const openFolders = (d: WholeDaemon): number =>
    d.rows('SELECT id FROM folders WHERE revoked_at IS NULL').length;
  const careful = (d: WholeDaemon): unknown =>
    d.rows('SELECT careful_from_micro FROM model_bounds')[0]?.['careful_from_micro'];

  const second = await next(t, first, { ...TOOLS, missing: TAKES_BACK });
  await notMe(second, other);
  const [line = ''] = told(second).filter((l) => l.startsWith(NOT_YET));
  for (const part of TAKES_BACK) assert.ok(line.includes(PARTS[part] ?? assert.fail(part)), line);
  assert.deepEqual([openFolders(second), careful(second)], [1, 9_000_000], 'nobody was there to do it');

  // Not all of them are back at once: the card goes on saying what is not looked at.
  const third = await next(t, second, { ...TOOLS, missing: ['memory', 'scheduler'] });
  const lines = told(third);
  assert.deepEqual([openFolders(third), careful(third)], [0, 2_000_000]);
  for (const words of [
    /^Closed to every bot: .*Papers/,
    /^What Automatic may take is again/,
    /^It gave another key for /,
  ])
    assert.ok(
      lines.some((l) => words.test(l)),
      lines.join('\n'),
    );
  const [still = ''] = lines.filter((l) => l.startsWith(NOT_YET));
  assert.ok(still.startsWith(`${NOT_YET}${PARTS['memory']}, ${PARTS['scheduler']}.`), still);

  const last = await next(t, third, TOOLS);
  assert.equal(owed(last), 0);
  await until('the card is whole', () => !told(last).some((l) => l.startsWith(NOT_YET)));
});
