import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { AccountsAnswer, JsonObject, SignInAnswer } from '@xinu/proto';
import { calendarDaemon } from '../support/calendar-daemon.ts';
import { ADDRESS, PASSWORD } from '../support/dav-start.ts';
import { sam } from '../support/fake-auth/profiles.ts';
import { FakeDav } from '../support/fake-dav.ts';
import { textOf } from '../support/loop-lab.ts';
import type { Turn } from '../support/scripted-provider/script.ts';

const ZONE = 'Europe/Vienna';
/** Tomorrow on the clock of the owner. */
const DAY = Temporal.Now.zonedDateTimeISO(ZONE).toPlainDate().add({ days: 1 }).toString();
const use = (name: string, operation: string, args: JsonObject): Turn => ({
  events: [
    { tool_call: { name: 'tool_call', args: { op: 'call', name, operation, args } } },
    { stop: 'tool_calls' },
  ],
});
const says = (text: string): Turn => ({ events: [{ text }, { stop: 'end' }] });

async function started(t: TestContext, turn: () => Turn | undefined) {
  const x = await calendarDaemon(t, turn, { zone: ZONE });
  const { d } = x;
  const dav = new FakeDav(x.web);
  Object.assign(dav, { user: ADDRESS, password: PASSWORD, addresses: [ADDRESS] });
  const connect = async (service: string): Promise<void> => {
    const made = await d.phone.change('POST', '/accounts', { service, space: 'personal' });
    const id = (made as unknown as AccountsAnswer).accounts[0]?.id ?? assert.fail('nothing was made');
    for (const [entry, value] of [
      ['address', ADDRESS],
      ['password', PASSWORD],
    ] as const)
      await d.phone.change('POST', `/secrets/connector.${id}`, { entry, value });
    const said = await d.phone.change('POST', `/accounts/${id}/reauth`, { mode: 'check' });
    assert.equal((said as unknown as SignInAnswer).status, 'connected', JSON.stringify(said));
  };
  return { x, d, dav, connect };
}

test('daemon.dav: a calendar at Apple and one at Google say together when there is time, and Dana has a number', async (t) => {
  const next: Turn[] = [];
  const { x, d, dav, connect } = await started(t, () => next.shift());
  const plain = DAY.replaceAll('-', '');
  dav.put(dav.calendar('Home', { sharedWith: [] }), 'a.ics', [
    ...[`DTSTART;TZID=${ZONE}:${plain}T100000`, 'DURATION:PT1H', 'SUMMARY:Dentist'],
  ]);
  dav.card(dav.book(), 'dana.vcf', 'FN:Dana Reed', 'TEL;type=CELL:+12125550101');

  await connect('dav');
  await connect('dav_contacts');
  await x.calendar('google', sam);
  x.calendars.book(sam).put({
    ...{ title: 'Plans', start: { at: `${DAY}T12:00`, zone: ZONE }, end: { at: `${DAY}T13:00`, zone: ZONE } },
  });

  next.push(
    use('calendar', 'free_busy', { from: `${DAY}T09:00`, to: `${DAY}T14:00` }),
    says('Not at ten: you are free from eleven to twelve.'),
  );
  assert.equal(
    await d.ask(await d.thread(), 'Am I free tomorrow at ten?'),
    'succeeded',
    d.lines.slice(-8).join(''),
  );
  const heard = textOf(d.script.seen.at(-1));
  for (const free of ['09:00–10:00', '11:00–12:00', '13:00–14:00']) assert.ok(heard.includes(free), free);

  next.push(use('contacts', 'search', { query: 'dana' }), says('Her number is there.'));
  assert.equal(await d.ask(await d.thread(), 'What is the number of Dana?'), 'succeeded');
  assert.match(textOf(d.script.seen.at(-1)), /\+12125550101/);
  assert.deepEqual(dav.writes(), []);
  assert.ok(!d.lines.join('').includes(PASSWORD), 'the password is in the log');
  assert.ok(!JSON.stringify(d.script.seen).includes(PASSWORD), 'the password is in a prompt');
});

async function deletePractice(t: TestContext, reply: 'queued' | 'direct' | 'interrupted') {
  const next: (() => Turn)[] = [];
  const { d, dav, connect } = await started(t, () => next.shift()?.());
  const home = dav.calendar('Home', { sharedWith: [] });
  const start = `TZID=${ZONE}:${DAY.replaceAll('-', '')}T100000`;
  const practice = [`DTSTART;${start}`, 'DURATION:PT1H', 'SUMMARY:Choir'];
  const series = [...practice, 'RRULE:FREQ=DAILY;COUNT=5'];
  dav.put(home, 'choir.ics', series);
  await connect('dav');
  dav.before = () => {
    if (dav.asked.at(-2)?.method === 'PUT') d.later(31_000);
    return Promise.resolve();
  };
  if (reply === 'queued')
    dav.refuse('PUT', { status: 202, headers: { etag: `"v${home.version}"` }, body: '' });
  else {
    dav.losesNext = reply === 'interrupted';
    dav.after = (one) => {
      if (one.method === 'PUT')
        dav.put(home, 'choir.ics', series, [...practice, `RECURRENCE-ID;${start}`, 'STATUS:CANCELLED']);
      return Promise.resolve();
    };
  }
  next.push(
    () => use('calendar', 'list', { from: DAY, to: DAY }),
    () => {
      const line = textOf(d.script.seen.at(-1))
        .split('\n')
        .find((l) => l.includes('\\"events\\"'));
      const { content } = JSON.parse(line ?? '') as { content: string };
      const { events } = JSON.parse(content.slice(0, content.lastIndexOf('}') + 1)) as {
        events: JsonObject[];
      };
      const { account = '', id = '', version = '' } = events[0] ?? assert.fail('no choir');
      return use('calendar', 'delete', { account, eventId: id, version, scope: 'this' });
    },
    () => says('I cannot confirm the deletion.'),
  );
  const run = await d.ask(await d.thread(), 'Take out just the next choir practice.');
  const end = run === 'needs_owner' ? await d.settled(await d.approve(), 'needs_owner') : run;
  return { d, home, dav, end };
}

for (const reply of ['direct', 'interrupted'] as const)
  test(`daemon.calendar_proof: a cancelled CalDAV occurrence settles deletion after a ${reply} reply`, async (t) => {
    const { d, dav, end } = await deletePractice(t, reply);
    assert.equal(end, 'succeeded', textOf(d.script.seen.at(-1)));
    assert.equal(d.rows('SELECT state FROM actions')[0]?.['state'], 'confirmed');
    assert.equal(dav.writes().length, 1);
    assert.equal(d.rows("SELECT id FROM cards WHERE body ->> 'code' = 'calendar_changed'").length, 0);
  });

test('daemon.calendar_proof: an accepted CalDAV exception with the old mark stays open', async (t) => {
  const { d, home, dav, end } = await deletePractice(t, 'queued');
  assert.equal(end, 'outcome_unknown', textOf(d.script.seen.at(-1)));
  const [row] = d.rows('SELECT id, state FROM actions');
  assert.equal(row?.['state'], 'unconfirmed');
  assert.equal(d.rows("SELECT id FROM cards WHERE body ->> 'code' = 'calendar_changed'").length, 0);
  const [put] = dav.writes();
  assert.equal(put?.method, 'PUT');
  dav.keep(home, 'choir.ics', put.body);
  assert.equal((await d.host.port('effects').reconcile(String(row?.['id']))).state, 'confirmed');
  assert.equal(dav.writes().length, 1);
});
