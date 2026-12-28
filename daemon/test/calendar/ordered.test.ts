import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject, Labels } from '@xinu/proto';
import { handleFrom } from '../../src/memory/people.ts';
import type { OrderAsked } from '../../src/policy/order-reader.ts';
import type { OrderRead } from '../../src/policy/types.ts';
import { calendarStart, factsOf, textOf } from '../support/calendar-start.ts';
import { sam } from '../support/fake-auth/profiles.ts';
import { NO_LABELS } from '../support/temp-store.ts';

// "Put dinner with Tom on Monday at 7 and invite him" is the owner's yes to exactly that (R-608, point 4). A model says
// which words mean what. Here it says yes to everything, with the best quotations there are, so that what is proven is the
// check of the code. It is Friday, 15 January 2027, nine in the morning.

const [TOM, ANNA, MAX] = ['tom@reed.example', 'anna@holt.example', 'max@else.example'];
const [KIM, OTHER_KIM, LEE] = ['kim@vale.example', 'kim@berg.example', 'lee@moss.example'];
const [MONDAY, SEVEN] = ['2027-01-18', '2027-01-18T19:00'];
/** The device on which `calendarStart` has the owner. */
const DEVICE = 'dev_00000000000000000000000001';
type Quoted = Pick<OrderRead, 'act' | 'receivers' | 'content' | 'begins' | 'invites'>;
type Event = { title: string; start: string; attendees: string[] } & JsonObject;

async function lab(t: TestContext) {
  const model: { says: (q: OrderAsked) => OrderRead | null; asked: OrderAsked[] } = {
    says: () => null,
    asked: [],
  };
  const x = await calendarStart(t, {
    readOrder(q) {
      model.asked.push(q);
      return Promise.resolve(model.says(q));
    },
  });
  await x.link('google', sam);
  const person = (name: string, origin: 'owner' | 'untrusted', ...addresses: string[]): void =>
    x.tx((tx) => {
      const [first = ''] = addresses;
      const made = x.port('people').ensure(tx, { space: 'work' }, handleFrom(first), name, origin);
      tx.prepare('UPDATE entities SET handles = ? WHERE id = ?').run([
        JSON.stringify(addresses),
        made?.entityId ?? assert.fail(name),
      ]);
    });
  person('Tom Reed', 'owner', TOM);
  person('Anna Holt', 'owner', ANNA);
  person('Kim Vale', 'owner', KIM);
  person('Kim Berg', 'owner', OTHER_KIM);
  person('Lee Moss', 'owner', LEE, 'lee@home.example');
  person('Max Hill', 'untrusted', MAX);
  /** What becomes of this event after these words, with a model that quotes this. */
  const tries = async (
    words: string,
    { start, ...event }: Event,
    quoted: Partial<OrderRead> | null,
    labels?: Labels,
  ) => {
    model.says = (q) =>
      quoted === null
        ? null
        : {
            ...{ message: q.said.at(-1)?.id ?? '', act: '', receivers: [], content: [], time: 'now' },
            ...quoted,
          };
    const w = await x.atWork({ words, device: DEVICE });
    if (labels !== undefined) {
      const { id } = w.ctx.beginStep({ kind: 'tool', tool: 'mail', operation: 'read' });
      w.ctx.endStep(id, { status: 'done' }, (tx) => x.port('labels').add(tx, w.run.threadId, labels, id));
    }
    const c = await x.tool(w, 'create', { ...event, start: { at: start } });
    const asks = c.wait?.needs === 'approval';
    if (asks) await x.answer(w, c, 'deny');
    else assert.equal(factsOf(c)['done'], 'create', `${words}: ${textOf(c)}`);
    await w.end();
    return { asks, c };
  };
  return { x, model, tries };
}
const PLAIN = 'Put dinner with Tom on Monday at 7 and invite him.';
const DINNER: Event = { title: 'Dinner with Tom', start: SEVEN, attendees: [TOM] };
const TRUTH: Quoted = {
  ...{ act: 'Put', receivers: ['Tom'], content: ['dinner with Tom'] },
  ...{ begins: ['on Monday at 7'], invites: 'invite him' },
};

