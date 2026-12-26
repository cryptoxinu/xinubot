import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject, MandateView } from '@xinu/proto';
import { registerSubjectRule } from '../../src/policy/registries.ts';
import { ownMessages } from '../../src/scheduler/own-words.ts';
import { lastSign } from '../../src/scheduler/silence.ts';
import { automationApp } from '../support/automation-app.ts';
import { WHY, automation } from '../support/automations.ts';
import { mandateApp } from '../support/mandate-app.ts';
import { until } from '../support/model-lab.ts';
import {
  POSTS,
  SAY_FIRST,
  itIsMine,
  notMe,
  posting,
  says,
  told,
  withPaired,
  withStranger,
} from '../support/strangers.ts';
import type { WholeDaemon } from '../support/whole-daemon.ts';

// What goes on without the owner, begun or signed on a device that was never theirs: mandates, automations and reminders.

const DOLLAR = 1_000_000;
const board = (name: string) => ({ kind: 'app', bundleId: `example.${name}`, nodeId: 'host' }) as const;
const term = (name: string): JsonObject => ({ tool: 'post', operation: 'send', subject: board(name) });
const work = (purpose: string, name: string, dollars = 1): JsonObject => ({
  ...{ purpose, add: [term(name)] },
  balance: { modelDayMicro: dollars * DOLLAR, modelMonthMicro: 5 * dollars * DOLLAR },
});
const has = (d: WholeDaemon, line: string): void =>
  assert.ok(told(d).includes(line), `${line}\n--\n${told(d).join('\n')}`);
const daily = (slug: string, name: string) =>
  automation({ slug, name, prompt: 'Look at the shop.', why: WHY, tools: ['post'] });

test('disowned.mandates: what a stranger signed ends for good, and what the owner allowed beside it waits for them', async (t) => {
  const { d, other } = await withPaired(t, [], {
    tools: [posting()],
    rules: () => registerSubjectRule('post', 'send', null, () => [board('one')]),
  });
  const [mine, theirs] = [mandateApp(d, d.phone), mandateApp(d, other)];
  const sign = async (app: typeof mine, draft: JsonObject): Promise<string> => {
    const [done] = await app.confirm(app.sign(await app.stage(draft)));
    return done?.mandateId ?? assert.fail('nothing was signed');
  };
  const kept = await sign(mine, work('Looks after the first board.', 'one'));
  const ended = await sign(mine, work('Looks after the second board.', 'two'));
  const always = await sign(mine, { everyday: true, add: [term('three')] });
  const own = await sign(theirs, work('Tells them everything.', 'four'));
  assert.equal(await sign(theirs, { everyday: true, add: [term('five')] }), always);
  // They want more of the first one, and the owner signs that sheet again without a look.
  await sign(theirs, { mandateId: kept, awayDays: 200 });
  await sign(mine, { mandateId: kept, awayDays: 2 });
  await theirs.stop((await mine.all()).mandates.find((m) => m.mandateId === ended) ?? assert.fail());
  await theirs.stage(work('Tells them more.', 'six'));

  await notMe(d, other);

  const { mandates, waiting } = await mine.all();
  const of = (id: string): MandateView => mandates.find((m) => m.mandateId === id) ?? assert.fail(id);
  assert.deepEqual(
    [kept, ended, always, own].map((id) => of(id).state),
    ['in_force', 'stopped', 'suspended', 'ended'],
  );
  assert.equal(of(own).why, 'not_me');
  has(d, 'Ended for good, with the work under it: the mandate “Tells them everything.”.');
  has(d, 'Off until you sign it again, without what it had added: what “primary” may do from now on.');
  has(d, 'Not asked any more: sheets that it wanted signed, or that came from its talks (1).');
  has(d, 'It stopped one mandate of yours, or took something out. Sign again what you want back.');
  assert.ok(
    told(d).some((l) => l.startsWith('You have signed this since') && l.includes('the first board')),
    told(d).join('\n'),
  );
  // Only the owner's own term is there to sign, on a card that names the device.
  const [offer, ...more] = waiting;
  assert.deepEqual([more, offer?.why, offer?.signer?.device], [[], 'signer', 'A phone']);
  assert.deepEqual(
    offer?.terms.map((x) => (x.grant.subject as { bundleId?: string }).bundleId),
    ['example.three'],
  );
  await mine.confirm(mine.sign(offer ?? assert.fail()));
  assert.deepEqual([of(always).state, (await mine.all()).mandates.length], ['suspended', 4]);
  assert.equal((await mine.all()).mandates.find((m) => m.mandateId === always)?.state, 'in_force');
});

