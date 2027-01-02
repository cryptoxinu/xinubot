import assert from 'node:assert/strict';
import { test } from 'node:test';
import { calendarStart } from '../support/calendar-start.ts';
import { sam } from '../support/fake-auth/profiles.ts';

test('calendar.delegated: managing a colleague’s primary calendar still requires approval', async (t) => {
  const x = await calendarStart(t);
  const account = await x.link('google', sam);
  const id = 'kim@firm.example';
  const book = x.book(sam);
  book.calendar({ id, name: 'Kim', role: 'owner', owner: id, seenBy: [{ address: id, role: 'owner' }] });
  const w = await x.atWork();
  const result = await x.tool(w, 'create', {
    account,
    calendarId: id,
    title: 'Planning',
    start: { at: '2027-01-19T09:00' },
  });
  assert.equal(result.wait?.needs, 'approval');
  await w.end();
});