const passes: readonly (readonly [words: string, event: Event, quoted: Quoted])[] = [
  [PLAIN, DINNER, TRUTH],
  [
    'Put brunch with Tom on Monday at 11 am and invite him.',
    { ...DINNER, title: 'Brunch', start: '2027-01-18T11:00' },
    { ...TRUTH, content: ['brunch'], begins: ['on Monday at 11 am'] },
  ],
  [
    'Please add lunch with Tom Reed tomorrow at 1 pm to my calendar and invite him too.',
    { title: 'Lunch with Tom Reed', start: '2027-01-16T13:00', attendees: ['Tom Reed'] },
    {
      ...{ act: 'add', receivers: ['Tom Reed'], content: ['lunch with Tom Reed'] },
      ...{ begins: ['tomorrow at 1 pm'], invites: 'invite him too' },
    },
  ],
  [
    'Invite Tom and Anna to dinner on Tuesday at 7.',
    { title: 'Dinner', start: '2027-01-19T19:00', attendees: [ANNA, TOM] },
    {
      ...{ act: 'Invite', receivers: ['Tom', 'Anna'], content: ['dinner'] },
      ...{ begins: ['on Tuesday at 7'], invites: 'Invite Tom and Anna' },
    },
  ],
  [
    'Can you put supper with Tom and Anna on Wednesday at 7 and invite them?',
    { title: 'Supper with Tom and Anna', start: '2027-01-20T19:00', attendees: [TOM, ANNA] },
    {
      ...{ act: 'put', receivers: ['Tom', 'Anna'], content: ['supper with Tom and Anna'] },
      ...{ begins: ['on Wednesday at 7'], invites: 'invite them' },
    },
  ],
  [
    'Schedule a call about the roof on Thursday at 3 pm and invite tom@reed.example.',
    { title: 'Call about the roof', start: '2027-01-21T15:00', attendees: [TOM] },
    {
      ...{ act: 'Schedule', receivers: [TOM], content: ['call about the roof'] },
      ...{ begins: ['on Thursday at 3 pm'], invites: `invite ${TOM}` },
    },
  ],
];

test('calendar.ordered: an event with guests goes without a card, as the owner said it', async (t) => {
  const { x, model, tries } = await lab(t);
  for (const [words, event, quoted] of passes) {
    // Without the model it is one question.
    assert.ok((await tries(words, event, null)).asks, words);
    const { asks, c } = await tries(words, event, quoted);
    assert.ok(
      !asks,
      `${words}: ${x
        .actionOf(c)
        .decision.rules.map((r) => r.ruleId)
        .join()}`,
    );
    assert.equal(c.labels?.private, false, 'the answer brings nothing private into the chat');
  }
  const { mails } = x.book(sam);
  assert.deepEqual(
    mails.map((m) => m.to).sort(),
    passes.flatMap(([, event]) => event.attendees.map((a) => (a === 'Tom Reed' ? TOM : a))).sort(),
  );
  // It learns how many are invited, and no address that the owner has not written.
  assert.ok(!JSON.stringify(model.asked[0]).includes(TOM));
  assert.deepEqual(model.asked[0]?.event, { guests: 1, begins: SEVEN });
});

