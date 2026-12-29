import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ownerRoot } from '../support/folders.ts';
import { onOneDisk, openFolder } from '../support/open-folder.ts';
import { test } from 'node:test';
import { automationsWhere } from '../../src/scheduler/rows.ts';
import { setNoticing } from '../../src/finders/noticing.ts';
import { Signals, sentLink } from '../../src/reminders/signals.ts';
import { calendarDaemon } from '../support/calendar-daemon.ts';
import { mailDaemon } from '../support/mail-daemon.ts';
import { until } from '../support/model-lab.ts';
import { wholeDaemon, type WholeDaemon } from '../support/whole-daemon.ts';
import type { NewReminder } from '../../src/scheduler/reminders.ts';

const MINUTE = 60_000;
const sam = { id: 'sam', email: 'sam@home.example' };
const at = (ms: number) => ({ moment: ms, at: new Date(ms).toISOString().slice(0, 16), zone: 'UTC' });
const ready = async (d: WholeDaemon) => {
  assert.equal(await d.host.need('finders'), 'ready');
  d.store.tx((t) => setNoticing(t, false, d.phone.id));
  const reminders = d.host.port('reminders');
  return {
    make: (m: Omit<NewReminder, 'space'>) =>
      d.store.tx((t) =>
        reminders.make(
          t,
          { ...m, space: 'personal' },
          {
            bot: 'primary',
            by: 'owner',
            given: [],
            deviceId: d.phone.id,
            labels: { private: false, untrusted: false, spaces: ['personal'], privateSources: [] },
          },
        ),
      ),
    watch: new Signals(d.host, reminders, d.root),
    open: () => d.store.readTx((r) => reminders.list(r, 'primary', ['personal'])),
    cards: () => d.rows("SELECT id FROM cards WHERE kind='reminder'").length,
  };
};
test('reminders.signals: where the phone cannot check a place, the owner gets the time and the reason', async (t) => {
  const d = await wholeDaemon(t, []);
  const x = await ready(d);
  const answer = x.make({ text: 'Pack', when: {}, wait: { place: 'home', on: 'leave' } });
  assert.match(answer.line, /cannot check.*leave home/);
  assert.ok(x.open()[0]?.nextAt);
  assert.equal(
    d.store.readTx((r) => sentLink(r, 'personal', 'Call Dana')),
    undefined,
  );
});
test('reminders.signals: only the exact sender releases the wait and only a later sent message ends the other reminder', async (t) => {
  const x = await mailDaemon(t, []);
  const { d } = x;
  const checks = await ready(d);
  const box = x.mails.box(sam);
  await x.connect('google', sam);
  const email = 'dana@firm.example';
  checks.make({ text: 'Read the plans', when: {}, wait: { message_from: email } });
  const contact = checks.make({
    text: 'Write to ' + email,
    when: { at: new Date(d.host.clock.now() + 60 * MINUTE).toISOString() },
  });
  assert.match(contact.line, /done by itself/);
  d.later(2 * MINUTE);
  box.put({
    from: 'Different <pat@firm.example>',
    subject: 'Plans',
    text: 'Hello there.',
    at: d.host.clock.now() - MINUTE,
  });
  await checks.watch.look();
  assert.equal(checks.open().length, 2);
  assert.equal(checks.cards(), 0);
  box.sent({ to: [email], subject: 'The plan', text: 'Here it is.', at: d.host.clock.now() - MINUTE });
  box.put({
    from: 'Dana <' + email + '>',
    subject: 'Plans',
    text: 'Hello there.',
    at: d.host.clock.now() - MINUTE,
    headers: [
      [
        'Authentication-Results',
        'mx.google.com; dkim=pass header.i=@firm.example; spf=pass; dmarc=pass header.from=firm.example',
      ],
    ],
  });
  await checks.watch.look();
  assert.equal(checks.open().length, 1);
  await d.waited(5000);
  await until('the address wrote', () => checks.cards() === 1);
  assert.equal(d.script.seen.length, 0);
});
test('reminders.signals: a move puts off a reminder tied to the live event', async (t) => {
  const x = await calendarDaemon(t, () => undefined, { zone: 'UTC' });
  const { d } = x;
  const checks = await ready(d);
  const book = x.calendars.book(sam);
  const start = d.host.clock.now() + 30 * MINUTE;
  const event = book.put({ title: 'Planning', start: at(start), end: at(start + 30 * MINUTE) });
  const account = await x.calendar('google', sam);
  const connector = d.host.port('calendar').connector;
  const a = connector.accounts('personal').find((a) => a.id === account) ?? assert.fail();
  const got = await connector.list(
    a,
    { start: start - 10 * MINUTE, end: start + 90 * MINUTE },
    { whose: 'mine' },
  );
  const id = got.events[0]?.id ?? assert.fail();
  checks.make({ text: 'Take the folder', when: {}, wait: { account, event: id, beforeMinutes: 15 } });
  event.start = at(start + 30 * MINUTE);
  event.end = at(start + 60 * MINUTE);
  event.version += 1;
  d.later(18 * MINUTE);
  await checks.watch.look();
  assert.equal(checks.open()[0]?.nextAt, null);
  d.later(30 * MINUTE);
  await checks.watch.look();
  assert.ok(checks.open()[0]?.nextAt);
  await d.waited(5000);
  await until('the reminder followed the event', () => checks.cards() === 1);
});