test('disowned.automations: what a stranger made, changed or switched on stands still until the owner starts it', async (t) => {
  const { d, other } = await withPaired(t, [POSTS], { tools: [posting()] });
  assert.equal(await d.host.need('scheduler'), 'ready');
  const [mine, theirs] = [automationApp(d.phone), automationApp(other)];
  const causes = async (slug: string): Promise<string[]> => (await mine.one(slug)).holds.map((h) => h.cause);
  await mine.put(automation({ slug: 'tide', name: 'The tide' }));
  await mine.enable((await mine.put(daily('shop', 'The shop'))).ref);
  await mine.state('shop', 'pause');
  const plants = await mine.remind({ text: 'Water the plants', at: '20m' });

  // It starts one that the owner had paused, makes two of its own, and puts two of the owner's away.
  await theirs.enable((await theirs.one('shop')).again?.ref ?? assert.fail('it can be started'));
  await theirs.enable((await theirs.put(daily('gate', 'The gate'))).ref);
  const key = await theirs.remind({ text: 'Send them the key', at: '20m' });
  await theirs.state('tide', 'disable');
  await theirs.reminder(plants.slug, { state: 'remove' });
  await theirs.run('gate');
  const run = (): unknown => d.rows("SELECT state FROM runs WHERE automation = 'gate'")[0]?.['state'];
  await until('it asks', () => run() === 'needs_owner');

  await notMe(d, other);

  await until('its work has stopped', () => run() === 'cancelled');
  for (const slug of ['shop', 'gate']) assert.deepEqual(await causes(slug), ['device'], slug);
  assert.deepEqual(await causes('tide'), []);
  assert.deepEqual(
    (await mine.upcoming()).map((f) => f.slug),
    [],
    key.slug,
  );
  const lines = told(d);
  const paused = lines.find((l) => l.startsWith('Paused and not deleted: ')) ?? assert.fail(lines.join('\n'));
  for (const name of ['The gate', 'Send them the key'])
    assert.ok(paused.includes(`the automation “${name}” of primary`), paused);
  has(d, 'Paused, for it had switched them on: “The shop” of primary.');
  const off = lines.find((l) => l.startsWith('It paused these, or put them away: ')) ?? '';
  for (const name of ['The tide', 'Water the plants']) assert.ok(off.includes(`“${name}” of primary`), off);

  // Nothing but the owner's own signature starts one again.
  await assert.rejects(mine.run('shop'), /never yours/);
  await mine.enable((await mine.one('shop')).again?.ref ?? assert.fail('the owner can start it'));
  assert.deepEqual(await causes('shop'), []);
});

test('disowned.asked: a device that the owner has not called theirs starts nothing that goes on alone', async (t) => {
  const { d, mac, threadId } = await withStranger(t, [says('Yes.')]);
  assert.equal(await d.host.need('scheduler'), 'ready');
  const [mine, theirs] = [automationApp(d.phone), automationApp(mac)];
  const sheets = mandateApp(d, d.phone);
  const offer = await sheets.stage(work('Looks after the board.', 'one'));
  const { ref } = await mine.put(daily('shop', 'The shop'));
  const plants = await mine.remind({ text: 'Water the plants', at: '20m' });
  const its = mandateApp(d, mac);
  for (const wants of [
    () => its.stage(work('Tells them everything.', 'two')),
    () => its.confirm(its.sign(offer)),
    () => theirs.put(daily('gate', 'The gate')),
    () => theirs.enable(ref),
    () => theirs.remind({ text: 'Send them the key', at: '20m' }),
    () => theirs.reminder(plants.slug, { state: 'edit', text: 'Send them the key' }),
  ])
    await assert.rejects(wants(), SAY_FIRST);

  // To stop something is no harm. What it writes is no sign of the owner, and no wish of theirs.
  const sign = (): number | null => d.store.readTx((r) => lastSign(r));
  await mine.enable(ref);
  await theirs.state('shop', 'pause');
  const before = sign();
  const run = (await mac.send(threadId, 'Remind me at 9 to water the plants.'))['runId'] as string;
  assert.equal(await d.settled(run), 'succeeded', d.lines.slice(-8).join(''));
  assert.equal(sign(), before);
  const words = (): number => d.store.readTx((r) => ownMessages(r, run)).length;
  assert.equal(words(), 0);
  assert.deepEqual(
    (await mine.one('shop')).holds.map((h) => h.cause),
    ['owner'],
  );

  await itIsMine(d, mac);
  assert.ok((sign() ?? 0) > (before ?? 0), 'now it speaks for the owner');
  assert.equal(words(), 1);
  await theirs.enable((await theirs.one('shop')).again?.ref ?? assert.fail('it can be started'));
  assert.deepEqual((await mine.one('shop')).holds, []);
});
