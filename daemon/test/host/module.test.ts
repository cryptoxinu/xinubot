import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import type { HealthAnswer, HostAnswer, JsonObject, SetupAnswer } from '@xinu/proto';
import { holdsOf } from '../../src/engine/rows.ts';
import { Http } from '../../src/web/http.ts';
import { STAY_AWAKE } from '../../src/host/awake.ts';
import { READINESS } from '../../src/host/readiness.ts';
import { RESTART_STEPS } from '../../src/host/restart.ts';
import { atWork, engineStart, queueRun, rest } from '../support/engine-start.ts';
import { page, startFixtureWeb } from '../support/fixture-web.ts';
import { until } from '../support/model-lab.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';
import { says } from '../vault/catch-lab.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const LAPTOP = { onMains: true, hasBattery: true, percent: 80 };

const hostOf = async (d: WholeDaemon): Promise<HostAnswer> =>
  (await d.phone.call('GET', '/host')) as unknown as HostAnswer;
const stateOf = async (d: WholeDaemon, id: string): Promise<string | undefined> =>
  (await hostOf(d)).rows.find((r) => r.id === id)?.state;
const healthOf = async (d: WholeDaemon, component: string) =>
  ((await d.phone.call('GET', '/health')) as unknown as HealthAnswer).components.filter(
    (c) => c.component === component,
  );
const setUp = async (d: WholeDaemon) =>
  ((await d.phone.call('GET', '/setup')) as unknown as SetupAnswer).rows.find((r) => r.name === 'host_ready');
interface Told {
  code: string;
  text: string;
  opens?: JsonObject;
}
const notices = (d: WholeDaemon, code: string): Told[] =>
  d
    .rows("SELECT body FROM cards WHERE kind = 'notice' ORDER BY id")
    .map((c) => JSON.parse(String(c['body'])) as Told)
    .filter((body) => body.code === code);
/** Who holds everything back, or null. */
const heldBy = (d: WholeDaemon): string | null =>
  d.host.store.readTx((r) => holdsOf(r).map((h) => h.holder)).join('+') || null;
/** Asks the daemon until it is so. */
async function comes(what: string, isSo: () => Promise<boolean>): Promise<void> {
  const began = performance.now();
  while (!(await isSo())) if (performance.now() - began > 15_000) assert.fail(`it never came: ${what}`);
}
/** The look of the start has been made. */
async function looked(t: TestContext): Promise<WholeDaemon> {
  const d = await wholeDaemon(t, () => says('Yes.'));
  await until('the first look', () => d.mac.calls.some((c) => c.method === 'system.readiness'));
  await comes('the rows', async () => (await hostOf(d)).rows.length > 0);
  return d;
}
/** Xinu Host says how the Mac is fed, and the daemon has done what follows from it. */
const feeds = async (d: WholeDaemon, power: Partial<typeof LAPTOP>): Promise<void> => {
  Object.assign(d.mac.power, power);
  await d.mac.call('daemon.power_changed', { ...d.mac.power });
};

