import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { Quoted, errorFields, withMore } from '../../src/errors.ts';
import { Ambiguous } from '../../src/voices/who.ts';
import { idMaker } from '../../src/ids.ts';
import { StoredPeople } from '../../src/memory/people.ts';
import { accountId } from '../fakes/fixture-channel.ts';
import { fakeModule } from '../support/fake-start.ts';
import type { VoicesTest } from '../support/voices-start.ts';
import { voicesStart } from '../support/voices-start.ts';
import { codeIs } from '../support/temp-store.ts';

const mail = (to: string[], more = {}) => ({
  ...{ channel: 'mail', brief: 'ask for the plan of the house', subject: 'the plan' },
  recipients: to.map((handle) => ({ handle, kind: 'to' })),
  ...more,
});
const PLAN = 'Could you send me the plan of the house when you have it?';
const entity = (x: VoicesTest, handle: string) =>
  x.store.readTx((r) => r.prepare('SELECT * FROM entities WHERE instr(handles, ?) > 0').all([handle]));

test('voice.unknown_audience: the neutral voice, one tap says who it is, and it holds for that person', async (t) => {
  const x = await voicesStart(t);
  x.writes(PLAN);
  const d = await x.draft(mail(['mira@post.example']));
  const { body } = x.card(d);
  assert.deepEqual([d.voice, d.voiceReason], ['work-neutral', 'no audience set']);
  assert.ok(body.flags.includes('unknown_audience') && body.flags.includes('first_contact'));
  assert.deepEqual(body.audience?.choices, ['investor', 'customer', 'vendor', 'colleague', 'cold_outreach']);
  assert.equal(x.openCards('question').length, 0);
  x.writes("Can you send me the plan of the house? I'd like to see it before we start.");
  const asked = { action: 'audience', scope: 'person', handle: 'mira@post.example', audience: 'colleague' };
  const e = await x.tap(d, asked);
  // The same message, at once in the voice for a colleague, on the same card.
  assert.deepEqual([e.voice, e.cardId, e.rev, e.context.untouched], ['work-team', d.cardId, 2, true]);
  assert.match(x.card(e).body.text, /^Can you send me the plan/);
  assert.ok(!x.card(e).body.flags.includes('unknown_audience'));
  const [row] = entity(x, 'mira@post.example');
  assert.deepEqual(
    [row?.['audience'], row?.['audience_confirmed'], row?.['space']],
    ['colleague', 1, 'work'],
  );
  const next = await x.draft(mail(['mira@post.example']));
  assert.deepEqual([next.voice, next.voiceReason], ['work-team', 'colleague in Work mail']);
  // Of the other space nothing is known by it.
  const other = await x.draft(mail(['mira@post.example']), { space: 'personal' });
  assert.deepEqual([other.voice, other.context.recipients[0]?.audience], ['personal-neutral', undefined]);
});

test('voice.unknown_audience: a choice for this thread is kept for the thread alone', async (t) => {
  const x = await voicesStart(t);
  const message = {
    id: 'm1',
    from: 'mira@post.example',
    at: x.clock.now(),
    text: 'Do you still need something from me?',
  };
  const thread = x.channel.thread('mail', 'work', {
    conversation: 'c1',
    subject: 'house',
    people: [],
    messages: [message],
  });
  x.writes(PLAN);
  const d = await x.draft(mail(['mira@post.example'], { thread }));
  await x.tap(d, { action: 'audience', scope: 'thread', audience: 'investor' });
  const again = await x.draft(mail(['mira@post.example'], { thread }));
  assert.deepEqual([again.voice, again.voiceReason], ['work-investor', 'investor, chosen for this thread']);
  const elsewhere = await x.draft(mail(['mira@post.example']));
  assert.equal(elsewhere.voice, 'work-neutral');
  assert.equal(entity(x, 'mira@post.example').length, 0);
});

test('voice.unknown_audience: what the owner calls somebody is enough, and nobody else can say it', async (t) => {
  const x = await voicesStart(t);
  x.writes('The heating is out again, could you have a look?');
  const args = {
    channel: 'text',
    recipients: [{ handle: '+12125550101', kind: 'to' }],
    brief: 'heating is out',
  };
  const d = await x.draft(args, {
    said: 'Text my landlord that the heating is out again.',
    space: 'personal',
  });
  assert.deepEqual(
    [d.voice, d.voiceReason],
    ['personal-logistics', 'logistics in Personal text, if I understood you right'],
  );
  assert.equal(x.card(d).body.audience?.taken, 'logistics');
  // It is a guess until the owner taps it: nothing is stored of the person.
  assert.equal(entity(x, '+12125550101').length, 0);
  // The bot's brief says so, and the owner did not.
  const e = await x.draft(
    {
      ...args,
      recipients: [{ handle: '+12125550102', kind: 'to' }],
      brief: 'write to my best friend that the heating is out',
    },
    { said: 'Go on.', space: 'personal' },
  );
  assert.equal(e.voice, 'personal-neutral');
});