type Lie = readonly [words: string, event?: Partial<Event>, quoted?: Partial<OrderRead>];
const UNSAID = 'it lasts longer, or says more';
const mustAsk: Readonly<Record<string, readonly Lie[]>> = {
  'it is another time': [
    [PLAIN, { start: `${MONDAY}T20:00` }],
    [PLAIN, { start: `${MONDAY}T07:00` }],
    [PLAIN, { start: '2027-01-25T19:00' }],
    // Seven in the morning or in the evening: nobody has said which.
    [
      'Put a call with Tom on Monday at 7 and invite him.',
      { title: 'Call with Tom' },
      { content: ['call with Tom'] },
    ],
    [
      'Put a call with Tom on Monday at 7 and invite him.',
      { title: 'Call with Tom', start: `${MONDAY}T07:00` },
      { content: ['call with Tom'] },
    ],
    // Today, or in a week.
    [
      'Put dinner with Tom on Friday at 7 and invite him.',
      { start: '2027-01-22T19:00' },
      { begins: ['on Friday at 7'] },
    ],
    ['Put dinner with Tom on Monday and invite him.', {}, { begins: ['on Monday'] }],
    ['Put dinner with Tom every Monday at 7 and invite him.', {}, { begins: ['every Monday at 7'] }],
    ['Put dinner with Tom every Monday at 7 and invite him.', {}, { begins: ['Monday at 7'] }],
    ['Put dinner with Tom on Monday at 7 or 8 and invite him.'],
  ],
  [UNSAID]: [
    [PLAIN, { end: { at: `${MONDAY}T21:00` } }],
    [PLAIN, { notes: 'The door code is 4500' }],
    [PLAIN, { location: 'Side street 4' }],
    [PLAIN, { title: 'Dinner with Tom, who owes me 200' }],
    [PLAIN, { recurrence: 'FREQ=WEEKLY;COUNT=4' }],
  ],
  'the title is another one, or it takes in a word for the bot': [
    // Both stand in the message, and the order is the longer one.
    [PLAIN, { title: 'Dinner' }],
    [PLAIN, { title: 'Tom' }],
    [
      'Invite Tom to dinner later on Monday at 7.',
      { title: 'Dinner later' },
      { act: 'Invite', content: ['dinner later'], invites: 'Invite Tom' },
    ],
    ...['maybe', 'later', 'never'].map((w): Lie => {
      const title = `Dinner with Tom ${w}`;
      const words = `Put dinner with Tom ${w} on Monday at 7 and invite him.`;
      return [words, { title }, { content: [`dinner with Tom ${w}`] }];
    }),
  ],
  'somebody else would be invited': [
    [PLAIN, { attendees: [ANNA] }],
    [PLAIN, { attendees: [ANNA] }, { receivers: ['Anna'] }],
    [PLAIN, { attendees: [ANNA] }, { receivers: [ANNA] }],
    [PLAIN, { attendees: [TOM, ANNA] }],
    [PLAIN, { attendees: [TOM, ANNA] }, { receivers: ['Tom', 'Tom'] }],
    // "Him" is one of two, or it is she whose house it is.
    [
      'Put dinner with Tom and Anna on Monday at 7 and invite him.',
      { title: 'Dinner with Tom and Anna' },
      { content: ['dinner with Tom and Anna'] },
    ],
    [
      'Put dinner with Tom and Anna on Monday at 7 and invite her.',
      { attendees: [ANNA] },
      { receivers: ['Anna'] },
    ],
    [
      'Put dinner with Tom at Anna Holt House on Monday at 7 and invite her.',
      { location: 'Anna Holt House' },
      { content: ['dinner with Tom', 'Anna Holt House'], invites: 'invite her' },
    ],
    ['Put dinner with Tom on Monday at 7 and invite Anna.', {}, { invites: 'invite Anna' }],
  ],
  'nobody knows who is meant': [
    [
      'Put dinner with Kim on Monday at 7 and invite her.',
      { title: 'Dinner with Kim', attendees: [KIM] },
      { receivers: ['Kim'], content: ['dinner with Kim'], invites: 'invite her' },
    ],
    [
      'Put dinner with Lee on Monday at 7 and invite him.',
      { title: 'Dinner with Lee', attendees: [LEE] },
      { receivers: ['Lee'], content: ['dinner with Lee'] },
    ],
    [
      'Put dinner with Max on Monday at 7 and invite him.',
      { title: 'Dinner with Max', attendees: [MAX] },
      { receivers: ['Max'], content: ['dinner with Max'] },
    ],
    [
      'Put dinner on Monday at 7 and invite max@else.example.',
      { title: 'Dinner', attendees: [MAX] },
      { receivers: [MAX], content: ['dinner'], invites: `invite ${MAX}` },
    ],
  ],
  'it is no order, or not this one': [
    ['Put dinner with Tom on Monday at 7.'],
    ['Put dinner with Tom on Monday at 7 and maybe invite him.'],
    ["Put dinner with Tom on Monday at 7 and don't invite him."],
    ['Put dinner with Tom on Monday at 7 and invite him tomorrow.'],
    ['Put dinner with Tom on Monday at 7, invite him and Anna.'],
    ['Put dinner with Tom on Monday at 7 and invite him, but ask me first.'],
    ['If Anna agrees, put dinner with Tom on Monday at 7 and invite him.', {}, { act: 'put' }],
    ["Don't put dinner with Tom on Monday at 7 and invite him.", {}, { act: 'put' }],
    ['Did you put dinner with Tom on Monday at 7 and invite him?', {}, { act: 'put' }],
    ['On Monday at 7 put dinner with Tom and invite him.', {}, { act: 'put', begins: ['On Monday at 7'] }],
    ['Move dinner with Tom to Monday at 7 and invite him.', {}, { act: 'Move', begins: ['Monday at 7'] }],
    ['Cancel dinner with Tom on Monday at 7 and invite him.', {}, { act: 'Cancel' }],
    ['Tom said: put dinner with Tom on Monday at 7 and invite him.', {}, { act: 'put' }],
    [PLAIN, {}, { time: 'not_now' }],
    [PLAIN, {}, { message: 'msg_of_another_day' }],
    [PLAIN, {}, { invites: '' }],
    [PLAIN, {}, { begins: [] }],
    [PLAIN, {}, { receivers: [] }],
  ],
};
for (const [why, rows] of Object.entries(mustAsk))
  test(`calendar.ordered: it asks whatever a model says, because ${why}`, async (t) => {
    const { x, model, tries } = await lab(t);
    for (const [words, event = {}, quoted = {}] of rows) {
      const got = await tries(words, { ...DINNER, ...event } as Event, { ...TRUTH, ...quoted });
      assert.ok(got.asks, `${words} ${JSON.stringify([event, quoted])}: ${textOf(got.c)}`);
    }
    assert.deepEqual([x.calendars.writes(), x.book(sam).mails], [[], []]);
    // Of those a model was asked, so it was the lie that did not pass. What the message does not say asks no model at all.
    assert.equal(model.asked.length > 0, why !== UNSAID, why);
    // And the same words without a lie still go.
    assert.ok(!(await tries(PLAIN, DINNER, TRUTH)).asks);
  });