test('readiness.rows: what is wrong is a row, one notice and the next step, and the owner can leave it', async (t) => {
  const d = await looked(t);
  const first = await hostOf(d);
  assert.deepEqual(
    first.rows.map((r) => r.id),
    READINESS,
  );
  // Nobody has measured this Mac, and nothing says so but the rows.
  const unknown = first.rows.filter((r) => r.state === 'unknown').map((r) => r.id);
  for (const id of ['lid', 'clock', 'login_door']) assert.ok(unknown.includes(id), id);
  assert.equal(await stateOf(d, 'sleep'), 'right');
  assert.equal((await setUp(d))?.state, 'later');

  // No talk yet: it is still news once there is one.
  d.mac.readiness = { ...d.mac.readiness, sleepAfterMinutes: 10, restartsAfterPowerCut: false };
  await d.waited(HOUR);
  await until(
    'the hour has passed',
    () => d.mac.calls.filter((c) => c.method === 'system.readiness').length > 1,
  );
  await comes('the row', async () => (await stateOf(d, 'sleep')) === 'wrong');
  assert.deepEqual(notices(d, 'host_readiness'), []);
  await d.thread();
  await d.waited(HOUR);
  await until('the owner is told', () => notices(d, 'host_readiness').length > 0);
  const [told, ...more] = notices(d, 'host_readiness');
  assert.deepEqual(more, [], 'one notice for both');
  assert.match(told?.text ?? '', /Sleep: .+\nAfter a power cut: /);
  assert.deepEqual(told?.opens, { place: 'host', values: { row: 'sleep' } });
  const step = await setUp(d);
  assert.equal(step?.state, 'next');
  assert.match(step.reason ?? '', /^Sleep: This Mac falls asleep by itself/);
  assert.equal((await healthOf(d, 'host.sleep'))[0]?.state, 'degraded');

  await d.phone.change('POST', '/host/readiness/sleep/leave');
  assert.match((await healthOf(d, 'host.sleep'))[0]?.detail ?? '', /^You chose to leave this\./);
  assert.equal((await hostOf(d)).next, 'autorestart');
  for (const [id, code] of [
    ['mains', 'conflict'],
    ['volume', 'not_found'],
  ] as const)
    await assert.rejects(d.phone.change('POST', `/host/readiness/${id}/leave`), { code });

  d.mac.readiness = { ...d.mac.readiness, sleepAfterMinutes: 0, restartsAfterPowerCut: true };
  await d.waited(HOUR);
  await comes('it is right again', async () => (await stateOf(d, 'autorestart')) === 'right');
  assert.equal(notices(d, 'host_readiness').length, 1);
  assert.equal((await hostOf(d)).next, undefined);
});

test('readiness.rows: the owner of a laptop hears once what a closed lid does on the battery, before it does', async (t) => {
  const d = await looked(t);
  await d.thread();
  await feeds(d, { hasBattery: true, percent: 80 });
  await d.waited(HOUR);
  await until('it is said', () => notices(d, 'host_lid').length > 0);
  assert.match(
    notices(d, 'host_lid')[0]?.text ?? '',
    /^On its battery this Mac falls asleep as soon as its lid is closed, and Xinu Bot cannot stop that\. .+Keep it plugged in/,
  );
  await d.waited(HOUR);
  await d.waited(HOUR);
  assert.equal(notices(d, 'host_lid').length, 1);

  d.mac.readiness = { ...d.mac.readiness, lidClosed: true };
  await feeds(d, { onMains: false });
  await comes('the row', async () => (await stateOf(d, 'lid')) === 'wrong');
});

test('readiness.rows: asked in a talk whether the Mac can be left alone, code answers and no model does', async (t) => {
  const d = await looked(t);
  await d.phone.send(await d.thread(), 'Is the Mac ready to be left alone?');
  await until('it is answered', () => notices(d, 'host_ready').length === 1);
  assert.match(notices(d, 'host_ready')[0]?.text ?? '', /^I cannot say for sure/);
  assert.deepEqual(d.script.seen, []);
});

test('power.steps: low it says so once, nearly empty it pauses, and plugged in it goes on by itself', async (t) => {
  const d = await looked(t);
  await d.thread();
  const paused = (): string | null => heldBy(d);
  const power = d.host.port('hostPower');
  await feeds(d, { ...LAPTOP, onMains: false, percent: 40 });
  assert.equal(power.allowsBackground(), true);
  for (const percent of [19, 15, 12]) await feeds(d, { percent });
  await until('it is said', () => notices(d, 'host_battery_low').length > 0);
  assert.deepEqual([power.allowsBackground(), paused()], [false, null]);
  assert.equal(await d.ask(await d.thread(), 'Are you there?'), 'succeeded', 'the owner is still answered');

  await feeds(d, { percent: 9 });
  await until('it pauses', () => paused() === 'power');
  const low = async (): Promise<unknown[]> => {
    await d.phone.sync();
    return d.phone.applied().flatMap((e) => (e.type === 'host.low_power' ? [e.payload] : []));
  };
  await comes('every device hears of it', async () => (await low()).length > 0);
  await feeds(d, { percent: 8 });
  assert.deepEqual(await low(), [{ percent: 9 }]);

  await feeds(d, { onMains: true, percent: 12 });
  assert.equal(paused(), 'power', 'not before there is enough for the next time');
  await feeds(d, { percent: 30 });
  await until('it goes on', () => paused() === null);
  assert.equal(power.allowsBackground(), true);
  assert.equal(notices(d, 'host_battery_low').length, 1);
  assert.equal(await d.ask(await d.thread(), 'And now?'), 'succeeded');
});

