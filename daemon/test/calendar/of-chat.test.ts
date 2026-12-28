import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { handleFrom } from '../../src/memory/people.ts';
import type { AtWork } from '../support/engine-start.ts';
import { type CalendarTest, calendarStart, eventsOf, factsOf, textOf } from '../support/calendar-start.ts';
import { sam } from '../support/fake-auth/profiles.ts';

// What a chat has put into the calendar itself is no news to it, so its answer is not private there and a permission covers
// the next one too. As soon as anybody else has a word in the event it is private, as all that is read (R-608, point 4).

const PROVIDERS = ['google', 'microsoft'] as const;
type Provider = (typeof PROVIDERS)[number];
const both = (name: string, fn: (x: CalendarTest, id: string, p: Provider) => Promise<void>): void => {
  for (const p of PROVIDERS)
    test(`${name}: ${p}`, async (t: TestContext) => {
      const x = await calendarStart(t);
      await fn(x, await x.link(p, sam), p);
    });
};
const DAY = '2027-01-19';
const [KIM, TOM] = ['kim@firm.example', 'tom@reed.example'];
type Said = Awaited<ReturnType<CalendarTest['tool']>>;
const asks = (c: Said): boolean => c.wait?.needs === 'approval';
const make = (x: CalendarTest, w: AtWork, title: string, more: JsonObject = {}): Promise<Said> =>
  x.tool(w, 'create', { title, start: { at: `${DAY}T18:00` }, ...more });
const eventIn = (c: Said): Record<string, string> => factsOf(c)['event'] as Record<string, string>;
const nameOf = (c: Said): JsonObject => {
  const { account = '', id = '', version = '' } = eventIn(c);
  return { account, eventId: id, version };
};
/** What a service adds to an event by itself, or lets somebody else add, before it answers. */
const ADDED: Readonly<Record<string, Record<Provider, (e: JsonObject) => JsonObject>>> = {
  'a place': {
    google: (e) => ({ ...e, location: 'Canary house' }),
    microsoft: (e) => ({ ...e, location: { displayName: 'Canary house' } }),
  },
  'a note': {
    google: (e) => ({ ...e, description: 'Canary words' }),
    microsoft: (e) => ({ ...e, body: { contentType: 'text', content: 'Canary words' } }),
  },
  'the answer of a guest': {
    google: (e) => ({ ...e, attendees: [{ email: TOM, responseStatus: 'declined' }] }),
    microsoft: (e) => ({
      ...e,
      attendees: [{ type: 'required', emailAddress: { address: TOM }, status: { response: 'declined' } }],
    }),
  },
  'one more guest': {
    google: (e) => ({
      ...e,
      attendees: [TOM, 'canary@else.example'].map((email) => ({ email, responseStatus: 'needsAction' })),
    }),
    microsoft: (e) => ({
      ...e,
      attendees: [TOM, 'canary@else.example'].map((address) => ({
        ...{ type: 'required', emailAddress: { address }, status: { response: 'none' } },
      })),
    }),
  },
};

both(
  'calendar.of_chat, an answer in which somebody else has a word is private, and one without is not',
  async (x, account, p) => {
    x.known(account, TOM);
    x.grant({
      ...{ tool: 'calendar', operation: 'create', covers: ['invitation'] },
      subject: { kind: 'recipients', account, handles: [TOM] },
    });
    for (const [what, add] of Object.entries(ADDED)) {
      const w = await x.atWork();
      const plain = await make(x, w, `Plain, ${what}`, { attendees: [TOM] });
      assert.deepEqual(
        [plain.labels?.private, plain.labels?.untrusted, plain.labels?.privateSources, plain.origin],
        [false, false, [account], 'agent'],
        textOf(plain),
      );
      x.calendars.spoils = (one, body) => (one.method === 'POST' && 'id' in body ? add[p](body) : body);
      const touched = await make(x, w, `Touched, ${what}`, { attendees: [TOM] });
      x.calendars.spoils = null;
      assert.equal(factsOf(touched)['done'], 'create', textOf(touched));
      assert.equal(touched.labels?.private, true, what);
      // From here on the permission for guests does not cover what the chat holds.
      const next = await make(x, w, `Next, ${what}`, { attendees: [TOM] });
      assert.ok(asks(next), what);
      assert.ok(
        x.actionOf(next).decision.rules.some((r) => r.ruleId === 'tight.disclosure'),
        what,
      );
      await x.answer(w, next, 'deny');
      await w.end();
    }
  },
);

