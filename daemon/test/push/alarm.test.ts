import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { AlarmSettings, AlarmsAnswer, JsonObject, PushBody } from '@xinu/proto';
import { nextLocal } from '../../src/engine/zone.ts';
import { AlarmPhone, HoldingDevice, STEPS, noticeIdOf } from '../support/alarm-phone.ts';
import { automationApp } from '../support/automation-app.ts';
import { FakePush, PUSH_SECRET, PhoneBox } from '../support/fake-push.ts';
import { until } from '../support/model-lab.ts';
import type { ScriptedDevice } from '../support/scripted-client.ts';
import { cardAbout, itIsMine, letIn } from '../support/strangers.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';

const MINUTE = 60_000;
interface Came {
  body: PushBody;
  level: string;
}

/** The phone that is to have the alarm, another phone and a Mac, all of the owner, over HTTP. */
async function start(t: TestContext, { hasPush = true, clockOff = 0 } = {}) {
  const apple = await new FakePush().open(t);
  const x = await wholeDaemon(t, [], {
    ...{ apple: apple.options, secrets: { 'push.apns': PUSH_SECRET }, clockOff },
  });
  assert.equal(await x.host.need('scheduler'), 'ready', x.lines.slice(-8).join(''));
  const boxes = new Map<string, PhoneBox>();
  const register = async (it: ScriptedDevice): Promise<void> => {
    if (!hasPush) return;
    const [box, token] = [new PhoneBox(), `of-${it.id}${boxes.has(it.id) ? '-new' : ''}`];
    boxes.set(it.id, box);
    await it.change('POST', '/push/register', {
      ...{ kind: 'alert', token, environment: 'production', topic: 'bot.xinu.test' },
      pushKey: box.pushKey,
    });
  };
  await register(x.phone);
  const second = await letIn(x, x.phone, 'phone');
  await itIsMine(x, second);
  await register(second);
  const mac = await letIn(x, x.phone);
  // The phone that let it in is not the one to say so.
  await second.answer(cardAbout(x, mac), { action: 'ack' });
  const app = automationApp(x.phone);
  const now = (): number => x.host.clock.now();
  const row = (firingId: string) => x.rows('SELECT * FROM alarms WHERE firing_id = ?', firingId)[0];
  /** One with a real alarm, and the name of its firing. */
  const alarm = async (text: string, at = '40m') => {
    const { slug, line } = await app.remind({ text, at, alarm: true });
    const id = (await app.upcoming()).find((f) => f.slug === slug)?.firingId ?? assert.fail(text);
    await until('it is seen', () => row(id) !== undefined);
    return { slug, line, id };
  };
  const cameTo = (it: ScriptedDevice, firingId: string): Promise<Came[]> =>
    Promise.all(
      apple.alerts
        .filter((p) => p.token === `of-${it.id}` && p.headers['apns-collapse-id'] === noticeIdOf(firingId))
        .map(async (p) => ({
          body: (await boxes.get(it.id)?.open(it.id, p.payload)) ?? assert.fail(),
          level: (p.payload['aps'] as { 'interruption-level': string })['interruption-level'],
        })),
    );
  const quietTo = (it: ScriptedDevice): number => apple.quiet.filter((p) => p.token === `of-${it.id}`).length;
  const view = async (by = x.phone) => (await by.call('GET', '/alarms')) as unknown as AlarmsAnswer;
  const lineOf = async (id: string): Promise<string> =>
    (await view()).alarms.find((a) => a.firingId === id)?.line ?? '';
  const isOut = (firingId: string): boolean =>
    x.rows("SELECT id FROM cards WHERE kind = 'reminder' AND body ->> '$.firingId' = ?", firingId).length > 0;
  /** Its time comes, and all that goes out for it at once has gone. */
  const comes = async (firingId: string, ms = 40 * MINUTE + 1000): Promise<void> => {
    await x.waited(ms);
    await until('it comes', () => isOut(firingId));
  };
  const state = (id: string): string => String(row(id)?.['state']);
  const a = new AlarmPhone(x.phone, now);
  const b = new HoldingDevice(second);
  const m = new HoldingDevice(mac);
  return { apple, register, x, app, a, b, m, now, row, alarm, cameTo, quietTo, view, lineOf, comes, state };
}