test('reminders.signals: only the named file inside the chosen folder closes a reminder', async (t) => {
  const d = await wholeDaemon(t, [], { swap: onOneDisk });
  const folder = ownerRoot(t);
  await openFolder(d, folder);
  const x = await ready(d);
  const folderId = String(d.rows("SELECT id FROM folders WHERE space='personal'")[0]?.['id']);
  const when = { at: new Date(d.host.clock.now() + 60 * MINUTE).toISOString() };
  const make = (name: string) =>
    x.make({ text: 'Find the receipt', when, doneWhen: { file: { folderId, name } } });
  assert.throws(() => make('../receipt.txt'));
  make('receipt.txt');
  writeFileSync(join(folder, 'another.txt'), 'hello');
  await x.watch.look();
  assert.equal(x.open().length, 1);
  writeFileSync(join(folder, 'receipt.txt'), 'paid');
  await x.watch.look();
  assert.equal(x.open().length, 0);
});
test('reminders.signals: the forecast is checked once per three hours until rain is expected', async (t) => {
  const d = await wholeDaemon(t, []);
  const x = await ready(d);
  const service = d.host.port('forecast');
  const where = { lat: 48.2, lon: 16.4, name: 'Vienna', within: 'Austria' };
  const from = d.host.clock.now() + 6 * 60 * MINUTE;
  const at = Temporal.Instant.fromEpochMilliseconds(from)
    .toZonedDateTimeISO('UTC')
    .toPlainDateTime()
    .toString();
  let calls = 0;
  t.mock.method(service, 'isOn', () => true);
  t.mock.method(service, 'towns', () => Promise.resolve([where]));
  t.mock.method(service, 'at', () =>
    Promise.resolve({ zone: 'UTC', readAt: d.host.clock.now(), hours: [{ at, rain: ++calls > 1 ? 1 : 0 }] }),
  );
  x.make({
    text: 'Take an umbrella',
    when: {},
    wait: { weather: { what: 'rain', place: 'Vienna', from, to: from + 60 * MINUTE } },
  });
  await x.watch.look();
  await x.watch.look();
  assert.equal(calls, 1);
  assert.equal(x.open()[0]?.nextAt, null);
  d.later(181 * MINUTE);
  await x.watch.look();
  assert.equal(calls, 2);
  assert.ok(x.open()[0]?.nextAt);
});

test('reminders.evidence: losing a calendar cannot silence a timed reminder on stale evidence', async (t) => {
  const x = await calendarDaemon(t, () => undefined, { zone: 'UTC' });
  const { d } = x;
  const checks = await ready(d);
  const start = d.host.clock.now() + 30 * MINUTE;
  x.calendars.book(sam).put({ title: 'Plans', start: at(start), end: at(start + 30 * MINUTE) });
  const account = await x.calendar('google', sam);
  const cal = d.host.port('calendar').connector;
  const a = cal.accounts('personal').find((row) => row.id === account) ?? assert.fail();
  const id =
    (await cal.list(a, { start: start - 5 * MINUTE, end: start + 90 * MINUTE }, { whose: 'mine' })).events[0]
      ?.id ?? assert.fail();
  const c = { account, event: id, state: 'exists' as const };
  checks.make({ text: 'Check booking', when: { at: new Date(start).toISOString() }, unless: c });
  await checks.watch.look();
  const held = async () =>
    JSON.stringify(await d.phone.call('GET', '/reminders/upcoming')).includes('Check booking');
  assert.equal(await held(), false);
  d.later(3 * MINUTE);
  assert.equal(await held(), true, 'no fresh reading');
  await checks.watch.look();
  assert.equal(await held(), false);
  const offline = t.mock.method(cal, 'get', async () => {
    throw new Error('no connection');
  });
  await checks.watch.look();
  assert.equal(await held(), true, 'the last reading failed');
  offline.mock.restore();
  await checks.watch.look();
  assert.equal(await held(), false);
  await d.stop();
  const next = await wholeDaemon(t, [], {
    again: { root: d.root, secrets: Object.fromEntries(d.mac.secrets), mac: d.mac },
  });
  assert.equal(await next.host.need('scheduler'), 'ready');
  const after = next.store.readTx((r) =>
    next.host
      .port('reminders')
      .isTrue(r, automationsWhere(r, "enabled=1 AND slug LIKE 'r-%'", [])[0] ?? assert.fail(), c),
  );
  assert.equal(after, null, 'restart has no fresh proof');
});

test('reminders.evidence: incoming IMAP needs a time and a failed mailbox does not hide the next', async (t) => {
  const x = await mailDaemon(t, []);
  const { d } = x;
  const checks = await ready(d);
  await x.connect('google', sam);
  const mail = d.host.port('mail').connector;
  const a = mail.accounts('personal')[0] ?? assert.fail();
  const imap: typeof a = { ...a, config: { ...a.config, backend: 'imap' } };
  let accounts = [imap];
  t.mock.method(mail, 'accounts', () => accounts);
  const wait = { message_from: 'dana@firm.example' };
  assert.match(checks.make({ text: 'Check later', when: {}, wait }).line, /cannot check/);
  accounts = [{ ...a, id: 'first' }, a];
  const read = mail.at.bind(mail);
  t.mock.method(mail, 'at', ((...args: Parameters<typeof mail.at>) =>
    args[0].id === 'first' ? Promise.reject(new Error('offline')) : read(...args)) as typeof mail.at);
  checks.make({ text: 'Read answer', when: {}, wait });
  d.later(2 * MINUTE);
  x.mails.box(sam).put({
    from: 'Dana <dana@firm.example>',
    subject: 'Answer',
    text: 'Yes, I can join.',
    at: d.host.clock.now() - MINUTE,
    headers: [
      [
        'Authentication-Results',
        'mx.google.com; dkim=pass header.i=@firm.example; spf=pass; dmarc=pass header.from=firm.example',
      ],
    ],
  });
  await checks.watch.look();
  assert.ok(checks.open().find((row) => row.text === 'Read answer')?.nextAt);
});
