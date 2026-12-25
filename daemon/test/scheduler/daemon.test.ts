import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type {
  AutomationPutAnswer,
  AutomationRef,
  AutomationView,
  AutomationsAnswer,
  Json,
  JsonObject,
  ReminderAnswer,
  ReminderCard,
  UpcomingAnswer,
} from '@xinu/proto';
import type { Automation } from '../../src/scheduler/automation.ts';
import { WHY, automation } from '../support/automations.ts';
import { calls, says } from '../support/loop-lab.ts';
import { until } from '../support/model-lab.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';

const DAY = 24 * 60 * 60_000;
const card: Turn = calls({
  name: 'send_card',
  args: { op: 'text', markdown: 'The shop has three lamps left.' },
});
const TURNS = [card, says('Done.')];
const logOf = (x: WholeDaemon): string => x.lines.slice(-8).join('');

/** What an app does with work that begins by itself: every one of its routes, over HTTP, with the fields of the contract. */
function appOf(x: WholeDaemon) {
  const { phone } = x;
  const path = (a: { bot?: string; slug: string }, act = ''): string =>
    `/automations/${a.bot ?? 'primary'}/${a.slug}${act}`;
  const app = {
    all: async () => ((await phone.call('GET', '/automations')) as unknown as AutomationsAnswer).automations,
    one: async (slug: string): Promise<AutomationView> =>
      (await app.all()).find((a) => a.slug === slug) ?? assert.fail(`there is no ${slug}`),
    put: async (a: Automation) => {
      const body = { automation: a as unknown as Json };
      return (await phone.change('PUT', path(a), body)) as unknown as AutomationPutAnswer;
    },
    signed: (...items: AutomationRef[]): JsonObject => ({
      clientOpId: `enable-${items.map((i) => `${i.slug}-${i.version}`).join('-')}`,
      authority: phone.own({
        kind: 'automation',
        items: items as unknown as Json,
        purpose: 'enable',
      }) as unknown as Json,
    }),
    enable: (...items: AutomationRef[]) => phone.call('POST', '/automations/enable', app.signed(...items)),
    state: (slug: string, state: 'pause' | 'disable') =>
      phone.change('POST', path({ slug }, '/state'), { state }),
    run: (slug: string) => phone.change('POST', path({ slug }, '/run')),
    remind: async (body: JsonObject) =>
      (await phone.change('POST', '/reminders', { bot: 'primary', ...body })) as unknown as ReminderAnswer,
    reminder: async (slug: string, body: JsonObject) =>
      (await phone.change('POST', `/reminders/primary/${slug}/state`, body)) as unknown as ReminderAnswer,
    upcoming: async () =>
      ((await phone.call('GET', '/reminders/upcoming?limit=20&days=30')) as unknown as UpcomingAnswer)
        .firings,
  };
  return app;
}
async function start(t: TestContext, turns: Turn[] = TURNS) {
  const x = await wholeDaemon(t, turns);
  assert.equal(await x.host.need('scheduler'), 'ready', logOf(x));
  return { x, app: appOf(x) };
}
const daily = (o: Partial<Automation> = {}): Automation =>
  automation({ prompt: 'Look at the shop.', why: WHY, ...o });

test('daemon.scheduler: made, signed and paused in the app, it fires once at its time and shows what it did', async (t) => {
  const { x, app } = await start(t);
  const once = daily({ trigger: { kind: 'once', at: x.host.clock.now() + 5000 } });
  const made = await app.put(once);
  assert.deepEqual([made.free, typeof made.proposalId], [false, 'string']);
  const waiting = await app.one('shop');
  assert.deepEqual([waiting.enabled, waiting.approvedVersion], [false, undefined]);
  const { waiting: sheet } = waiting;
  assert.deepEqual(sheet?.ref, made.ref);
  for (const part of ['Look at the shop.', 'dollars', WHY])
    assert.ok(sheet?.text.includes(part), sheet?.text);

  await assert.rejects(app.run('shop'), /conflict/, 'nobody has allowed it');
  await assert.rejects(app.enable({ ...made.ref, digest: 'f'.repeat(64) }), /approval_mismatch/);
  await app.enable(made.ref);
  await until('it is done', () => x.rows("SELECT id FROM occurrences WHERE state = 'done'").length === 1);
  const done = await app.one('shop');
  assert.deepEqual([done.last?.state, done.enabled, done.unread], ['done', false, 1], logOf(x));
  assert.equal(x.rows("SELECT id FROM cards WHERE kind = 'text'").length, 1);
  const [run] = x.rows('SELECT attended, automation FROM runs');
  assert.deepEqual({ ...run }, { attended: 0, automation: 'shop' });
  x.script.check();

  // A free one needs no signature, and pausing or stopping needs none either.
  const free = await app.put(automation({ slug: 'tide' }));
  assert.deepEqual([free.free, (await app.one('tide')).enabled], [true, true]);
  await app.state('tide', 'pause');
  const paused = await app.one('tide');
  assert.deepEqual([paused.holds.map((h) => h.cause), paused.next], [['owner'], []]);
  await assert.rejects(app.run('tide'), /You paused it/);
  await app.enable(paused.again?.ref ?? assert.fail('a signature starts it again'));
  assert.deepEqual((await app.one('tide')).holds, []);
  await app.state('tide', 'disable');
  assert.equal((await app.one('tide')).enabled, false);
});

