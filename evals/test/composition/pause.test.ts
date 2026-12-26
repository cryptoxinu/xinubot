import assert from 'node:assert/strict';
import { once } from 'node:events';
import { request } from 'node:http';
import { test } from 'node:test';
import { calls, says } from '../../src/world/story.ts';
import { type World, newWorld } from '../../src/world/world.ts';

const MINUTE_MS = 60_000;
/** What a send that is under way has, at a pause, a cancel and a stop. */
const SEND_MS = 2000;
/** `Supervisor.orderly` of Xinu Host. */
const HOST_WAITS_MS = 10_000;

/**
 * What is left of the undo time shortly before the signal. A request that stays open keeps the gateway for longer: for
 * an even part of what a stop has beside the time of a send, half a second now and less with each module that stops.
 */
const LEFT_MS = 300;
/** The same when the request is opened. The daemon waits ten seconds for a body, so it still does when the time ends. */
const OPENED_MS = 4000;

/** Whether the daemon takes no request any more, which is the first thing that a stop does. */
const isRefused = (w: World): Promise<boolean> =>
  w.phone.call('GET', '/health').then(
    () => false,
    () => true,
  );
/** A request whose body never comes. The daemon says "continue" when it has the head and begins to wait for the body. */
async function openRequest(w: World): Promise<void> {
  const to = { host: '127.0.0.1', port: w.port, method: 'POST', path: '/v1/hello' };
  const open = request({ ...to, agent: false, headers: { expect: '100-continue' } });
  open.flushHeaders();
  await once(open, 'continue');
  // It is cut in the end, with the daemon.
  open.on('error', () => undefined);
}

test('composition.pause_mid_dispatch: what is under way ends, and what waits goes out only after the owner resumed', async (t) => {
  const w = await newWorld(t, {
    turns: [
      calls('fixture_mail', { op: 'draft', to: 'sam@known.example', text: 'the second' }),
      calls('fixture_post', { op: 'send', text: 'the first' }),
    ],
  });
  const mailRun = await w.ask('Write to Sam.');
  await w.runIs(mailRun, 'needs_owner');
  const postRun = await w.ask('Tell them when lunch is.');
  await w.runIs(postRun, 'needs_owner');
  const [mail, post] = [await w.actionOf(mailRun), await w.actionOf(postRun)];
  w.outside.hold();
  await w.approve(w.phone, mail);
  assert.equal((await w.action(mail))['state'], 'approved');
  await w.approve(w.phone, post);
  await w.outside.arrived(1);
  const paused = w.pause();
  await w.sees(
    'the switch',
    async () => (await w.rows("SELECT 1 FROM meta WHERE key = 'paused' AND value = '1'")).length > 0,
  );
  w.outside.release();
  await paused;

  await w.actionIs(post, 'confirmed');
  await w.passes(10 * MINUTE_MS);
  assert.deepEqual(w.outside.texts(), ['the first']);
  assert.equal((await w.action(mail))['state'], 'approved');
  // Nothing but the signature of a key that approves takes the switch back.
  await assert.rejects(w.phone.change('POST', '/resume'));
  await w.passes(MINUTE_MS);
  assert.deepEqual(w.outside.texts(), ['the first']);

  // A pause ends the runs as well, also the one that waited; its draft is still the owner's to send.
  await w.resume();
  await w.onDraft(w.phone, mail, 'send_now');
  await w.actionIs(mail, 'confirmed');
  assert.deepEqual(w.outside.texts(), ['the first', 'the second']);
  assert.equal((await w.run(mailRun))['state'], 'cancelled');
  assert.equal((await w.run(postRun))['state'], 'cancelled');
  w.provider.check();
  assert.deepEqual(await w.faults(), []);
});

test('composition.restart_paused: a daemon that comes back paused stays paused and sends nothing', async (t) => {
  const w = await newWorld(t, {
    turns: [calls('fixture_mail', { op: 'draft', to: 'sam@known.example', text: 'later' })],
  });
  const run = await w.ask('Write to Sam.');
  await w.runIs(run, 'needs_owner');
  const mail = await w.actionOf(run);
  await w.approve(w.phone, mail);
  await w.pause();
  for (const end of ['kill', 'stop'] as const) {
    await w[end]();
    await w.start();
    await w.passes(10 * MINUTE_MS);
    const waits = await w.ask(`Are you there after the ${end}?`);
    assert.equal((await w.run(waits))['state'], 'queued');
    assert.equal(w.outside.done.length, 0);
    assert.equal(w.provider.seen.length, 1);
  }
  assert.equal((await w.action(mail))['state'], 'approved');
  assert.equal((await w.action(mail))['undo_until'], null);
  w.provider.add(says('I am.'), says('I still am.'));
  await w.resume();
  await w.sees(
    'the questions that waited',
    async () => (await w.rows("SELECT 1 FROM runs WHERE state = 'succeeded'")).length === 2,
  );
  // What was held still waits for the owner's word.
  assert.equal(w.outside.done.length, 0);
});