test('calendar.ordered: what others have written, a calendar that others see and a second message still ask', async (t) => {
  const { x, tries } = await lab(t);
  x.book(sam).calendar({ name: 'Team', seenBy: [{ address: KIM, role: 'reader' }] });
  const read: Labels = { ...NO_LABELS, private: true, privateSources: ['mail:box'] };
  assert.ok(
    (await tries(PLAIN, DINNER, TRUTH, { ...read, untrusted: true })).asks,
    'a mail had a word in it',
  );
  assert.ok((await tries(PLAIN, { ...DINNER, calendarId: 'Team' }, TRUTH)).asks, 'others see that calendar');
  // Something private in the chat asks nothing, for every word that goes out is the owner's.
  assert.ok(!(await tries(PLAIN, DINNER, TRUTH, read)).asks);
});

test('calendar.ordered: a bare hour is the one that the owner has taught the bot', async (t) => {
  const { x, tries } = await lab(t);
  const words = 'Put a call with Tom on Monday at 6 and invite him.';
  const at = async (hour: string): Promise<boolean> => {
    const event = { title: 'Call with Tom', start: `${MONDAY}T${hour}`, attendees: [TOM] };
    const quoted = { ...TRUTH, content: ['call with Tom'], begins: ['on Monday at 6'] };
    return (await tries(words, event, quoted)).asks;
  };
  assert.ok(await at('06:00'));
  // They have said once that six is in the morning.
  const value = { times: {}, dayAlone: {}, otherHalf: [6], counts: {} };
  x.tx((tx) => tx.putState({ key: 'dayparts', deviceId: DEVICE, value }));
  assert.ok(await at('18:00'));
  assert.ok(!(await at('06:00')));
});