test('alarm.one_speaker: of two phones and a Mac one rings, and the others show it without a sound', async (t) => {
  const { x, a, b, m, alarm, cameTo, lineOf, comes, state } = await start(t);
  const { id, line } = await alarm('Catch the flight');
  assert.match(line, /The alarm is not yet on .+ Until then it comes as a usual reminder\./);
  const usual = await x.phone.change('POST', '/reminders', {
    bot: 'primary',
    text: 'Water the plants',
    at: '40m',
  });
  await b.reads();
  await m.reads();
  assert.deepEqual([b.notices.size, m.notices.size], [2, 2], 'the usual reminder stands everywhere');

  await a.wakes();
  assert.equal(state(id), 'set');
  assert.match(
    await lineOf(id),
    /^It is set as an alarm on “.+”\. It may also ring on “A Mac”, “A phone”\.$/,
  );
  await b.reads();
  await m.reads();
  assert.match(await lineOf(id), /^It is set as an alarm on “[^”]+”\.$/);
  assert.deepEqual([b.notices.has(id), m.notices.has(id), a.notices.has(id)], [false, false, false]);
  assert.deepEqual([a.notices.size, b.notices.size, m.notices.size], [1, 1, 1], 'the other one stays');
  assert.equal(typeof usual['slug'], 'string');

  await comes(id);
  await until(
    'the other phone hears of it',
    () =>
      x.rows(
        "SELECT 1 FROM pushes WHERE device_id = ? AND state = 'sent' AND notice_id = ?",
        b.it.id,
        noticeIdOf(id),
      ).length === 1,
  );
  assert.deepEqual(
    (await cameTo(b.it, id)).map((c) => c.level),
    ['passive'],
  );
  assert.deepEqual(a.sounds(id), ['alarm']);
  assert.deepEqual(await cameTo(a.it, id), [], 'its own phone waits, as the alarm rings');

  await x.waited(2 * MINUTE);
  await until(
    'it is made up for',
    () =>
      x.rows(
        "SELECT 1 FROM pushes WHERE device_id = ? AND state = 'sent' AND notice_id = ?",
        a.it.id,
        noticeIdOf(id),
      ).length === 1,
  );
  const late = (await cameTo(a.it, id))[0] ?? assert.fail('it did not come');
  assert.equal(late.body.alarm, a.record.get(id)?.command);
  assert.equal(a.isLoud(id, late.body, late.level), false);
});

test('alarm.named_only: off until the owner first asks, then for what they name and for the kinds they name', async (t) => {
  const { x, app, a, view, alarm, row } = await start(t);
  await app.remind({ text: 'Water the plants', at: '40m' });
  const flight = await app.remind({ text: 'Flight to Rome', at: '50m' });
  await a.wakes();
  assert.deepEqual(
    [(await view()).on, (await view()).alarms, a.system.size],
    [false, [], 0],
    'nothing is an alarm by itself',
  );
  const set = async (more: JsonObject): Promise<AlarmSettings> =>
    (await x.phone.change('POST', '/alarms', more)) as unknown as AlarmSettings;
  assert.deepEqual(await set({ kinds: ['flights'] }), { on: false, kinds: ['flights'] });
  await a.wakes();
  assert.equal(a.system.size, 0, 'a kind alone switches nothing on');

  const { id } = await alarm('Take the pills');
  assert.equal((await view()).on, true, 'the first order is the switch');
  await a.wakes();
  assert.equal(a.system.size, 2, 'the one that was named, and the one of the kind');
  const names = (await view()).alarms.map((v) => v.text);
  assert.deepEqual(names, ['Take the pills', 'Flight to Rome']);

  await app.reminder(flight.slug, { state: 'edit', alarm: false });
  await until('it is wanted no more', () => x.rows('SELECT 1 FROM alarms WHERE is_wanted = 0').length === 1);
  await a.wakes();
  assert.deepEqual([...a.system.keys()], [id], 'a no counts more than the kind');
  await set({ on: false });
  await a.wakes();
  assert.equal(a.system.size, 0, 'switched off, none stands');
  assert.equal(row(id)?.['is_wanted'], 0);
  assert.deepEqual([a.notices.size], [3], 'and the usual reminders are back');
});

test('alarm.said: “with a real alarm” is an order for one, and no part of the text', async (t) => {
  const { x, app, a, view } = await start(t);
  const thread = await x.thread();
  assert.equal(await x.ask(thread, 'Remind me in 40 minutes to call Ana, with a real alarm'), 'succeeded');
  assert.deepEqual(
    (await app.upcoming()).map((f) => f.text),
    ['Call Ana'],
  );
  await a.wakes();
  assert.equal(a.system.size, 1);
  assert.deepEqual(
    (await view()).alarms.map((v) => v.state),
    ['set'],
  );
  assert.equal(x.script.seen.length, 0, 'no model was asked');
});

test('alarm.confirmed: “set” is said only when the phone has said so of this very command', async (t) => {
  const { app, a, alarm, lineOf, state } = await start(t);
  const { slug, id } = await alarm('Catch the flight');
  assert.match(await lineOf(id), /^The alarm is not yet on/);
  await a.wakes('asked');
  assert.equal(state(id), 'asked');
  assert.match(await lineOf(id), /^The alarm is not yet on .+ usual reminder\.$/);
  await a.wakes();
  assert.match(await lineOf(id), /^It is set as an alarm on/);
  // Other words are another alarm.
  const { line } = await app.reminder(slug, { state: 'edit', text: 'Catch the train' });
  assert.match(line, /The alarm is not yet on/);
  await until('it is seen', () => state(id) === 'reserved');
  assert.match(await lineOf(id), /^The alarm is not yet on/);
  const old = a.record.get(id)?.command ?? 0;
  await a.wakes();
  assert.match(await lineOf(id), /^It is set as an alarm on/);
  assert.ok((a.record.get(id)?.command ?? 0) > old);
  assert.equal(a.system.size, 1);
});