test('voice.unknown_audience: a colleague by the address, and a name that two people have is asked for once', async (t) => {
  const x = await voicesStart(t);
  x.writes(PLAN);
  const d = await x.draft(mail(['ann@acorn.example']));
  assert.deepEqual([d.voice, d.voiceReason], ['work-team', 'colleague in Work mail, by the address']);
  const name = { ...mail([]), recipients: [{ entity: 'Tom', kind: 'to' }] };
  const start = x.f.lines.length;
  assert.match(await x.call(name), /no address is known for .*Tom/);
  assert.doesNotMatch(x.f.lines.slice(start).join(''), /Tom/);
  x.person({ name: 'Tom Reed', handles: ['tom@reed.example'], audience: 'customer' });
  x.person({ name: 'Tom Hale', handles: ['tom@hale.example'], audience: 'investor' });
  const before = x.drafts().length;
  await assert.rejects(x.call(name));
  const [card] = x.openCards('question');
  assert.deepEqual(card?.body['options'], ['Tom Reed (tom@reed.example)', 'Tom Hale (tom@hale.example)']);
  assert.equal(x.drafts().length, before);
});

test('voice.people: a saved name with no mail address reaches the caller alone', async (t) => {
  const x = await voicesStart(t);
  const id = x.person({ name: 'Mira Holt', handles: ['+12125550101'] });
  const start = x.f.lines.length;
  const told = await x.call({ ...mail([]), recipients: [{ entity: id, kind: 'to' }] });
  assert.match(told, /no address is known for .*Mira Holt/);
  assert.doesNotMatch(x.f.lines.slice(start).join(''), /Mira Holt/);
});

test('voice.people: adding details keeps the name for the caller alone', () => {
  const e = new Ambiguous('Tom', { entity: 'Tom' }, [{ label: 'Tom Reed', handle: 'tom@reed.example' }]);
  const more = withMore(e, { applied: false });
  assert.match(more.message, /Tom/);
  assert.equal(more.details?.['name'], 'Tom');
  assert.ok(!(more instanceof Quoted));
  for (const refusal of [e, more]) assert.deepEqual(errorFields(refusal), { error: 'ambiguous_target' });
});

const IDA = ['ida@first.example', 'ida@second.example', 'ida@third.example', 'ida@fourth.example'] as const;
const toIda = { ...mail([]), recipients: [{ entity: 'Ida Brandt', kind: 'to' }] };
/** Somebody with four addresses. The owner wrote to the last one from an earlier mailbox, and a bot to the third. */
async function withIda(t: TestContext) {
  const x = await voicesStart(t);
  const account = accountId('mail', 'work');
  const at = x.clock.now();
  const sent = (handle: string, after: number, by: 'owner' | 'bot') =>
    x.tx((tx) => x.port('contactsSent').record(tx, account, handle, at + after, by));
  x.person({ name: 'Ida Brandt', handles: [...IDA], audience: 'customer' });
  sent(IDA[3], 9, 'owner');
  x.tx((tx) => tx.prepare('UPDATE accounts SET binding = 2 WHERE id = ?').run([account]));
  sent(IDA[2], 8, 'bot');
  x.writes(PLAN);
  return { x, sent };
}

test('voice.last_address: of several addresses the one that the owner wrote to last', async (t) => {
  const { x, sent } = await withIda(t);
  sent(IDA[0], 1, 'owner');
  sent(IDA[1], 2, 'owner');
  const d = await x.draft(toIda);
  assert.deepEqual(
    d.context.recipients.map((p) => p.handle),
    [IDA[1]],
  );
  assert.ok(!x.card(d).body.flags.includes('first_contact'));
});

test('voice.last_address: what a bot sent and an earlier mailbox do not choose, so the owner is asked', async (t) => {
  const { x } = await withIda(t);
  await assert.rejects(x.call(toIda));
  assert.deepEqual(x.openCards('question')[0]?.body['options'], [...IDA]);
  assert.equal(x.drafts().length, 0);
});