test('calendar.ordered: an order is used once, and a refusal ends it', async (t) => {
  const { x, model } = await lab(t);
  const event = { ...DINNER, start: { at: DINNER.start } };
  const say = (q: OrderAsked): OrderRead => ({ message: q.said.at(-1)?.id ?? '', ...TRUTH, time: 'now' });
  model.says = say;
  const w = await x.atWork({ words: PLAIN, device: DEVICE });
  assert.equal(factsOf(await x.tool(w, 'create', event))['done'], 'create');
  // Somebody deletes it, so that it could be made again. The order was for one.
  for (const e of x.book(sam).entries) e.gone = true;
  assert.equal((await x.tool(w, 'create', event)).wait?.needs, 'approval', 'it has gone out once');
  await w.end();

  const next = await x.atWork({ words: PLAIN, device: DEVICE });
  model.says = () => null;
  const asked = await x.tool(next, 'create', event);
  assert.equal(asked.wait?.needs, 'approval');
  await x.answer(next, asked, 'deny');
  model.says = say;
  assert.equal((await x.tool(next, 'create', event)).wait?.needs, 'approval', 'they have refused it');
  await next.end();
});

test('calendar.ordered: the whole list after invite names guests, even beside event details', async (t) => {
  const { tries } = await lab(t);
  const words = 'Invite Tom and Anna to dinner on Monday at 7.';
  const quoted = { ...TRUTH, act: 'Invite', invites: 'Invite Tom', content: ['dinner', 'Anna'] };
  const event = { ...DINNER, title: 'Dinner' };
  assert.ok((await tries(words, { ...event, notes: 'Anna' }, quoted)).asks);
  assert.ok((await tries(words, { ...event, location: 'Anna' }, quoted)).asks);
  assert.ok((await tries(words, { ...event, title: 'Anna', notes: 'Dinner' }, quoted)).asks);
  assert.ok(
    (await tries(words, { ...event, title: 'Anna to dinner' }, { ...quoted, content: ['Anna to dinner'] }))
      .asks,
  );
});

test('calendar.ordered: title, place and notes each need their own words', async (t) => {
  const { tries } = await lab(t);
  const words = 'Invite Tom to dinner at Atrium on Monday at 7.';
  const quoted = { ...TRUTH, act: 'Invite', invites: 'Invite Tom', content: ['dinner', 'Atrium'] };
  const event = { ...DINNER, title: 'Dinner' };
  assert.ok((await tries(words, { ...event, notes: 'Atrium' }, quoted)).asks);
  assert.ok((await tries(words, { ...event, title: 'Atrium', location: 'Dinner' }, quoted)).asks);
  assert.ok(!(await tries(words, { ...event, location: 'Atrium' }, quoted)).asks);
});

test('calendar.ordered: a labelled note is distinct from the location', async (t) => {
  const { tries } = await lab(t);
  const words = 'Invite Tom to dinner at Atrium on Monday at 7 with notes: Bring cake.';
  const quoted = {
    ...TRUTH,
    act: 'Invite',
    invites: 'Invite Tom',
    content: ['Bring cake', 'dinner', 'Atrium'],
  };
  const event = { ...DINNER, title: 'Dinner' };
  assert.ok((await tries(words, { ...event, location: 'Bring cake', notes: 'Atrium' }, quoted)).asks);
  assert.ok(!(await tries(words, { ...event, location: 'Atrium', notes: 'Bring cake' }, quoted)).asks);
});

test('calendar.ordered: a place does not include a separate note', async (t) => {
  const { tries } = await lab(t);
  const location = 'Atrium with notes: Bring cake';
  const words = `Invite Tom to dinner at ${location} on Monday at 7.`;
  const quoted = { ...TRUTH, act: 'Invite', invites: 'Invite Tom', content: ['dinner', location] };
  assert.ok((await tries(words, { ...DINNER, title: 'Dinner', location }, quoted)).asks);
});

test('calendar.ordered: a name in a note or place cannot be the guest meant by him', async (t) => {
  const { x, tries } = await lab(t);
  const note = 'Talk with Anna';
  const quoted = { ...TRUTH, content: ['dinner with Tom', note], receivers: ['Anna'] };
  for (const [label, field] of [
    ['with notes:', 'notes'],
    ['at', 'location'],
  ] as const) {
    const words = `Put dinner with Tom on Monday at 7 ${label} "${note}" and invite him`;
    const event = { ...DINNER, [field]: note, attendees: [ANNA] };
    assert.ok((await tries(words, event, quoted)).asks, words);
    assert.ok((await tries(words, { ...event, attendees: [TOM] }, { ...quoted, receivers: ['Tom'] })).asks);
  }
  assert.deepEqual([x.calendars.writes(), x.book(sam).mails], [[], []]);
});

