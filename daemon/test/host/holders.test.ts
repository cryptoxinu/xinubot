import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { until } from '../support/model-lab.ts';
import {
  BOOTED,
  HOUR,
  LAPTOP,
  MINUTE,
  ends,
  feeds,
  goOn,
  notices,
  passes,
  pausedBy,
  prepare,
  returns,
  signedRestart,
  tail,
} from '../support/restart-lab.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';
import { says } from '../vault/catch-lab.ts';

const BATTERY = /The battery of this Mac is nearly empty\. Everything goes on once it is plugged in/;
const RESTART = /The Mac is about to be restarted\./;
const bot = () => says('Hello.');

const isPrepared = (d: WholeDaemon): Promise<unknown> =>
  ends(d, prepare(d, signedRestart(d, Date.now() + 10 * MINUTE)));
async function empties(d: WholeDaemon): Promise<void> {
  await feeds(d, { ...LAPTOP, onMains: false, percent: 9 });
  await until('it holds', () => pausedBy(d)?.includes('power') === true);
}
async function laptop(t: TestContext): Promise<{ d: WholeDaemon; thread: string }> {
  const d = await wholeDaemon(t, bot, BOOTED);
  return { d, thread: await d.thread() };
}
const answers = async (d: WholeDaemon, thread: string): Promise<void> =>
  assert.equal(await d.ask(thread, 'Are you there?'), 'succeeded', tail(d));

test('pause.holders.daemon: the battery first, then a restart that nobody does: the battery holds on', async (t) => {
  const { d, thread } = await laptop(t);
  await empties(d);
  await isPrepared(d);
  assert.equal(pausedBy(d), 'restart+power');
  await d.waited(45 * MINUTE);
  await until('nobody waits for the restart', () => pausedBy(d) === 'power');
  assert.match(notices(d, 'host_restart')[0]?.text ?? '', /^The Mac was not restarted\. The battery/);
  await feeds(d, { onMains: true, percent: 30 });
  await until('it goes on', () => pausedBy(d) === null);
  await answers(d, thread);
});

test('pause.holders.daemon: a restart first, then the battery: plugged in, the restart holds on', async (t) => {
  const { d, thread } = await laptop(t);
  await isPrepared(d);
  await empties(d);
  assert.equal(pausedBy(d), 'restart+power');
  await feeds(d, { onMains: true, percent: 30 });
  await until('the battery is no reason any more', () => pausedBy(d) === 'restart');
  // The Mac may still be restarted, and nothing has begun meanwhile.
  assert.equal(notices(d, 'host_restart')[0]?.text.startsWith('Everything has stopped'), true);
  assert.deepEqual(await goOn(d, 'restart'), { paused: false });
  await answers(d, thread);
});

test('pause.holders.daemon: "Do not restart it" leaves the battery and the owner’s pause alone', async (t) => {
  const { d, thread } = await laptop(t);
  await d.phone.change('POST', '/pause', {});
  await isPrepared(d);
  await empties(d);
  assert.equal(pausedBy(d), 'owner+restart+power');
  const left = await goOn(d, 'restart');
  assert.equal(left['paused'], true);
  assert.match(left['held'] as string, BATTERY);
  assert.match(left['held'] as string, /Your own pause still stands\./);
  assert.equal(pausedBy(d), 'owner+power');
  const { restart } = (await d.phone.call('GET', '/host')) as { restart: { state: string } };
  assert.equal(restart.state, 'none');
  // The word of the owner ends their own pause and says what still holds.
  const own = await goOn(d);
  assert.equal(own['paused'], true);
  assert.match(own['held'] as string, BATTERY);
  assert.doesNotMatch(own['held'] as string, RESTART);
  assert.equal(pausedBy(d), 'power');
  await feeds(d, { onMains: true, percent: 30 });
  await until('it goes on', () => pausedBy(d) === null);
  await answers(d, thread);
});

test('restart.deadline: it is stored, so a daemon that starts after it lets everything go on', async (t) => {
  const { d: old } = await laptop(t);
  await isPrepared(old);
  // Only the daemon was away, and nobody has restarted the Mac.
  const d = await returns(t, old, bot, { awayMs: HOUR, restarted: false });
  await passes(d, 'it goes on', () => pausedBy(d) === null);
  await passes(
    d,
    'it is said',
    () => notices(d, 'host_restart')[0]?.text === 'The Mac was not restarted. Everything goes on.',
  );
});

test('restart.deadline: what failed on the way is tried again, and a failure ends neither the way nor the time', async (t) => {
  const { d } = await laptop(t);
  const pause = d.host.port('pauseSwitch');
  const after = pause.after.bind(pause);
  let fails = 2;
  pause.after = () => (fails-- > 0 ? Promise.reject(new Error('the disk is full')) : after());
  await prepare(d, signedRestart(d, Date.now() + 10 * MINUTE)).catch(() => undefined);
  assert.equal(pausedBy(d), 'restart');
  const state = async (): Promise<string> =>
    ((await d.phone.call('GET', '/host')) as { restart: { state: string } }).restart.state;
  for (let i = 0; i < 8 && (await state()) !== 'ready'; i++) {
    await d.waited(31_000);
    await d.waited(31_000);
  }
  assert.equal(await state(), 'ready', tail(d));
  assert.match(notices(d, 'host_restart')[0]?.text ?? '', /^Everything has stopped/);

  // The first try to let go cannot be written.
  const write = pause.write.bind(pause);
  let refuses = 1;
  pause.write = (...a) => {
    if (refuses-- > 0) throw new Error('the disk is full');
    write(...a);
  };
  await d.waited(45 * MINUTE);
  await passes(d, 'it goes on at the next look', () => pausedBy(d) === null, 5000);
});

test('power.order: an older reading never takes the place of a newer one', async (t) => {
  const { d } = await laptop(t);
  await feeds(d, { ...LAPTOP, onMains: false, percent: 9, n: 20 });
  await until('it holds', () => pausedBy(d) === 'power');
  // It was taken before, and comes later.
  await d.mac.call('daemon.power_changed', { ...LAPTOP, percent: 60, n: 19 });
  await d.mac.call('daemon.power_changed', { ...LAPTOP, percent: 60, n: 20 });
  assert.equal(pausedBy(d), 'power');
  // The same for an answer that was on its way while Xinu Host said something newer.
  Object.assign(d.mac.power, { ...LAPTOP, percent: 70, n: 18 });
  const asked = (): number => d.mac.calls.filter((c) => c.method === 'system.power').length;
  const before = asked();
  await d.waited(HOUR);
  await until('it was asked', () => asked() > before);
  assert.equal(pausedBy(d), 'power');
  await d.mac.call('daemon.power_changed', { ...LAPTOP, percent: 60, n: 21 });
  await until('it goes on', () => pausedBy(d) === null);
});