test('voice.same_person: a known name on a new address asks, and nothing is joined without the tap', async (t) => {
  const x = await voicesStart(t);
  const id = x.person({ name: 'Mira Holt', handles: ['mira@holt.example'], audience: 'customer' });
  x.writes(PLAN);
  const d = await x.draft(mail(['Mira Holt <mira@other.example>']));
  const { body } = x.card(d);
  assert.deepEqual(body.samePerson, {
    handle: 'mira@other.example',
    entity: id,
    name: 'Mira Holt',
    known: 'mira@holt.example',
  });
  assert.ok(body.flags.includes('same_person'));
  assert.equal(body.grantMaySend, false);
  assert.equal(d.voice, 'work-neutral');
  assert.equal(entity(x, 'mira@other.example').length, 0);
  await assert.rejects(
    x.tap(d, { action: 'join', handle: 'mira@other.example', entity: 'ent_other' }),
    codeIs('invalid_argument'),
  );
  const e = await x.tap(d, { action: 'join', handle: 'mira@other.example', entity: id });
  assert.deepEqual([e.voice, x.card(e).body.samePerson], ['work-partner', undefined]);
  assert.equal(entity(x, 'mira@other.example')[0]?.['id'], id);
});

test('voice.same_person: a late Yes is for whom the card showed, and with somebody else there it asks again', async (t) => {
  let people!: StoredPeople;
  const register = fakeModule('people-of-the-owner', {
    wire(h) {
      people = new StoredPeople({
        ...{ clock: h.clock, newId: idMaker(h.clock), own: () => [], divided: () => undefined },
      });
      h.provide('people', people);
    },
  });
  const x = await voicesStart(t, { modules: [register] });
  const id = x.person({ name: 'Mira Holt', handles: ['mira@holt.example'], audience: 'customer' });
  const third = x.person({ name: 'Mira Falk', handles: ['mira@falk.example'], audience: 'investor' });
  x.writes(PLAN);
  const handle = 'mira@other.example';
  const d = await x.draft(mail([`Mira Holt <${handle}>`]));
  // Another run joins the one of the card to somebody whom the owner does not see there.
  x.tx((tx) => people.merge(tx, third, id, 'owner'));
  const asked = await x.tap(d, { action: 'join', handle, entity: id });
  const holders = () => entity(x, handle).map((e) => e['id']);
  assert.deepEqual(
    [x.card(asked).body.samePerson, holders()],
    [{ handle, entity: third, name: 'Mira Falk', known: 'mira@falk.example' }, []],
  );
  const e = await x.tap(asked, { action: 'join', handle, entity: third });
  assert.deepEqual([x.card(e).body.samePerson, holders()], [undefined, [third]]);
});

test('voice.same_person: "somebody else" is kept, and the same address is not asked about again', async (t) => {
  const x = await voicesStart(t);
  const id = x.person({ name: 'Mira Holt', handles: ['mira@holt.example'], audience: 'customer' });
  x.writes(PLAN);
  const d = await x.draft(mail(['Mira Holt <mira@other.example>']));
  const said = { action: 'apart', handle: 'mira@other.example', entity: id };
  await assert.rejects(x.tap(d, { ...said, handle: 'mira@holt.example' }), codeIs('invalid_argument'));
  const e = await x.tap(d, said);
  assert.deepEqual([x.card(e).body.samePerson, x.card(e).body.text], [undefined, x.card(d).body.text]);
  assert.ok(!x.card(e).body.flags.includes('same_person'));
  assert.deepEqual(entity(x, 'mira@other.example'), []);
  x.writes(PLAN);
  const next = await x.draft(mail(['Mira Holt <mira@other.example>'], { brief: 'ask for the plan again' }));
  assert.equal(x.card(next).body.samePerson, undefined);
});

test('voice.recipients_change: who is added counts, and a text of the owner stays as it is', async (t) => {
  const x = await voicesStart(t);
  x.person({ name: 'Ann Lee', handles: ['ann@lee.example'], audience: 'colleague' });
  x.person({ name: 'Ivo Marsh', handles: ['ivo@marsh.example'], audience: 'investor' });
  x.writes('Can you send me the plan of the house? It would help me a lot.');
  const d = await x.draft(mail(['ann@lee.example']));
  assert.equal(d.voice, 'work-team');
  const target = { ...(d.target as object), to: ['ann@lee.example', 'ivo@marsh.example'] };
  const { text } = x.card(d).body;
  const e = await x.tap(d, { action: 'edit', rev: 1, text, target });
  assert.deepEqual([e.voice, e.voiceReason], ['work-investor', 'most formal of 2: investor in Work mail']);
  assert.equal(x.card(e).body.text, text);
  const own = await x.tap(e, { action: 'edit', rev: 2, text: 'Send me the plan please.' });
  const f = await x.tap(own, {
    action: 'edit',
    rev: 3,
    text: 'Send me the plan please.',
    target: { ...target, to: ['ann@lee.example'] },
  });
  assert.deepEqual([f.voice, x.card(f).body.text], ['work-team', 'Send me the plan please.']);
  await assert.rejects(
    x.tap(f, {
      action: 'edit',
      rev: 4,
      text: 'Send me the plan please.',
      target: { ...target, account: 'acc_other' },
    }),
    codeIs('invalid_argument'),
  );
});