test('alarm.refused: without the permission, or when the system says no, that is said and nobody gives up anything', async (t) => {
  const { x, a, b, m, alarm, lineOf, state } = await start(t);
  const told = (): string[] =>
    x
      .rows("SELECT body FROM cards WHERE json_extract(body, '$.code') = 'alarm_refused'")
      .map((c) => (JSON.parse(String(c['body'])) as { text: string }).text);
  const { id } = await alarm('Catch the flight');
  a.can = 'unasked';
  await a.tell();
  assert.equal(a.last?.asks, true, 'the app asks when the owner is there');
  assert.match(await lineOf(id), /open Xinu Bot there once and allow alarms/);
  a.can = 'denied';
  await a.wakes();
  await b.reads();
  await m.reads();
  assert.equal(state(id), 'refused');
  assert.match(await lineOf(id), /does not allow alarms for Xinu Bot, so it comes as a usual reminder/);
  assert.equal(told().length, 1);
  assert.match(told()[0] ?? '', /does not let Xinu Bot set alarms/);
  assert.deepEqual(
    [a, b, m].map((d) => d.notices.has(id)),
    [true, true, true],
  );
  await a.wakes();
  assert.equal(told().length, 1, 'it is said once');

  a.can = 'allowed';
  a.takes = 'limit';
  await a.wakes();
  assert.equal(state(id), 'refused');
  assert.match(await lineOf(id), /did not take the alarm, so it comes as a usual reminder/);
  assert.ok(a.notices.has(id), 'its own notice stands');
  a.takes = true;
  await x.waited(16 * MINUTE);
  await a.wakes();
  assert.equal(state(id), 'set');
});

/** From now on this reminder is of a talk that only this device sees. */
async function isPrivate(x: Awaited<ReturnType<typeof start>>['x'], slug: string, deviceId: string) {
  const own = await x.thread();
  x.store.tx((tx) => {
    tx.prepare('UPDATE threads SET private_to = ? WHERE id = ?').run([deviceId, own]);
    tx.prepare('UPDATE automations SET origin_thread = ? WHERE slug = ?').run([own, slug]);
  });
  return own;
}

test('alarm.private: that a phone refuses alarms is said in the private talk when only private ones are meant', async (t) => {
  const { x, a, alarm, state } = await start(t);
  await x.thread();
  const told = (): string[] =>
    x
      .rows("SELECT thread_id FROM cards WHERE json_extract(body, '$.code') = 'alarm_refused' ORDER BY id")
      .map((c) => String(c['thread_id']));
  const alone = await alarm('See the doctor');
  const own = await isPrivate(x, alone.slug, x.phone.id);
  a.can = 'denied';
  await a.wakes();
  assert.equal(state(alone.id), 'refused');
  assert.deepEqual(told(), [own], 'no other device hears that there is one');

  await alarm('Catch the flight');
  await a.wakes();
  assert.equal(told().length, 2, 'the first that all devices see is said to all of them');
  assert.notEqual(told()[1], own);
  await alarm('Take the pills');
  await a.wakes();
  assert.equal(told().length, 2);
});

test('alarm.private: one that is private to another device than the phone with the alarms is said to be a usual one', async (t) => {
  const { x, a, b, alarm, view } = await start(t);
  const { slug } = await alarm('See the doctor');
  await isPrivate(x, slug, b.it.id);
  await a.wakes();
  assert.equal(a.system.size, 0, 'the phone with the alarms does not see it');
  const { line } = await automationApp(b.it).reminder(slug, { state: 'edit', change: { shiftMinutes: 5 } });
  assert.doesNotMatch(line, /not yet/);
  assert.match(line, /this one is private to another device, so it comes as a usual reminder/);
  assert.deepEqual((await view(b.it)).alarms, []);
});

test('alarm.never_silent: killed after any step, something rings on that phone alone, and one alarm is set at the end', async (t) => {
  const { x, a, b, m, alarm, comes, state } = await start(t);
  for (const step of STEPS) {
    const { slug, id } = await alarm(`Killed when ${step}`);
    await a.reads();
    await b.reads();
    await m.reads();
    await a.wakes(step);
    await b.reads();
    await m.reads();
    assert.notDeepEqual(a.sounds(id), [], `${step}: the phone alone`);
    if (state(id) !== 'set')
      assert.deepEqual(
        [b.notices.has(id), m.notices.has(id)],
        [true, true],
        `${step}: nobody gave up theirs`,
      );
    // Another time, and killed in the middle again: the new one stands before the old one goes.
    const app = automationApp(x.phone);
    await app.reminder(slug, { state: 'edit', at: '50m' });
    const next = (await app.upcoming()).find((f) => f.slug === slug)?.firingId ?? assert.fail(step);
    await until('it is seen', () => x.rows('SELECT 1 FROM alarms WHERE firing_id = ?', next).length === 1);
    await a.wakes(step);
    // Killed before it had read the list, it still has what it had, and the push comes.
    if (step !== 'asked') assert.notDeepEqual(a.sounds(next), [], `${step}: the new time`);

    await a.wakes();
    assert.equal(state(next), 'set', step);
    assert.deepEqual([...a.system.keys()], [next], `${step}: one alarm, and the old one is gone`);
    await b.reads();
    await m.reads();
    await comes(next, 50 * MINUTE + 1000);
    assert.deepEqual(a.sounds(next), ['alarm'], step);
    a.stops(next);
    await a.tell();
    assert.equal(state(next), 'stopped');
  }
});

