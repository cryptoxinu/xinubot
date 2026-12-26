import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type {
  HeldAnswer,
  HeldGone,
  JsonObject,
  NoticeGone,
  NoticeShow,
  PushBody,
  UpcomingAnswer,
} from '@xinu/proto';
import { noticeOfFiring } from '../../src/gateway/push/words.ts';
import { automationApp } from '../support/automation-app.ts';
import { FakePush, PUSH_SECRET, PhoneBox, type Pushed } from '../support/fake-push.ts';
import { until } from '../support/model-lab.ts';
import type { ScriptedDevice } from '../support/scripted-client.ts';
import { itIsMine, letIn } from '../support/strangers.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';

const MINUTE = 60_000;
/** The app of this device reads the list and sets it, as it does in a wake. */
async function holds(it: ScriptedDevice, more: JsonObject = {}, but: readonly string[] = []) {
  const { seq, firings } = (await it.call(
    'GET',
    '/reminders/upcoming?days=14&limit=48',
  )) as unknown as UpcomingAnswer;
  const held = firings
    .filter((f) => !but.includes(f.text))
    .map(({ firingId, rev, unchecked }) => ({
      ...{ firingId, rev },
      ...(unchecked === undefined ? {} : { backup: true }),
    }));
  const { gone } = (await it.change('POST', '/reminders/held', {
    ...{ deviceId: it.id, held, ...more },
  })) as unknown as HeldAnswer;
  return {
    seq,
    gone,
    id: (text: string) => firings.find((f) => f.text === text)?.firingId ?? assert.fail(text),
  };
}

/** A phone whose app is closed, and a Mac that is the owner's too. */
async function start(t: TestContext) {
  const apple = await new FakePush().open(t);
  const x = await wholeDaemon(t, [], { apple: apple.options, secrets: { 'push.apns': PUSH_SECRET } });
  assert.equal(await x.host.need('scheduler'), 'ready', x.lines.slice(-8).join(''));
  const box = new PhoneBox();
  await x.phone.change('POST', '/push/register', {
    ...{ kind: 'alert', token: 'the-phone', environment: 'production', topic: 'bot.xinu.test' },
    pushKey: box.pushKey,
  });
  const mac = await letIn(x, x.phone);
  await itIsMine(x, mac);
  const open = (p: readonly Pushed[]): Promise<PushBody[]> =>
    Promise.all(p.map((q) => box.open(x.phone.id, q.payload)));
  /** What the phone was told to take away of what it had set by itself. */
  const told = async (): Promise<HeldGone[]> => (await open(apple.quiet)).flatMap((b) => b.held ?? []);
  /** What stands on its screen from here, by the id under which it stands. */
  const says = async (): Promise<Map<string, string>> => {
    const bodies = await open(apple.alerts);
    return new Map(
      apple.alerts.map((p, i) => [String(p.headers['apns-collapse-id']), String(bodies[i]?.body)]),
    );
  };
  const seen = async (what: string, is: () => Promise<boolean>): Promise<void> => {
    let isSo = false;
    await until(what, () => {
      void is().then((v) => (isSo = v));
      return isSo;
    });
  };
  const pushed = (): Promise<PushBody[]> => open(apple.alerts);
  return { apple, box, x, mac, told, says, seen, pushed, app: automationApp(mac), phone: x.phone };
}

test('push.held: moved, done or removed on another device, a closed phone hears of it at once, and again until it says so', async (t) => {
  const { x, app, phone, told, says, seen } = await start(t);
  const made = new Map<string, string>();
  for (const text of ['Water the plants', 'Feed the cat', 'Pay the rent', 'Call home'])
    made.set(text, (await app.remind({ text, at: '40m' })).slug);
  const slug = (text: string): string => made.get(text) ?? assert.fail(text);
  const held = await holds(phone);
  assert.deepEqual(held.gone, []);

  await app.reminder(slug('Water the plants'), { state: 'edit', at: '90m' });
  await app.reminder(slug('Feed the cat'), { state: 'done' });
  await app.reminder(slug('Pay the rent'), { state: 'remove' });
  const wrong = ['Water the plants', 'Feed the cat', 'Pay the rent']
    .map((text) => noticeOfFiring(held.id(text)))
    .sort();
  await x.waited(1000);
  const ids = async (): Promise<string[]> => [...new Set((await told()).flatMap((g) => g.ids))].sort();
  await seen('the phone is told', async () => (await ids()).length === wrong.length);
  assert.deepEqual(await ids(), wrong, 'and nothing of the one that stays');
  assert.ok(
    (await told()).every((g) => g.before > held.seq),
    'what it takes from a newer list is right',
  );

  // Apple may have held it back, so it comes again.
  const before = (await told()).length;
  await x.waited(16 * MINUTE);
  await x.waited(1000);
  await seen('it is told again', async () => (await told()).length > before);

  // Its app was woken and has read the list again.
  assert.deepEqual((await holds(phone)).gone, []);
  const after = (await told()).length;
  await x.waited(26 * MINUTE);
  await x.waited(1000);
  await x.waited(1000);
  assert.equal((await told()).length, after, 'it knows');
  const shown = await says();
  assert.deepEqual(
    wrong.filter((id) => shown.has(id)),
    [],
    'no wrong one rang, so none is corrected',
  );
});