test('daemon.reminders: made, moved, held by the phone, done and taken away, all by the app alone', async (t) => {
  const { x, app } = await start(t, []);
  const made = await app.remind({ text: 'Water the plants', at: '20m' });
  assert.match(made.line, /^Reminder set for /);
  const [firing] = await app.upcoming();
  assert.deepEqual([firing?.slug, firing?.text], [made.slug, 'Water the plants']);
  const { firingId, rev } = firing ?? assert.fail();
  await x.phone.change('POST', '/reminders/held', { deviceId: x.phone.id, held: [{ firingId, rev }] });
  await assert.rejects(
    x.phone.change('POST', '/reminders/held', { deviceId: 'dev_01JZ0000000000000000000009', held: [] }),
    /invalid_argument/,
  );
  const edited = await app.reminder(made.slug, { state: 'edit', text: 'Water the roses' });
  assert.equal(edited.slug, made.slug);
  assert.notEqual((await app.upcoming())[0]?.rev, rev, 'the phone sees that what it holds is old');
  await app.reminder(made.slug, { state: 'undo' });
  assert.equal((await app.upcoming())[0]?.text, 'Water the plants');

  x.later(21 * 60_000);
  const from = new Date(x.host.clock.now() + 9 * DAY).toISOString().slice(0, 16);
  const other = await app.remind({ text: 'Later', every: 'day', at: from });
  const cards = () =>
    x
      .rows("SELECT state, body FROM cards WHERE kind = 'reminder'")
      .map((c) => ({ state: c['state'], ...(JSON.parse(String(c['body'])) as ReminderCard) }));
  await until('it comes', () => cards().length === 1);
  const [come] = cards();
  assert.deepEqual([come?.text, come?.firingId, come?.state], ['Water the plants', firingId, 'open']);
  await app.reminder(made.slug, { state: 'snooze', firingId, until: 'tomorrow' });
  assert.ok((await app.upcoming()).some((f) => f.slug === made.slug));
  await app.reminder(made.slug, { state: 'done' });
  await app.reminder(other.slug, { state: 'remove' });
  assert.deepEqual(await app.upcoming(), []);
  assert.deepEqual([x.script.seen.length, x.rows('SELECT id FROM runs').length], [0, 0], 'no model');
});

test('daemon.scheduler_killed: killed as the owner starts it by hand, it is done once', async (t) => {
  for (const point of ['after_occ_start', 'before_occ_answer', 'after_occ_answer', 'before_occ_settle'])
    await t.test(point, async (t) => {
      const { x, app } = await start(t);
      const { ref } = await app.put(daily());
      await app.enable(ref);
      x.phone.drop();
      const first = await x.asProcess({ XINU_FAULT: `${point}:1` });
      // The connection may end before the answer has come.
      await app.run('shop').catch(() => undefined);
      assert.deepEqual(await first.ended, { code: null, signal: 'SIGKILL' });
      const second = await x.asProcess();
      const end = performance.now() + 60_000;
      while ((await app.one('shop')).last?.state !== 'done') {
        assert.ok(performance.now() < end, second.lines().slice(-6).join('\n'));
        await x.phone.sync();
      }
      await second.helper.call('daemon.shutdown', {});
      await second.ended;
      assert.deepEqual(
        x.rows('SELECT state FROM occurrences').map((o) => o['state']),
        ['done'],
      );
      assert.equal(x.rows('SELECT id FROM runs').length, 1);
      assert.equal(x.rows("SELECT id FROM cards WHERE kind = 'text'").length, 1);
      assert.equal(x.rows('SELECT card_id FROM deliveries').length, 1);
    });
});

test('enable.killed: a daemon that dies as the owner signs four has all of them switched on, or none', async (t) => {
  for (const [point, on] of [
    ['before_accept_commit', 0],
    ['after_accept_commit', 4],
  ] as const)
    await t.test(point, async (t) => {
      const { x, app } = await start(t, []);
      const refs: AutomationRef[] = [];
      for (const slug of ['one', 'two', 'three', 'four']) refs.push((await app.put(daily({ slug }))).ref);
      const body = app.signed(...refs);
      const count = () => x.rows('SELECT slug FROM automations WHERE enabled = 1').length;
      x.phone.drop();
      const first = await x.asProcess({ XINU_FAULT: `${point}:1` });
      await x.phone.call('POST', '/automations/enable', body).catch(() => undefined);
      assert.deepEqual(await first.ended, { code: null, signal: 'SIGKILL' });
      assert.equal(count(), on);
      const second = await x.asProcess();
      await x.phone.call('POST', '/automations/enable', body);
      await second.helper.call('daemon.shutdown', {});
      await second.ended;
      assert.equal(count(), 4);
    });
});