test('alarm.never_silent: the permission goes while the app is closed, and the usual notice of the phone rings', async (t) => {
  const { x, a, alarm, comes, cameTo, state } = await start(t);
  const { id } = await alarm('Catch the flight');
  await a.wakes();
  assert.deepEqual([state(id), a.sounds(id)], ['set', ['alarm']]);
  a.can = 'denied';
  a.canRead = false;
  await comes(id);
  assert.deepEqual(a.sounds(id), ['net'], 'a minute after the time');
  await x.waited(2 * MINUTE);
  await until(
    'it is made up for',
    () =>
      x.rows(
        "SELECT 1 FROM pushes WHERE device_id = ? AND state = 'sent' AND notice_id = ?",
        a.it.id,
        noticeIdOf(id),
      ).length === 1,
  );
  assert.equal((await cameTo(a.it, id)).length, 1);
});

test('alarm.command_number: the right number with other words or another time confirms nothing', async (t) => {
  const { a, alarm, row, state } = await start(t);
  const { id } = await alarm('Catch the flight');
  await a.wakes('asked');
  const { command, rev } = row(id) ?? assert.fail();
  const said = { firingId: id, command: Number(command), state: 'set' as const };
  await a.tell({ ...a.statement(), alarms: [{ ...said, rev: 'of-another' }] });
  assert.equal(state(id), 'asked');
  assert.ok(Number(row(id)?.['command']) > Number(command), 'and it is asked for again');
  await a.tell({
    ...a.statement(),
    alarms: [{ ...said, command: Number(row(id)?.['command']), rev: String(rev) }],
  });
  assert.equal(state(id), 'set');
});

test('alarm.cancelled: “will not come again” is said only where no phone may still ring', async (t) => {
  const { x, app, a } = await start(t);
  const thread = await x.thread();
  const last = (): string =>
    String(
      x.rows(
        "SELECT body ->> '$.text' AS text FROM cards WHERE kind = 'notice' ORDER BY id DESC LIMIT 1",
      )[0]?.['text'],
    );
  const reminded = async (): Promise<void> => {
    await x.ask(thread, 'Remind me in 40 minutes to call Ana, with a real alarm');
    await until('it is seen', () => x.rows('SELECT 1 FROM alarms WHERE is_wanted = 1').length === 1);
  };
  await reminded();
  await x.ask(thread, 'forget the Ana reminder');
  assert.equal(last(), '“Call Ana” is cancelled and will not come again.', 'no phone was told of it yet');

  await reminded();
  await a.wakes();
  assert.equal(a.system.size, 1);
  await x.ask(thread, 'forget the Ana reminder');
  assert.match(
    last(),
    /^“Call Ana” is cancelled\. Its alarm still has to go from “.+”: until that phone has answered, it may ring there\.$/,
  );
  await a.wakes();
  assert.equal(a.system.size, 0);
  assert.equal((await app.upcoming()).length, 0);
});

test('alarm.command_number: A, then B, then A again, and what belongs to the first A comes late and counts for nothing', async (t) => {
  const { x, app, a, b, alarm, row, state } = await start(t);
  const { slug, id } = await alarm('Catch the flight');
  await b.reads();
  await a.wakes();
  const first = { ...(a.record.get(id) ?? assert.fail()) };
  const confirmed = a.statement();
  await a.tell(confirmed);
  await b.list();
  const gone = { deviceId: b.it.id, seq: b.seq, held: [] };

  const change = async (text: string): Promise<void> => {
    const before = Number(row(id)?.['command']);
    await app.reminder(slug, { state: 'edit', text });
    await until('it is seen', () => Number(row(id)?.['command']) > before);
  };
  await change('Catch the train');
  await change('Catch the flight');
  assert.equal(row(id)?.['rev'], first.rev, 'the digest is the first one again');
  await b.reads();
  assert.ok(b.notices.has(id));

  const late = await a.tell({ ...confirmed, clientOpId: 'the-same-late' });
  assert.deepEqual([late.set, late.clear, late.stale], [[], [], [id]]);
  assert.equal(late.known, Number(row(id)?.['command']));
  assert.equal(state(id), 'reserved', 'the first A confirms nothing');
  assert.equal((await b.it.change('POST', '/reminders/held', gone))['stale'], true);
  assert.equal(
    x.rows('SELECT 1 FROM held_firings WHERE device_id = ? AND firing_id = ?', b.it.id, id).length,
    1,
    'its “notice gone” is not of this list',
  );
  // The phone still has the first one, and says so in a new statement.
  const now = await a.tell();
  assert.deepEqual(now.stale, [id]);
  assert.equal(state(id), 'asked', 'it is told to set the third');
  assert.ok((now.set[0]?.command ?? 0) > first.command);
  assert.equal(a.isNew(id, first.command), false, 'and an order from the first A does nothing there');
  await a.wakes();
  assert.equal(state(id), 'set');

  // This daemon came back from an older copy: its numbers are those of the first A.
  const known = a.known;
  x.store.tx((tx) => {
    tx.prepare("UPDATE alarms SET command = 1, sent = 1, state = 'asked'").run([]);
    tx.prepare("UPDATE meta SET value = '1' WHERE key = ?").run([`alarm_command:${a.it.id}`]);
    tx.prepare('DELETE FROM meta WHERE key = ?').run([`alarms_said:${a.it.id}`]);
  });
  const old = a.statement();
  const [only] = old.alarms;
  await a.tell({ ...old, alarms: [{ ...(only ?? assert.fail()), command: 1 }] });
  assert.equal(state(id), 'asked', 'the number of before the copy confirms nothing');
  assert.ok(Number(row(id)?.['command']) > known, 'it goes on above the highest that the phone knows');
  await a.wakes();
  assert.equal(state(id), 'set');
  assert.deepEqual([a.system.size, row(id)?.['command']], [1, a.record.get(id)?.command]);

  // The older copy has the very number under which the phone has another one: an order with it would be an old one there.
  const same = a.record.get(id) ?? assert.fail();
  same.rev = 'of-another';
  x.store.tx((tx) => tx.prepare("UPDATE alarms SET state = 'reserved', sent = 1").run([]));
  await a.wakes();
  assert.equal(state(id), 'set', 'it is set at once, under a number that is new to the phone');
  assert.ok(Number(row(id)?.['command']) > same.command);
  await app.reminder(slug, { state: 'remove' });
  await until('it is seen', () => row(id)?.['is_wanted'] === 0);
  x.store.tx((tx) =>
    tx.prepare('UPDATE alarms SET command = ?').run([a.record.get(id)?.command ?? assert.fail()]),
  );
  await a.wakes();
  assert.deepEqual([a.system.size, state(id)], [0, 'gone'], 'nothing rings for what was removed');
});