test('push.held: a phone that never said so rings at the old time, and the right words take the place of the wrong ones', async (t) => {
  const { apple, x, app, phone, says, seen } = await start(t);
  const plants = await app.remind({ text: 'Water the plants', at: '20m' });
  const rent = await app.remind({ text: 'Pay the rent', at: '20m' });
  const cat = await app.remind({ text: 'Feed the cat', at: '20m' });
  const held = await holds(phone);
  await app.reminder(plants.slug, { state: 'edit', at: '3h' });
  await app.reminder(rent.slug, { state: 'remove' });
  // Taken back: the phone may have lost it by then, so it is rung from here.
  await app.reminder(cat.slug, { state: 'remove' });
  await x.waited(1000);
  await app.reminder(cat.slug, { state: 'undo' });

  await x.waited(20 * MINUTE + 6000);
  const at = (text: string): string => noticeOfFiring(held.id(text));
  await seen('all three have their words', async () => (await says()).size >= 3);
  const words = await says();
  assert.match(
    words.get(at('Water the plants')) ?? '',
    /^“Water the plants” does not come now\. The next time is /,
  );
  assert.equal(words.get(at('Pay the rent')), '“Pay the rent” was removed.');
  assert.equal(words.get(at('Feed the cat')), 'Feed the cat');
  const how = apple.alerts.find((p) => p.headers['apns-collapse-id'] === at('Pay the rent'))?.payload['aps'];
  assert.equal((how as JsonObject)['interruption-level'], 'passive', 'the wrong one has rung already');
});

test('push.held: what a phone holds is made up for when it did not say that it rang, and only then', async (t) => {
  const { x, app, phone, says, seen, pushed } = await start(t);
  const made = new Map<string, string>();
  for (const text of ['Water the plants', 'Feed the cat', 'Pay the rent'])
    made.set(text, (await app.remind({ text, at: '20m' })).slug);
  const held = await holds(phone);
  const at = (text: string): string => noticeOfFiring(held.id(text));
  await x.waited(20 * MINUTE + 1000);
  const came = (): number => x.rows("SELECT id FROM cards WHERE kind = 'reminder'").length;
  await until('they have come', () => came() === 3);
  assert.deepEqual(
    [...made.keys()].map((text) =>
      x.rows('SELECT state FROM pushes WHERE notice_id = ?', at(text)).map((r) => r['state']),
    ),
    [...made].map(() => ['waiting']),
    'the phone rings by itself',
  );
  // It shows the cat, and the rent is paid. Of the plants nobody has heard.
  await holds(phone, { shown: [held.id('Feed the cat')] });
  await app.reminder(made.get('Pay the rent') ?? '', { state: 'done', firingId: held.id('Pay the rent') });
  await x.waited(2 * MINUTE);
  await seen('the plants are made up for', async () => (await says()).has(at('Water the plants')));
  const all = await says();
  assert.deepEqual([all.has(at('Feed the cat')), all.has(at('Pay the rent'))], [false, false]);
  const body = (await pushed()).find((b) => b.body === 'Water the plants');
  assert.equal(body?.once, true, 'without a sound where it stands');
});

test('push.held: a phone whose app is gone or new is trusted no more', async (t) => {
  const { apple, box, x, app, phone, says, seen } = await start(t);
  await app.remind({ text: 'Water the plants', at: '20m' });
  await app.remind({ text: 'Feed the cat', at: '10m' });
  const trust = (): unknown[] =>
    x.rows('SELECT DISTINCT is_backup FROM held_firings').map((r) => r['is_backup']);
  const held = await holds(phone, {}, ['Feed the cat']);
  assert.deepEqual(trust(), [0]);
  apple.next.push({ status: 410, reason: 'Unregistered' });
  await x.waited(10 * MINUTE + 1000);
  await until('Apple knows no such app', () => trust()[0] === 1);

  await holds(phone, {}, ['Feed the cat']);
  assert.deepEqual(trust(), [0], 'what it says now counts again');
  await phone.change('POST', '/push/register', {
    ...{ kind: 'alert', token: 'another', environment: 'production', topic: 'bot.xinu.test' },
    pushKey: box.pushKey,
  });
  assert.deepEqual(trust(), [1]);
  await x.waited(10 * MINUTE);
  await seen('it rings from here at once', async () =>
    (await says()).has(noticeOfFiring(held.id('Water the plants'))),
  );
});

