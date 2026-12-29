import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Today, WikiAnswer, WikiSourceView } from '@xinu/proto';
import { systemClock } from '../../src/clock.ts';
import { PROFILES, sam, startAuth } from '../support/fake-auth/profiles.ts';
import { FakeCalendars } from '../support/fake-calendar/index.ts';
import { DANA, FakeSlack, KIM, OWNER, acorn } from '../support/fake-slack/index.ts';
import { SLACK_CLIENT } from '../support/connections-start.ts';
import { connectSlack } from '../support/slack-daemon.ts';
import { type WikiLab, signWiki, wikiDesk, wikiLab } from '../support/wiki-desk.ts';

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
const FIRST = ['mail', 'added', 'said', 'found'] as const;

/** Noon of a day so many before now, on the clock of the daemon. */
const noon = (x: WikiLab, days: number): number =>
  Math.floor((x.d.host.clock.now() - days * DAY) / DAY) * DAY + 12 * HOUR;
/** The owner has said that this address is one of this person too. */
function isAlso(
  x: WikiLab,
  name: string,
  value: string,
  kind: 'slack_user' | 'text_chat',
  account: string,
): void {
  const people = x.d.host.port('people');
  x.d.store.tx((t) => {
    const person = people.find(t, { space: 'personal' }, name)[0] ?? assert.fail(`nobody is ${name}`);
    people.give(t, person.entityId, { kind, value, accountId: account });
  });
}
const sourcesOf = (x: WikiLab, kind: string) =>
  x.d.rows('SELECT id, by_owner, ref FROM wiki_sources WHERE kind = ? ORDER BY at, id', kind);

test('feeds.slack: only what was signed for is read, a day of one writer is one source, and of others only who has a page', async (t) => {
  const x = await wikiLab(t);
  const { d, web } = x;
  await wikiDesk(x);
  const auth = startAuth(web, systemClock, PROFILES.slack);
  auth.clients.set(SLACK_CLIENT, null);
  const slack = new FakeSlack(web, auth, () => d.host.clock.now());
  acorn(slack, sam);
  const account = await connectSlack(d, auth, 'personal');
  await signWiki(d, [...FIRST]);
  await x.night();
  assert.ok(await x.page('Dana Reed'));
  isAlso(x, 'Dana Reed', DANA, 'slack_user', account);

  const day = noon(x, 1);
  slack.say('D0DANA', OWNER, 'Is the keel ready?', { at: day });
  slack.say('D0DANA', DANA, 'The keel is ready.', { at: day + 60_000 });
  slack.say('D0DANA', DANA, 'It weighs two tons.', { at: day + 120_000 });
  // A channel in which the owner has written: Dana has a page, and Kim has none.
  slack.say('C0TEAM', OWNER, 'Good morning all.', { at: day });
  slack.say('C0TEAM', DANA, 'The paint comes on Friday.', { at: day + 1000 });
  slack.say('C0TEAM', KIM, 'Kim says nothing of note.', { at: day + 2000 });
  // One in which they have not.
  slack.say('C0PLAN', DANA, 'This is nobody else to read.', { at: day });

  await x.night();
  assert.equal(sourcesOf(x, 'slack').length, 0, 'Slack is read without a signature');
  const { offer } = await x.get<WikiAnswer>('/wiki/personal');
  assert.deepEqual(offer?.adds, ['slack']);
  await signWiki(d, [...FIRST, 'slack']);
  await x.night();
  const page = await x.page('Dana Reed');
  const texts = page.lines.map((l) => l.text);
  assert.ok(texts.includes('It weighs two tons.'), texts.join('\n'));
  assert.ok(texts.includes('The paint comes on Friday.'), texts.join('\n'));
  assert.ok(!JSON.stringify(x.asks).includes('Kim says') && !JSON.stringify(x.asks).includes('nobody else'));
  const dm = page.lines.find((l) => l.text === 'It weighs two tons.');
  assert.match(dm?.said ?? '', /^according to Dana Reed/);
  const source = await x.get<WikiSourceView>(`/wiki/personal/sources/${dm?.sources[0] ?? ''}`);
  assert.equal(source.text, 'The keel is ready.\nIt weighs two tons.');

  // The same days once more add nothing, and what Slack has no longer is gone.
  const before = sourcesOf(x, 'slack').length;
  await x.night();
  assert.equal(sourcesOf(x, 'slack').length, before);
  const room = slack.rooms.get('D0DANA') ?? assert.fail('no room');
  room.posts.splice(0);
  const gone = await x.get<WikiSourceView>(`/wiki/personal/sources/${dm?.sources[0] ?? ''}`);
  assert.equal(gone.state, 'gone');
});

test('feeds.event: an event that has ended is a source of whoever was on it, and the next one stands on the page', async (t) => {
  const x = await wikiLab(t);
  const { d, web, auth } = x;
  const calendars = new FakeCalendars(web, systemClock, auth);
  await wikiDesk(x, 'personal', ['google_calendar']);
  await signWiki(d, [...FIRST]);
  await x.night();
  const people = d.host.port('people');
  const [dana] = d.store.readTx((r) => people.find(r, { space: 'personal' }, 'Dana Reed'));
  const address = dana?.handles[0]?.value ?? assert.fail('nobody is Dana Reed');
  const book = calendars.book(sam);
  const guests = [{ address, name: 'Dana Reed', answer: 'accepted' as const }];
  const local = (ms: number) => ({ at: new Date(ms).toISOString().slice(0, 16), zone: 'UTC' });
  const at = (days: number) => ({ start: local(noon(x, days)), end: local(noon(x, days) + HOUR) });
  book.put({ ...at(1), title: 'Sea trial', place: 'Pier 4', notes: 'Bring the red folder.', guests });
  book.put({ ...at(1), title: 'Dentist' });
  book.put({ ...at(-4), title: 'Handover', guests });

  await signWiki(d, [...FIRST, 'event']);
  await x.night();
  assert.equal(sourcesOf(x, 'event').length, 1);
  const page = await x.page('Dana Reed');
  const line =
    page.lines.find((l) => l.text === 'Bring the red folder.') ?? assert.fail(JSON.stringify(page));
  assert.match(line.said ?? '', /^according to the calendar/);
  assert.match(page.next ?? '', /: Handover$/);
  const source = await x.get<WikiSourceView>(`/wiki/personal/sources/${line.sources[0] ?? ''}`);
  assert.match(source.text ?? '', /^"Sea trial", .*, with Dana Reed, at Pier 4\./);
  // Nothing of the offer stands on Today once it is signed for.
  assert.ok(!JSON.stringify(await x.get<Today>('/today')).includes('wiki_offer'));
});