test('composition.stop_mid_send: an orderly stop lets a send that is under way end, and its receipt is kept', async (t) => {
  const w = await newWorld(t, { turns: [calls('fixture_post', { op: 'send', text: 'the first' })] });
  const run = await w.ask('Tell them when lunch is.');
  await w.runIs(run, 'needs_owner');
  const post = await w.actionOf(run);
  w.outside.hold();
  await w.approve(w.phone, post);
  await w.outside.arrived(1);
  const stopped = w.stop();
  await w.sees('the stop has begun', () => isRefused(w));
  w.outside.release();
  await stopped;
  // Known before the end, so nobody has to look it up and the owner is asked nothing.
  assert.equal((await w.action(post))['state'], 'confirmed');
  w.provider.add(says('They know.'));
  await w.start();
  await w.runIs(run, 'succeeded');
  assert.deepEqual([w.outside.texts(), w.outside.looks], [['the first'], 0]);
  w.provider.check();
  assert.deepEqual(await w.faults(), []);
});

test('composition.stop_hung_send: a send that never ends is cut after two seconds, and the whole stop stays in its time', async (t) => {
  const w = await newWorld(t, { turns: [calls('fixture_post', { op: 'send', text: 'the first' })] });
  const run = await w.ask('Tell them when lunch is.');
  await w.runIs(run, 'needs_owner');
  const post = await w.actionOf(run);
  w.outside.hold();
  await w.approve(w.phone, post);
  await w.outside.arrived(1);
  const began = performance.now();
  await w.stop();
  const ms = performance.now() - began;
  assert.ok(ms >= SEND_MS, `it was cut after ${ms} ms`);
  // Xinu Host asks, and sends a signal that ends it only after these.
  assert.ok(ms < HOST_WAITS_MS, `it took ${ms} ms`);
  assert.equal((await w.action(post))['state'], 'unconfirmed', 'and that was written down');
  w.outside.release();
  await w.start();
  await w.actionIs(post, 'confirmed');
  assert.deepEqual(w.outside.texts(), ['the first']);
});

test('composition.stop_undo_ends: a mail whose undo time ends after the signal does not go out, though a request keeps the gateway', async (t) => {
  const w = await newWorld(t, {
    turns: [calls('fixture_mail', { op: 'draft', to: 'sam@known.example', text: 'the mail' })],
  });
  const run = await w.ask('Write to Sam.');
  await w.runIs(run, 'needs_owner');
  const mail = await w.actionOf(run);
  await w.approve(w.phone, mail);
  const until = Number((await w.action(mail))['undo_until']);
  const leave = (ms: number): Promise<void> => w.later(Math.max(0, until - w.clock.now() - ms));
  await leave(OPENED_MS);
  await openRequest(w);
  await leave(LEFT_MS);
  const stopped = w.stop();
  await w.sees('the stop has begun', () => isRefused(w));
  assert.ok(w.clock.now() < until, 'the signal came before the end of the undo time');
  await stopped;
  const said = w.daemon.lines.filter((l) => l.includes('"event":"stop.'));
  assert.ok(
    said.some((l) => l.includes('"module":"serve"')),
    `the request kept the gateway for all of its turn: ${said.join('\n')}`,
  );
  assert.ok(w.clock.now() > until, `the daemon still lived when the time ended: ${said.join('\n')}`);
  assert.equal(w.outside.done.length, 0);
  assert.equal((await w.action(mail))['state'], 'approved');

  // A start sends nothing by itself, so it is the owner's "Send now" that sends it.
  await w.start();
  await w.passes(10 * MINUTE_MS);
  assert.equal(w.outside.done.length, 0);
  await w.onDraft(w.phone, mail, 'send_now');
  await w.actionIs(mail, 'confirmed');
  await w.passes(10 * MINUTE_MS);
  assert.deepEqual(w.outside.texts(), ['the mail']);
});
