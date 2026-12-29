import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { FakeClock } from '../support/fake-clock.ts';
import { until } from '../support/model-lab.ts';
import { QUIET, privateDaemon, schedule, tool } from '../support/private-daemon.ts';
import { POSTS, posting, says } from '../support/strangers.ts';
import { factsOf, fakeTool, words } from '../support/tool-start.ts';
import { type WholeDaemon, inTwoHalves } from '../support/whole-daemon.ts';

const runs = (d: WholeDaemon, thread: string): unknown[] =>
  d
    .rows('SELECT state, state_reason FROM runs WHERE thread_id = ?', thread)
    .map((r) => [r['state'], r['state_reason']]);
const actions = (d: WholeDaemon, thread: string): unknown[] =>
  d
    .rows('SELECT a.state FROM actions a JOIN runs r ON r.id = a.run_id WHERE r.thread_id = ?', thread)
    .map((a) => a['state']);
const GONE = ['cancelled', 'device_removed'];

test('removed.files: a bot that is asked in a shared talk does not know the file of private work', async (t) => {
  const plan = (slug: string): JsonObject => ({
    ...{ name: `The ${slug}`, slug, script: QUIET },
    trigger: { kind: 'cron', expr: '0 8 * * *', tz: 'owner' },
  });
  const path = 'automations/gifts/automation.json';
  const x = await privateDaemon(t, [
    ...[schedule('create', { automation: plan('gifts') }), says('It is planned.')],
    ...[schedule('create', { automation: plan('tide') }), says('That one too.')],
    ...[tool('bot_admin', 'read'), tool('bot_admin', 'read', { path }), says('There is none.')],
    ...[tool('bot_admin', 'read', { path }), says('Here it is.')],
  ]);
  const { d } = x;
  assert.equal(await x.says(x.own, 'Look at the presents each morning.'), 'succeeded', x.log());
  assert.equal(await x.says(x.open, 'Look at the tide each morning.'), 'succeeded', x.log());
  const before = d.script.seen.length;
  assert.equal(await x.says(x.open, 'Which files do you have?'), 'succeeded', x.log());
  const list = d.script.seen[before + 1]?.blocks.at(-1)?.body ?? '';
  assert.match(list, /automations\/tide\//);
  assert.doesNotMatch(list, /gifts/);
  assert.match(x.back(), /there is no such file/);
  assert.equal(await x.says(x.own, 'And what is in the one here?'), 'succeeded', x.log());
  assert.match(x.back(), /The gifts/);
  d.script.check();
});

test('removed.work: with a phone its private work ends: what the model writes, and what waits for a yes', async (t) => {
  const post = posting();
  const modelClock = new FakeClock();
  const turns = [POSTS, POSTS, inTwoHalves('One', ' two.')];
  const {
    d,
    other,
    open,
    own,
    says: ask,
    log,
  } = await privateDaemon(t, turns, { modelClock, tools: [post] });
  const second = await d.thread();
  d.store.tx((x) => x.prepare('UPDATE threads SET private_to = ? WHERE id = ?').run([d.phone.id, second]));
  assert.equal(await ask(own, 'Tell the board.'), 'needs_owner', log());
  assert.equal(await ask(open, 'Tell them all.'), 'needs_owner', log());
  await d.phone.send(second, 'Think about the present.');
  await until('the model answers', () => d.script.seen.length === 3);

  await other.change('POST', `/devices/${d.phone.id}/revoke`);
  await until('it has ended', () => d.rows("SELECT id FROM runs WHERE state = 'running'").length === 0);
  assert.deepEqual([runs(d, own), runs(d, second)], [[GONE], [GONE]]);
  assert.deepEqual([actions(d, own), actions(d, open)], [['superseded'], ['proposed']]);
  assert.equal(runs(d, open).join(), 'needs_owner,', 'the shared work waits for its answer as before');
  const waits = d.rows("SELECT thread_id FROM cards WHERE kind = 'approval' AND state = 'open'");
  assert.deepEqual(
    waits.map((c) => c['thread_id']),
    [open],
  );
  await modelClock.advance(5_000);
  assert.deepEqual([d.script.seen.length, post.ran], [3, []]);
});

test('removed.sent: an act that had gone out before keeps its honest end', async (t) => {
  const [out, held] = [Promise.withResolvers<undefined>(), Promise.withResolvers<undefined>()];
  const post = fakeTool(
    'post',
    {
      send: {
        effect: 'external_effect',
        does: async () => {
          out.resolve(undefined);
          await held.promise;
          return words('It is on the board.');
        },
      },
    },
    {
      facts: () =>
        Promise.resolve(
          factsOf({ target: { to: 'the board' }, payload: new TextEncoder().encode('See you at noon') }),
        ),
    },
  );
  const { d, other, own, says: ask, log } = await privateDaemon(t, [POSTS], { tools: [post] });
  assert.equal(await ask(own, 'Tell the board.'), 'needs_owner', log());
  await d.approve();
  await out.promise;
  assert.deepEqual(actions(d, own), ['dispatched']);
  await other.change('POST', `/devices/${d.phone.id}/revoke`);
  held.resolve(undefined);
  await until('its end is known', () => actions(d, own).join() !== 'dispatched');
  assert.deepEqual([actions(d, own), runs(d, own), post.ran.length], [['confirmed'], [GONE], 1]);
  assert.equal(d.script.seen.length, 1, 'no model hears of it any more');
});

test('removed.without: the runs of its private talks end, too, in a start without the scheduler', async (t) => {
  const post = posting();
  const x = await privateDaemon(t, [POSTS, POSTS], { missing: 'scheduler', tools: [post] });
  const { d, other, open, own, says: ask, log } = x;
  assert.equal(await ask(own, 'Tell the board.'), 'needs_owner', log());
  assert.equal(await ask(open, 'Tell them all.'), 'needs_owner', log());
  await other.change('POST', `/devices/${d.phone.id}/revoke`);
  assert.deepEqual([runs(d, own), actions(d, own)], [[GONE], ['superseded']]);
  assert.deepEqual([runs(d, open).join(), actions(d, open)], ['needs_owner,', ['proposed']]);
});