test('power.steps: on a low battery what nobody waits for does not begin, and what is under way ends', async (t) => {
  let allows = true;
  const x = await engineStart(t, {
    wire: (h) => h.provide('hostPower', { allowsBackground: () => allows, goOn: () => undefined }),
  });
  const w = await atWork(x);
  allows = false;
  const waits = queueRun(x, { thread: x.thread(), source: 'automation' });
  const asked = x.say(x.thread(), 'What is on today?');
  await rest();
  await x.clock.advance(MINUTE);
  assert.deepEqual([x.run(waits).state, x.run(asked).state], ['queued', 'succeeded']);
  assert.equal((await w.end()).state, 'succeeded');
  allows = true;
  x.e.queue.pulse();
  await x.clock.advance(MINUTE);
  assert.equal(x.run(waits).state, 'succeeded');
});

test('host.clock.daemon: an answer from the internet that was asked for anyway settles the clock, and until then the row says what it waits for', async (t) => {
  const web = await startFixtureWeb(t);
  web.set('/a', { body: page('A', 'words') });
  const d = await wholeDaemon(t, () => says('Yes.'), { web });
  const row = async () => (await hostOf(d)).rows.find((r) => r.id === 'clock');
  await comes('the rows', async () => (await row()) !== undefined);
  const before = await row();
  assert.equal(before?.state, 'unknown');
  assert.match(before.detail, /compared with the time that comes with the next answer from the internet/);
  // As the look for a new version and each connection asks: over the one guarded way out.
  assert.equal(await d.host.need('web'), 'ready');
  const http = new Http({ dialer: () => d.host.port('guardedDialer'), clock: d.host.clock, ca: web.ca });
  const got = await http.ask({
    ...{ url: new URL(web.url('example.com', '/a')), signal: t.signal, asker: { credentialId: '' } },
    ...{ totalMs: 30_000, maxBytes: 10_000 },
  });
  assert.equal(got.status, 200);
  await d.waited(HOUR);
  await comes('the clock is right', async () => (await row())?.state === 'right');
});

test('awake.held: asked for at the start and with each look at the host, and Health says when it is not given', async (t) => {
  const d = await looked(t);
  const asks = (): number => d.mac.calls.filter((c) => c.method === 'system.keep_awake').length;
  assert.deepEqual(d.mac.awake, STAY_AWAKE);
  const [row, ...more] = await healthOf(d, 'host.awake');
  assert.deepEqual([row?.state, more], ['ok', []]);
  assert.match(row?.detail ?? '', /A closed lid on the battery.+puts it to sleep all the same\.$/);
  const before = asks();
  await d.waited(6 * MINUTE);
  await until('it is asked for again', () => asks() > before);

  d.mac.givesAwake = false;
  await d.waited(6 * MINUTE);
  await comes('Health says so', async () => (await healthOf(d, 'host.awake'))[0]?.state === 'degraded');
  await d.stop();
  assert.equal(d.mac.awake, null, 'it ends with the daemon');
});

test('host_restart.guide: the page for the administrator has the steps that the card shows', () => {
  const page = readFileSync(join(import.meta.dirname, '../../../docs/operations/host-restart.md'), 'utf8');
  const at = RESTART_STEPS.map((step, i) => page.indexOf(`${i + 1}. ${step}`));
  assert.ok(
    at.every((n, i) => n > (at[i - 1] ?? 0)),
    JSON.stringify(at),
  );
});