test('alarm.others_told_after: nobody gives up a notice before “set”, and one that is silent is named and holds up nothing', async (t) => {
  const { x, a, b, m, alarm, lineOf, quietTo, state } = await start(t);
  const { id } = await alarm('Catch the flight');
  await b.reads();
  await m.reads();
  const wrong = (): number =>
    x.rows('SELECT 1 FROM held_firings WHERE firing_id = ? AND outdated_since IS NOT NULL', id).length;
  await a.wakes('held');
  assert.deepEqual([state(id), wrong()], ['asked', 0], 'the alarm stands, and nobody else has heard of it');
  const before = quietTo(b.it);
  await a.wakes();
  assert.equal(state(id), 'set');
  await until('the other phone is told', () => wrong() === 1);
  await x.waited(1000);
  await x.waited(1000);
  await until('without a sound', () => quietTo(b.it) > before);
  assert.match(await lineOf(id), /It may also ring on “A Mac”, “A phone”\.$/);
  await m.reads();
  assert.match(await lineOf(id), /It may also ring on “A phone”\.$/);
  assert.equal(state(id), 'set', 'the silent one holds up nothing');
  // Its own phone reads it still, as the words on its screen follow what the owner lets that phone show.
  const reads = async (it: ScriptedDevice): Promise<boolean> =>
    (await automationApp(it).upcoming()).some((f) => f.firingId === id);
  assert.deepEqual([await reads(a.it), await reads(b.it), await reads(m.it)], [true, false, false]);

  // The alarm is lost there: on its word the others hold theirs again.
  a.system.clear();
  await a.tell();
  await m.reads();
  assert.ok(m.notices.has(id));
});

test('alarm.others_told_after: a device that read the list and never said what it holds is named, until it says so', async (t) => {
  const { x, app, a, b, m, alarm, lineOf, state } = await start(t);
  const { slug, id } = await alarm('Catch the flight');
  // It sets its notices, and then its link is gone before it can say so.
  await b.list();
  await m.reads();
  assert.ok(b.notices.has(id));
  await a.wakes();
  await m.reads();
  assert.equal(state(id), 'set');
  assert.match(await lineOf(id), /It may also ring on “A phone”\.$/);
  // It reads the newer list, in which this one is not, and is cut off again: what it set before may stand there still.
  await b.list();
  assert.match(await lineOf(id), /It may also ring on “A phone”\.$/);
  // Only a word that belongs to the newest list that it was given ends that.
  const seq = b.seq;
  await app.remind({ text: 'Water the plants', at: '50m' });
  await b.list();
  assert.ok(b.seq > seq);
  await b.it.change('POST', '/reminders/held', { deviceId: b.it.id, seq, held: [] });
  assert.match(await lineOf(id), /It may also ring on “A phone”\.$/);
  await b.says();
  assert.match(await lineOf(id), /^It is set as an alarm on “[^”]+”\.$/);

  // What is over is kept in mind no longer.
  await b.list();
  await app.reminder(slug, { state: 'remove' });
  await x.waited(51 * MINUTE);
  await b.list();
  const kept = x.rows('SELECT value FROM meta WHERE key = ?', `list_given:${b.it.id}`)[0]?.['value'];
  assert.deepEqual((JSON.parse(String(kept)) as { firings: unknown }).firings, {});
});