test('push.held: a Mac hears of it over its open line, says that it is done, and else hears of it again', async (t) => {
  const { x, mac, phone } = await start(t);
  const app = automationApp(phone);
  const { slug } = await app.remind({ text: 'Water the plants', at: '2h' });
  const other = await app.remind({ text: 'Pay the rent', at: '2h' });
  const listen = async (isDeaf: boolean): Promise<void> => {
    mac.loses = (frame) => {
      if (['show', 'gone'].includes(frame['type'] as string) && typeof frame['id'] === 'string' && !isDeaf)
        mac.ws?.send(JSON.stringify({ type: 'got', id: frame['id'] }));
      return false;
    };
    const pings = mac.frames('ping').length;
    await mac.connect({ path: '/notices' });
    await until('the first word', () => mac.frames('ping').length > pings);
  };
  const gone = (): HeldGone[] =>
    mac.frames('gone').flatMap((f) => (f.frame as unknown as NoticeGone).held ?? []);
  const left = (): unknown[] =>
    x.rows('SELECT firing_id FROM held_firings WHERE device_id = ? AND outdated_since IS NOT NULL', mac.id);
  await listen(true);
  const held = await holds(mac);
  await app.reminder(slug, { state: 'edit', at: '4h' });
  await until('it is told', () => gone().length === 1);
  assert.deepEqual(gone()[0]?.ids, [noticeOfFiring(held.id('Water the plants'))]);
  assert.equal(left().length, 1, 'it has not said that it did');

  // It slept, and hears of it as soon as it listens again.
  mac.drop();
  await listen(false);
  await until('it is told again', () => gone().length === 2);
  await until('it is known', () => left().length === 0);

  // One whose line is not there when the time comes rings for what was removed, and is corrected when it wakes.
  mac.drop();
  await app.reminder(other.slug, { state: 'remove' });
  await x.waited(2 * 60 * MINUTE + 10_000);
  await listen(false);
  const shown = (): (string | undefined)[] =>
    mac.frames('show').map((f) => (f.frame as unknown as NoticeShow).body.body);
  await until('it is corrected', () => shown().includes('“Pay the rent” was removed.'));
});

test('push.held: whoever says what they hold hears what of it is wrong by now', async (t) => {
  const { x, app, phone, says, seen } = await start(t);
  const { slug } = await app.remind({ text: 'Water the plants', at: '20m' });
  await app.remind({ text: 'Feed the cat', at: '20m' });
  const held = await holds(phone);
  const [plants, cat] = [held.id('Water the plants'), held.id('Feed the cat')];
  await app.reminder(slug, { state: 'remove' });
  // The list was read before, and the word on it comes after.
  const late = (await phone.change('POST', '/reminders/held', {
    ...{ deviceId: phone.id, held: [{ firingId: plants, rev: 'any' }], shown: [cat] },
  })) as unknown as HeldAnswer;
  assert.deepEqual(late.gone, [plants], 'the other one still comes');
  assert.deepEqual((await holds(phone, { shown: [cat, plants] })).gone, [plants], 'and one that it shows');

  // A device that waits for a word from here gets one.
  await phone.change('POST', '/reminders/held', { deviceId: phone.id, held: [] });
  const { firings } = (await phone.call('GET', '/reminders/upcoming')) as unknown as UpcomingAnswer;
  await phone.change('POST', '/reminders/held', {
    deviceId: phone.id,
    held: firings.map(({ firingId, rev }) => ({ firingId, rev, backup: true })),
  });
  await x.waited(20 * MINUTE + 1000);
  await seen('it rings from here', async () => (await says()).get(noticeOfFiring(cat)) === 'Feed the cat');
  // It is done on the Mac, and the phone still shows its own.
  const [card] = x.rows("SELECT id FROM cards WHERE kind = 'reminder'");
  assert.notEqual(card, undefined);
  const shows = async (): Promise<string[]> => (await holds(phone, { shown: [cat] })).gone;
  assert.deepEqual(await shows(), []);
  await app.reminder(
    x
      .rows("SELECT slug FROM automations WHERE enabled = 1 AND slug LIKE 'r-%'")
      .map((r) => String(r['slug']))[0] ?? assert.fail(),
    { state: 'done', firingId: cat },
  );
  assert.deepEqual(await shows(), [cat]);
});