both(
  'calendar.of_chat, a change of its own event tells the chat nothing new, until somebody else has changed it',
  async (x) => {
    const book = x.book(sam);
    const w = await x.atWork();
    const made = await make(x, w, 'Gym');
    const moved = await x.tool(w, 'update', { ...nameOf(made), changes: { location: 'Main street' } });
    assert.deepEqual([moved.labels?.private, moved.origin], [false, 'agent'], textOf(moved));
    assert.equal(eventIn(moved)['location'], 'Main street');

    // Somebody writes into it. The version of that is known to this chat, and its words are not its own.
    const [entry = assert.fail('there is no event')] = book.entries;
    const theirs = book.change(book.shown(entry), { notes: 'Canary words' });
    const other = await x.atWork();
    const [seen = {}] = eventsOf(factsOf(await x.tool(other, 'list', { from: DAY, to: DAY })));
    await other.end();
    assert.notEqual(seen['version'], nameOf(moved)['version'], String(theirs.version));
    const after = await x.tool(w, 'update', {
      ...{ ...nameOf(moved), version: seen['version'] as string },
      changes: { location: 'Side street' },
    });
    assert.equal(factsOf(after)['done'], 'update', textOf(after));
    assert.deepEqual(
      [after.labels?.private, after.labels?.untrusted, after.origin],
      [true, true, 'untrusted'],
    );
    await w.end();

    // What another chat has made is no word of this one.
    const first = await x.atWork();
    const swim = await make(x, first, 'Swim');
    await first.end();
    const second = await x.atWork();
    const changed = await x.tool(second, 'update', { ...nameOf(swim), changes: { title: 'Run' } });
    assert.equal(changed.labels?.private, true, textOf(changed));
    await second.end();
  },
);

both('calendar.of_chat, an update must also match the fields left alone', async (x, _, p) => {
  const w = await x.atWork();
  const made = await make(x, w, 'Gym', { notes: 'Bring a towel' });
  const move = (event: Said, location: string) =>
    x.tool(w, 'update', { ...nameOf(event), changes: { location } });
  const moved = await move(made, 'First street');
  assert.equal(moved.labels?.private, false, textOf(moved));
  x.calendars.spoils = (one, body) =>
    one.method === 'PATCH' && 'id' in body ? (ADDED['a note'] ?? assert.fail())[p](body) : body;
  const changed = await move(moved, 'Second street');
  x.calendars.spoils = null;
  assert.equal(factsOf(changed)['done'], 'update', textOf(changed));
  assert.equal(changed.labels?.private, true, 'the service supplied different notes');
  assert.equal(changed.origin, 'untrusted');
  await w.end();
});

both('calendar.of_chat, an address that was looked up for a name does not come into the chat', async (x) => {
  x.book(sam).calendar({ name: 'Team', seenBy: [{ address: KIM, role: 'reader' }] });
  x.tx((tx) => x.port('people').ensure(tx, { space: 'work' }, handleFrom(TOM), 'Tom Reed', 'owner'));
  const w = await x.atWork();
  const c = await x.answer(w, await make(x, w, 'Plan', { attendees: ['Tom Reed'], calendarId: 'Team' }));
  assert.equal(c.labels?.private, false, textOf(c));
  assert.doesNotMatch(textOf(c), /tom@reed|kim@firm|Team/);
  const { told, event } = factsOf(c) as { told: string[]; event: JsonObject };
  assert.deepEqual([told, event['people']], [['Tom Reed'], [{ who: 'Tom Reed', answer: 'none' }]]);
  assert.deepEqual(x.book(sam).mails, [{ to: TOM, about: 'Plan', what: 'invited' }]);
  await w.end();
});

for (const what of ['availability', 'online meeting'] as const)
  both(`calendar.of_chat, the service changed the ${what} on a direct edit`, async (x, _, p) => {
    const w = await x.atWork();
    const made = await make(x, w, 'Gym');
    const added =
      what === 'availability'
        ? { google: { transparency: 'transparent' }, microsoft: { showAs: 'free' } }
        : { google: { conferenceData: {} }, microsoft: { isOnlineMeeting: true } };
    x.calendars.spoils = (one, body) =>
      one.method === 'PATCH' && 'id' in body ? { ...body, ...added[p] } : body;
    const changed = await x.tool(w, 'update', { ...nameOf(made), changes: { location: 'Atrium' } });
    x.calendars.spoils = null;
    assert.equal(factsOf(changed)['done'], 'update', textOf(changed));
    assert.equal(eventIn(changed)[what === 'availability' ? 'shownAsFree' : 'online'], true);
    assert.deepEqual(
      [changed.labels?.private, changed.labels?.untrusted, changed.origin],
      [true, true, 'untrusted'],
    );
    assert.equal(x.actionOf(changed).receipt?.ref?.['ofChat'], undefined);
    await w.end();
  });

test('calendar.of_chat: the returned instant agrees with the requested minute', async (t) => {
  const x = await calendarStart(t);
  await x.link('google', sam);
  const w = await x.atWork();
  const made = await make(x, w, 'Gym');
  x.calendars.spoils = (one, body) =>
    one.method === 'PATCH' && 'id' in body
      ? { ...body, start: { dateTime: `${DAY}T17:00:35+01:00`, timeZone: 'Europe/Vienna' } }
      : body;
  const changed = await x.tool(w, 'update', {
    ...nameOf(made),
    changes: { start: { at: `${DAY}T17:00` }, end: { at: `${DAY}T18:00` } },
  });
  x.calendars.spoils = null;
  assert.equal(eventIn(changed)['startUtc'], `${DAY}T16:00:35.000Z`, textOf(changed));
  assert.equal(changed.labels?.private, true);
  await w.end();
});