for (const how of ['done', 'snooze', 'remove'] as const)
  test(`alarm.stops_elsewhere: ${how} on another device while it sounds: the phone is woken, and its alarm stops`, async (t) => {
    const { x, a, b, alarm, comes, quietTo, state, row } = await start(t);
    const { slug, id } = await alarm('Catch the flight');
    await a.wakes();
    await comes(id);
    await x.waited(1000);
    assert.deepEqual([a.sounds(id), state(id)], [['alarm'], 'set'], 'nobody is near it');
    const before = quietTo(a.it);
    await a.tell();
    assert.deepEqual(a.last?.clear, [], 'nothing stops it by itself');

    await automationApp(b.it).reminder(slug, {
      ...{ state: how, firingId: id },
      ...(how === 'snooze' ? { until: '1h' } : {}),
    });
    await until('it is to go', () => row(id)?.['is_wanted'] === 0);
    await x.waited(1000);
    await until('the phone is woken', () => quietTo(a.it) > before);
    // The first push for it is lost, as Apple promises none.
    const first = quietTo(a.it);
    await x.waited(16 * MINUTE);
    await until('and again', () => quietTo(a.it) > first);
    await a.wakes();
    assert.deepEqual([a.system.has(id), a.net.has(id)], [false, false]);
    assert.equal(state(id), 'gone');
  });

test('alarm.stops_elsewhere: a card that only gave way to one that says it again stops nothing, and the answer to that does', async (t) => {
  // At noon, as nothing is said again in the quiet hours.
  const zone = Temporal.Now.timeZoneId();
  const { x, a, b, app, comes, state, row } = await start(t, {
    clockOff: nextLocal(Date.now(), zone, 12, 0) - Date.now(),
  });
  const { slug } = await app.remind({
    ...{ text: 'Take the pills', at: '40m', alarm: true },
    nag: { everyMinutes: 10, mostADay: 3 },
  });
  const id =
    (await app.upcoming()).find((f) => f.slug === slug && f.nags === undefined)?.firingId ?? assert.fail();
  await until('it is seen', () => row(id) !== undefined);
  await a.wakes();
  await comes(id);
  await x.waited(10 * MINUTE + 1000);
  const cards = (): string[] =>
    x.rows("SELECT state FROM cards WHERE kind = 'reminder' ORDER BY rowid").map((c) => String(c['state']));
  await until('it is said again', () => cards().length === 2);
  assert.deepEqual(cards(), ['superseded', 'open']);
  await a.tell();
  assert.deepEqual([a.last?.clear, state(id)], [[], 'set'], 'nobody has answered');
  await automationApp(b.it).reminder(slug, { state: 'done' });
  await until('it is to go', () => row(id)?.['is_wanted'] === 0);
  await a.wakes();
  assert.equal(a.system.has(id), false);
});

for (const how of ['list_readable', 'list_unreadable'] as const)
  test(`alarm.lost_answer: ${how}: killed after the system took it and before the phone said so`, async (t) => {
    const { x, a, b, alarm, comes, cameTo, lineOf, state } = await start(t);
    const { id } = await alarm('Catch the flight');
    a.canRead = how === 'list_readable';
    await a.wakes('set');
    await x.waited(2 * MINUTE);
    await x.phone.change('POST', '/reminders', { bot: 'primary', text: 'Something else', at: '3h' });
    await until('nobody knows', () => state(id) === 'unknown');
    assert.match(await lineOf(id), /^Whether the alarm is set on .+ is not known yet\. Until then/);
    await b.reads();
    assert.ok(b.notices.has(id), 'the others hold theirs');
    await comes(id);
    const sent = (): number =>
      x.rows(
        "SELECT 1 FROM pushes WHERE device_id = ? AND state = 'sent' AND notice_id = ?",
        a.it.id,
        noticeIdOf(id),
      ).length;
    await until('the push comes', () => sent() === 1);
    const [push] = await cameTo(a.it, id);
    const { body, level } = push ?? assert.fail();
    assert.notEqual(level, 'passive', 'nobody knows that it rang');
    assert.equal(a.isLoud(id, body, level), how === 'list_unreadable');
    assert.deepEqual([a.sets, state(id)], [1, 'unknown'], 'no second alarm is set');
    a.stops(id);
    await a.tell();
    assert.deepEqual([a.sets, state(id)], [1, 'stopped']);
  });

test('alarm.late_push: a push is silent only where an alarm as new as its own stands, has rung or was stopped', async (t) => {
  const { x, app, a, alarm, comes, cameTo } = await start(t);
  const { slug, id } = await alarm('Catch the flight');
  await a.wakes();
  await app.reminder(slug, { state: 'edit', text: 'Catch the train' });
  await until('it is seen', () => x.rows("SELECT 1 FROM alarms WHERE state = 'reserved'").length === 1);
  // The order goes out, and the app is killed before it carries it out: the old alarm stands there with the old words.
  await a.wakes('asked');
  await comes(id);
  const sent = (): number =>
    x.rows(
      "SELECT 1 FROM pushes WHERE device_id = ? AND state = 'sent' AND notice_id = ?",
      a.it.id,
      noticeIdOf(id),
    ).length;
  await until('the push comes', () => sent() === 1);
  const [push] = await cameTo(a.it, id);
  const body = push?.body ?? assert.fail();
  assert.equal(body.body, 'Catch the train');
  assert.ok((body.alarm ?? 0) > (a.record.get(id)?.command ?? 0));
  assert.equal(a.isLoud(id, body, 'active'), true, 'an older alarm keeps no newer reminder silent');
  const kept = a.record.get(id) ?? assert.fail();
  for (const state of ['set', 'rang', 'stopped'] as const) {
    Object.assign(kept, { command: body.alarm, state });
    assert.equal(a.isLoud(id, body, 'active'), false, state);
  }
  Object.assign(kept, { state: 'gone' });
  assert.equal(a.isLoud(id, body, 'active'), true, 'gone');
});