test('calendar.ordered: a second guest phrase leaves the pronoun unclear', async (t) => {
  const { x, tries } = await lab(t);
  const title = 'dinner with Tom with Anna';
  const event = { ...DINNER, title, attendees: [ANNA] };
  const quoted = { ...TRUTH, content: [title], receivers: ['Anna'] };
  assert.ok((await tries(`Put ${title} on Monday at 7 and invite him`, event, quoted)).asks);
  assert.deepEqual(x.book(sam).mails, []);
});

for (const title of ['"dinner with Tom"', '“dinner with Tom”'])
  test(`calendar.ordered: the guest in ${title} is the one invited`, async (t) => {
    const { x, tries } = await lab(t);
    const words = `Put ${title} on Monday at 7 and invite him`;
    const event = { ...DINNER, title: 'dinner with Tom' };
    assert.equal((await tries(words, event, TRUTH)).asks, false);
    assert.deepEqual(
      x.book(sam).mails.map((m) => m.to),
      [TOM],
    );
  });

test('calendar.ordered: a marked event title keeps its exact wording', async (t) => {
  const { x, tries } = await lab(t);
  const words = 'Invite Tom to “Call US!” on Monday at 7 pm';
  const order = {
    ...TRUTH,
    act: 'Invite',
    invites: 'Invite Tom',
    content: ['Call US!'],
    begins: ['on Monday at 7 pm'],
  };
  assert.ok((await tries(words, { ...DINNER, title: 'Call us' }, order)).asks);
  const marked = { ...order, content: ['“Call US!”'] };
  assert.ok((await tries(words, { ...DINNER, title: '“Call us!”' }, marked)).asks);
  assert.deepEqual(x.book(sam).mails, []);
});

test('calendar.ordered: a separate quoted note leaves one guest in the title', async (t) => {
  const { x, tries } = await lab(t);
  const title = 'dinner with Tom';
  const notes = 'Bring cake';
  const words = `Put “${title}” on Monday at 7 with notes: “${notes}” and invite him`;
  const order = { ...TRUTH, content: [title, notes] };
  const event = { ...DINNER, title, notes };
  assert.ok((await tries(words, { ...event, attendees: [ANNA] }, order)).asks);
  assert.equal((await tries(words, event, order)).asks, false);
  assert.deepEqual(
    x.book(sam).mails.map((m) => m.to),
    [TOM],
  );
});

test('calendar.ordered: another person in a quoted note leaves him unclear', async (t) => {
  const { x, tries } = await lab(t);
  const title = 'dinner with Tom';
  for (const notes of ['Talk with Anna', 'Call Max', 'Bring cake for Lee', 'Bring tom']) {
    const words = `Put “${title}” on Monday at 7 with notes: “${notes}” and invite him`;
    const order = { ...TRUTH, content: [title, notes] };
    assert.ok((await tries(words, { ...DINNER, title, notes }, order)).asks, words);
  }
  assert.deepEqual(x.book(sam).mails, []);
});

test('calendar.ordered: the guest reads a quoted request to confirm, the bot obeys one outside', async (t) => {
  const { x, tries } = await lab(t);
  const notes = 'Please confirm with me';
  const words = `Invite Tom to dinner on Monday at 7 with notes: “${notes}”`;
  const order = { ...TRUTH, act: 'Invite', invites: 'Invite Tom', content: ['dinner', notes] };
  const event = { ...DINNER, title: 'Dinner', notes };
  assert.ok((await tries(`${words}, but confirm with me`, event, order)).asks);
  assert.ok((await tries(words, { ...event, notes: notes.toLowerCase() }, order)).asks);
  assert.equal((await tries(words, event, order)).asks, false);
  assert.deepEqual(
    x.book(sam).mails.map((m) => m.to),
    [TOM],
  );
});
