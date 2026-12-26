import assert from 'node:assert/strict';
import { test } from 'node:test';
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

test('daemon.dav: a calendar at Apple and one at Google say together when there is time, and Dana has a number', async (t) => {
  const next: Turn[] = [];
  const x = await calendarDaemon(t, () => next.shift(), { zone: ZONE });
  const { d } = x;
  const dav = new FakeDav(x.web);
  Object.assign(dav, { user: ADDRESS, password: PASSWORD, addresses: [ADDRESS] });
  const plain = DAY.replaceAll('-', '');
  dav.put(dav.calendar('Home', { sharedWith: [] }), 'a.ics', [
    ...[`DTSTART;TZID=${ZONE}:${plain}T100000`, 'DURATION:PT1H', 'SUMMARY:Dentist'],
  ]);
  dav.card(dav.book(), 'dana.vcf', 'FN:Dana Reed', 'TEL;type=CELL:+12125550101');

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