test('alarm.late_push: an alarm that rang for the old time keeps the reminder at its new time not silent', async (t) => {
  const { x, app, a, b, alarm, comes, cameTo, row, state } = await start(t);
  const { slug, id: first } = await alarm('Catch the flight', '20m');
  await comes(first, 20 * MINUTE + 1000);
  await app.reminder(slug, { state: 'snooze', until: '40m' });
  const id = (await app.upcoming()).find((f) => f.slug === slug)?.firingId ?? assert.fail();
  await until('it is seen', () => row(id) !== undefined);
  await a.wakes();
  assert.equal(state(id), 'set');
  const old = a.record.get(id)?.command;

  // Put off again on another device while the app of the phone is dead. The old alarm rings there at its old time.
  await automationApp(b.it).reminder(slug, { state: 'snooze', until: '130m' });
  await until('it is seen', () => state(id) === 'reserved');
  await x.waited(41 * MINUTE);
  assert.deepEqual(a.sounds(id), ['alarm']);
  a.stops(id);
  const sent = (): number =>
    x.rows(
      "SELECT 1 FROM pushes WHERE device_id = ? AND state = 'sent' AND notice_id = ?",
      ...[a.it.id, noticeIdOf(id)],
    ).length;
  await comes(id, 90 * MINUTE);
  await until('the push comes', () => sent() === 1);
  const { body, level } = (await cameTo(a.it, id))[0] ?? assert.fail();
  assert.equal(level === 'passive', false);
  assert.equal(body.alarm, undefined, `the phone knows only the command ${String(old)}, of another time`);
  assert.equal(a.isLoud(id, body, level), true);
});

test('alarm.others_told_after: an alarm with no notice behind it keeps nobody silent', async (t) => {
  const { x, a, b, m, alarm, lineOf, state, comes, cameTo } = await start(t);
  const { id } = await alarm('Catch the flight');
  a.hasNotices = false;
  await a.wakes();
  await b.reads();
  await m.reads();
  assert.equal(state(id), 'set');
  assert.match(
    await lineOf(id),
    /no usual notice could be set behind it there, so your other devices ring as well\.$/,
  );
  assert.deepEqual([b.notices.has(id), m.notices.has(id)], [true, true]);
  // The owner lets the notices come again: now the alarm has its net, and the others give up theirs.
  a.hasNotices = true;
  await a.wakes();
  await a.wakes();
  await b.reads();
  assert.deepEqual([state(id), b.notices.has(id)], ['set', false]);
  a.hasNotices = false;
  await a.wakes();
  await a.wakes();
  await comes(id);
  const sent = (): number =>
    x.rows("SELECT 1 FROM pushes WHERE state = 'sent' AND notice_id = ?", noticeIdOf(id)).length;
  await until('the pushes come', () => sent() >= 2);
  for (const it of [a.it, b.it]) assert.notEqual((await cameTo(it, id))[0]?.level, 'passive');
});

test('alarm.phone_offline: a phone without an address at Apple cannot be woken, and the line says what to do', async (t) => {
  const { a, alarm, lineOf } = await start(t, { hasPush: false });
  const { id } = await alarm('Catch the flight');
  await a.wakes();
  assert.match(
    await lineOf(id),
    /^It is set as an alarm on (“.+”)\. \1 takes no notices from here, so after a change open Xinu Bot there, or the alarm rings as it was set\.$/,
  );
});

test('alarm.nearest: of more than a phone takes, the nearest have a place, whichever was there first', async (t) => {
  const { x, app, a } = await start(t);
  const far: string[] = [];
  for (let i = 0; i < 24; i++) {
    const { slug } = await app.remind({ text: `Far off ${i}`, at: `${600 + i}m`, alarm: true });
    far.push(slug);
  }
  await until('they are seen', () => x.rows('SELECT 1 FROM alarms WHERE is_wanted = 1').length === 24);
  await a.wakes();
  assert.equal(a.system.size, 24);
  const { slug } = await app.remind({ text: 'Soon', at: '40m', alarm: true });
  const has = (s: string): boolean => [...a.system.keys()].some((id) => id.includes(`/${s}:`));
  await until('it is seen', () => x.rows('SELECT 1 FROM alarms').length === 25);
  await a.wakes();
  assert.deepEqual([a.system.size, has(slug), has(far.at(-1) ?? '')], [24, true, false]);
  assert.ok(
    [...a.notices.keys()].some((id) => id.includes(`/${far.at(-1)}:`)),
    'the farthest is a usual reminder again',
  );
});

test('alarm.never_silent: the permission goes and the app wakes right after the time: nothing counts as rung', async (t) => {
  const { x, a, alarm, comes, cameTo } = await start(t);
  const { id } = await alarm('Catch the flight');
  await a.wakes();
  await comes(id);
  a.can = 'denied';
  a.system.clear();
  await a.wakes();
  assert.equal(a.record.get(id)?.state, 'gone');
  assert.deepEqual(a.sounds(id), ['net'], 'it stays until it has sounded');
  await x.waited(2 * MINUTE);
  const sent = (): number =>
    x.rows(
      "SELECT 1 FROM pushes WHERE device_id = ? AND state = 'sent' AND notice_id = ?",
      ...[a.it.id, noticeIdOf(id)],
    ).length;
  await until('it is made up for', () => sent() === 1);
  const { body, level } = (await cameTo(a.it, id))[0] ?? assert.fail();
  assert.equal(a.isLoud(id, body, level), true);
});

test('alarm.phone_offline: before, during and after, the usual reminder stands, and the phone is woken until it has said', async (t) => {
  const { x, app, a, b, alarm, quietTo, state, row, comes, cameTo } = await start(t);
  const { slug, id } = await alarm('Catch the flight', '3h');
  await b.reads();
  await until('it is woken', () => quietTo(a.it) > 0);
  const first = quietTo(a.it);
  await x.waited(16 * MINUTE);
  await until('and again', () => quietTo(a.it) > first);
  assert.equal(state(id), 'reserved');
  assert.ok(b.notices.has(id));
  await a.wakes();
  assert.equal(state(id), 'set');
  const known = quietTo(a.it);
  await x.waited(31 * MINUTE);
  await x.waited(1000);
  await until(
    'it is over',
    () => x.rows("SELECT 1 FROM pushes WHERE subject = 'alarms' AND state = 'waiting'").length === 0,
  );
  assert.equal(quietTo(a.it), known, 'it is left in peace');

  // Removed elsewhere while it is away: the row stays until the phone knows, whatever the reminder does meanwhile.
  await app.reminder(slug, { state: 'remove' });
  await until('it is to go', () => row(id)?.['is_wanted'] === 0);
  assert.equal(state(id), 'set', 'nobody has said that it is gone');
  await until('it is woken for that', () => quietTo(a.it) > known);
  await a.wakes();
  assert.deepEqual([state(id), a.system.size], ['gone', 0]);

  // Away for good: it comes as it always did.
  const other = await alarm('Take the pills');
  await comes(other.id);
  const sent = (): number =>
    x.rows("SELECT 1 FROM pushes WHERE state = 'sent' AND notice_id = ?", noticeIdOf(other.id)).length;
  await until('both phones ring', () => sent() === 2);
  for (const it of [a.it, b.it])
    assert.deepEqual(
      (await cameTo(it, other.id)).map((c) => c.level === 'passive'),
      [false],
    );
});

test('alarm.phone_lost: a phone whose app is new, or that the owner has removed, speaks for nobody', async (t) => {
  const { a, b, alarm, state, row, register } = await start(t);
  const { id } = await alarm('Catch the flight');
  await a.wakes();
  await b.reads();
  assert.equal(b.notices.has(id), false);
  await register(a.it);
  assert.equal(state(id), 'unknown', 'what stood there may be gone with the old app');
  await b.reads();
  assert.ok(b.notices.has(id), 'the usual reminder is back');
  await a.wakes();
  assert.deepEqual([state(id), a.sets], ['set', 1]);

  await b.it.change('POST', `/devices/${a.it.id}/revoke`);
  await until('another one has it', () => row(id)?.['device_id'] === b.it.id);
  assert.equal(state(id), 'reserved');
  assert.match(
    String(((await b.it.call('GET', '/alarms')) as unknown as AlarmsAnswer).alarms[0]?.line),
    /not yet on/,
  );
});

test('alarm.restart: the daemon is killed after the order and before the word of the phone, and one alarm stands', async (t) => {
  // The real program would ask the real Apple.
  const { x, app, a, b } = await start(t, { hasPush: false });
  const { slug } = await app.remind({ text: 'Catch the flight', at: '40m', alarm: true });
  const id = (await app.upcoming()).find((f) => f.slug === slug)?.firingId ?? assert.fail();
  const killed = async (): Promise<void> => {
    const p = await x.asProcess();
    await a.wakes('held');
    p.child.kill('SIGKILL');
    await p.ended;
  };
  await killed();
  assert.deepEqual(
    x.rows('SELECT state, device_id FROM alarms').map((r) => [r['state'], r['device_id']]),
    [['asked', a.it.id]],
  );
  const p = await x.asProcess();
  const line = async (): Promise<string> =>
    ((await a.it.call('GET', '/alarms')) as unknown as AlarmsAnswer).alarms.find((v) => v.firingId === id)
      ?.line ?? '';
  // One question after the other: the program is killed soon, and none may be on its way then.
  for (const end = performance.now() + 15_000; !(await line()).includes('is not known yet');)
    assert.ok(performance.now() < end, 'it does not say that it does not know');
  await b.reads();
  assert.ok(b.notices.has(id), 'the usual reminder stands');
  await a.wakes();
  assert.match(await line(), /^It is set as an alarm on/);
  assert.deepEqual([a.sets, a.system.size], [1, 1], 'no second one was set');
  await b.reads();
  assert.equal(b.notices.has(id), false);
  p.child.kill('SIGKILL');
  await p.ended;
});
