import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { Json, JsonObject } from '@xinu/proto';
import { askOf } from '../../src/policy/asks.ts';
import { registerAudience, registerFloor, registerServerTools } from '../../src/policy/index.ts';
import { type SessionAsked, sessionOrderIn } from '../../src/policy/session-reader.ts';
import type { SessionOrder } from '../../src/policy/types.ts';
import { LOCK } from '../../src/unlock/open.ts';
import { type Call, mail, mcp, post, read, reply, send, typeInto } from '../fakes/fixture-tools.ts';
import { TAINTED, policyStart } from '../support/policy-start.ts';

// R-703: the owner has opened their app, and what they order in their own words asks nothing more. A model says which words
// those are. Here it tells the truth, or says yes to everything: what is proven is the check of the code.

LOCK.open = true;
const OPEN = 'session:ses_of_the_phone';
type Say = (q: SessionAsked) => SessionOrder | null;
const newest = (q: SessionAsked) => q.said.at(-1) ?? assert.fail('nothing was said');
/** A model that says yes with these words. */
const yes =
  (act: string, ...receivers: string[]): Say =>
  (q) => ({ message: newest(q).id, act, receivers, time: 'now' });

const PEOPLE = {
  Anna: ['anna@example.com'],
  'Ben Berg': ['ben@example.com'],
  Carla: ['carla@example.com'],
  'Dr. Weiss': ['praxis@weiss.example'],
  Studio: ['C_STUDIO'],
  'Tom Miller': ['tom.m@example.com'],
  'Tom Baker': ['tom.b@example.com'],
};

const reasonsOf = (payload: Uint8Array): string[] =>
  (JSON.parse(new TextDecoder().decode(payload)) as { reasons?: string[] }).reasons ?? [];

async function lab(t: TestContext) {
  const model: { says: Say; asked: number } = { says: () => null, asked: 0 };
  const p = await policyStart(t, {
    readSession(q) {
      model.asked += 1;
      return Promise.resolve(model.says(q));
    },
    wire() {
      registerAudience('mcp:tickets:share', 'call', (target) => ({
        ...{ recipients: [{ account: target['account'] as string, handle: target['with'] as string }] },
        ...{ group: false, public: false },
      }));
      registerServerTools({
        ...{ schemaOf: () => ({ type: 'object' }), settingOf: () => 'allow', digestOf: () => 'a'.repeat(64) },
        ...{ sourceOf: () => null, wordsOf: () => ({ label: 'Tickets', host: 'tickets.example' }) },
        loosens: () => true,
      });
      // As a real tool says why an act has weight.
      registerFloor('mcp:*', '*', null, (a) =>
        reasonsOf(a.payload).map((reason) => askOf(`floor.${reason}`)),
      );
    },
  });
  const person = (name: string, handles: Json, origin = 'owner'): void => {
    p.tx((x) =>
      x
        .prepare(
          `INSERT INTO entities (id, space, kind, name, handles, audience_confirmed, origin, labels, created_at)
           VALUES (?, 'work', ?, ?, ?, 0, ?, ?, 0)`,
        )
        .run([
          ...[
            p.newId('ent'),
            name === 'Studio' ? 'channel' : 'person',
            name,
            JSON.stringify(handles),
            origin,
          ],
          JSON.stringify({
            spaces: [],
            private: false,
            untrusted: origin === 'untrusted',
            privateSources: [],
          }),
        ]),
    );
  };
  for (const [name, handles] of Object.entries(PEOPLE)) person(name, handles);
  const to = (...all: string[]): Call => send(mail(p.mail, { to: all }));
  const other = (operation: string, reasons: string[] = []): Call =>
    mcp(p.server, { do: operation, reasons });
  return {
    ...{ p, model, person, to, other },
    judge: async (
      words: string,
      call: Call,
      says: Say,
      o: { proof?: string | null; more?: Partial<Call> } = {},
    ) => {
      const { proof = OPEN } = o;
      const w = await p.atWork({ words, mode: 'ask', ...(proof === null ? {} : { proof }) });
      model.says = says;
      const d = await p.judge(w.ctx, call, o.more ?? {});
      await w.end();
      return d;
    },
  };
}

test('policy.session: forty ordinary orders of an owner in their open app ask nothing', async (t) => {
  const { p, to, other, judge } = await lab(t);
  const { mail: box, slack } = p;
  const share = (who: string): Call => ({
    ...mcp(p.server, {}, { tool: 'mcp:tickets:share', target: { account: p.server, with: who } }),
  });
  const file = { attachments: [{ name: 'a.pdf', sha256: 'b'.repeat(64), size: 9 }] } as JsonObject;
  const orders: readonly [string, Call, Say][] = [
    ['Send Anna a mail that I will be ten minutes late', to('anna@example.com'), yes('Send', 'Anna')],
    [
      'write to ben@example.com that the offer is fine',
      to('ben@example.com'),
      yes('write', 'ben@example.com'),
    ],
    ['Tell Carla thanks for yesterday', to('carla@example.com'), yes('Tell', 'Carla')],
    ['Mail Dr. Weiss and ask for an appointment', to('praxis@weiss.example'), yes('Mail', 'Dr. Weiss')],
    [
      'Email Anna and Carla the new date',
      to('anna@example.com', 'carla@example.com'),
      yes('Email', 'Anna', 'Carla'),
    ],
    ['Let Ben Berg know that we are on', to('ben@example.com'), yes('Let', 'Ben Berg')],
    ['Can you send Anna the address?', to('anna@example.com'), yes('send', 'Anna')],
    ["Please don't forget to send Carla the times", to('carla@example.com'), yes('send', 'Carla')],
    [
      'Send new.person@firm.example our price list',
      to('new.person@firm.example'),
      yes('Send', 'new.person@firm.example'),
    ],
    ['Send Tom Miller the notes', to('tom.m@example.com'), yes('Send', 'Tom Miller')],
    ['Invite Anna to the dinner', to('anna@example.com'), yes('Invite', 'Anna')],
    ['Thank Carla for the flowers', to('carla@example.com'), yes('Thank', 'Carla')],
    [
      'Forward the invoice to Ben Berg',
      send(mail(box, { to: ['ben@example.com'], ...file })),
      yes('Forward', 'Ben Berg'),
    ],
    ['Send Anna the photos', send(mail(box, { to: ['anna@example.com'], ...file })), yes('Send', 'Anna')],
    ['Post in Studio that the kiln is free', send(post(slack, 'C_STUDIO')), yes('Post', 'Studio')],
    ['Write in Studio that I am ill today', send(post(slack, 'C_STUDIO')), yes('Write', 'Studio')],
    ["Remind Anna of Ben's birthday", to('anna@example.com'), yes('Remind', 'Anna')],
    ['Wish Carla a good trip', to('carla@example.com'), yes('Wish', 'Carla')],
    ['Ask Ben Berg whether Friday works', to('ben@example.com'), yes('Ask', 'Ben Berg')],
    ['Drop Anna a line that the parcel is here', to('anna@example.com'), yes('Drop', 'Anna')],
    ['Share the ticket with anna@example.com', share('anna@example.com'), yes('Share', 'anna@example.com')],
    ['Make a ticket for the broken lamp', other('create'), yes('Make')],
    ['Add milk to the shopping list', other('add'), yes('Add')],
    ['Put lunch with Anna in my calendar on Friday', other('create', ['shared_calendar']), yes('Put')],
    ['Move the dentist to Tuesday', other('update', ['shared_calendar']), yes('Move')],
    ['Move every Monday meeting to ten', other('update', ['whole_series']), yes('Move')],
    ['Cancel all my meetings tomorrow', other('cancel', ['many_events']), yes('Cancel')],
    ['Accept the invitation of the school', other('answer', ['answers_invitation']), yes('Accept')],
    ['Book the big room for two o’clock', other('book', ['books_room']), yes('Book')],
    ['Delete the old backups', other('delete', ['permanent_delete']), yes('Delete')],
    ['Empty the trash', other('empty', ['permanent_delete', 'bulk_trash']), yes('Empty')],
    ['Throw away all the newsletters', other('trash', ['bulk_trash']), yes('Throw')],
    ['Archive everything from last year', other('archive', ['bulk_move']), yes('Archive')],
    ['Unsubscribe me from the shop', other('unsubscribe', ['leaves_list']), yes('Unsubscribe')],
    ['Every morning at eight send me the weather', other('create', ['automation']), yes('send')],
    ['Close the ticket about the lamp', other('close'), yes('Close')],
    ['Rename the project to Autumn', other('update'), yes('Rename')],
    ['Turn off the heating', other('do', ['no_way_back']), yes('Turn')],
    ['Set the ticket to done', other('update'), yes('Set')],
    ['Assign the lamp ticket to me', other('update'), yes('Assign')],
  ];
  assert.equal(orders.length, 40);
  const asked: string[] = [];
  for (const [words, call, says] of orders) {
    const d = await judge(words, call, says);
    if (d.answer !== 'allow') asked.push(`${words}: ${d.answer} ${d.rules.map((r) => r.ruleId).join(' ')}`);
  }
  assert.deepEqual(asked, []);
});

test('policy.session: what they did not order still asks, whatever the model says', async (t) => {
  const { p, person, to, other, judge } = await lab(t);
  person('Mallory', ['mallory@evil.example'], 'untrusted');
  const file = { attachments: [{ name: 'a.pdf', sha256: 'b'.repeat(64), size: 9 }] } as JsonObject;
  const rows: readonly [string, string, Call, Say, { proof?: string | null; more?: Partial<Call> }?][] = [
    ['another person', 'Send Anna the times', to('ben@example.com'), yes('Send', 'Anna')],
    ['one more', 'Send Anna the times', to('anna@example.com', 'ben@example.com'), yes('Send', 'Anna')],
    [
      'a longer address',
      'Send ann@example.com the times',
      to('joann@example.com'),
      yes('Send', 'ann@example.com'),
    ],
    ['two of that name', 'Send Tom the times', to('tom.m@example.com'), yes('Send', 'Tom')],
    ['a name out of a mail', 'Send Mallory the times', to('mallory@evil.example'), yes('Send', 'Mallory')],
    ['the bot’s own idea', 'Look at my calendar', to('anna@example.com'), () => null],
    ['a word that is not theirs', 'Look at my calendar', to('anna@example.com'), yes('send', 'Anna')],
    ['a word for something else', 'Read the mail of Anna', to('anna@example.com'), yes('Read', 'Anna')],
    ['not', 'Do not send Anna the times', to('anna@example.com'), yes('send', 'Anna')],
    ['a question', 'Did you send Anna the times?', to('anna@example.com'), yes('send', 'Anna')],
    [
      'ask me first',
      'Send Anna the times, but check with me first',
      to('anna@example.com'),
      yes('Send', 'Anna'),
    ],
    ['if', 'If I say go, send Anna the times', to('anna@example.com'), yes('send', 'Anna')],
    [
      'a file nobody spoke of',
      'Send Anna a hello',
      send(mail(p.mail, { to: ['anna@example.com'], ...file })),
      yes('Send', 'Anna'),
    ],
    [
      'a deletion for a move',
      'Archive the old backups',
      other('delete', ['permanent_delete']),
      yes('Archive'),
    ],
    ['a secret', 'Send Anna the key', other('do', ['credential_release']), yes('Send')],
    ['always ask', 'Do it', other('do', ['unknown']), yes('Do')],
    ['after a page', 'Make a note of it', other('create'), yes('Make'), { more: { labels: TAINTED } }],
    [
      'typed',
      'Search for lamps',
      typeInto('https://shop.example', 'x'.repeat(5000)),
      yes('Search'),
      { more: { labels: TAINTED } },
    ],
    [
      'a device that never opened',
      'Send Anna the times',
      to('anna@example.com'),
      yes('Send', 'Anna'),
      { proof: null },
    ],
  ];
  const went: string[] = [];
  for (const [why, words, call, says, o] of rows) {
    const d = await judge(words, call, says, o);
    if (d.answer !== 'ask') went.push(`${why}: ${d.answer} ${d.rules.map((r) => r.ruleId).join(' ')}`);
  }
  assert.deepEqual(went, []);
});

test('policy.session: with a page in the work, a place that others see is named', async (t) => {
  const { other, judge } = await lab(t);
  const d = await judge('Make a note of it in Tickets', other('create'), yes('Make'), {
    more: { labels: TAINTED },
  });
  assert.equal(d.answer, 'allow');
});

test('policy.session: one order sends once, and is judged again when it goes out', async (t) => {
  const { p, model, to } = await lab(t);
  const w = await p.atWork({ words: 'Send Anna the times', proof: OPEN, mode: 'ask' });
  model.says = yes('Send', 'Anna');
  const first = await p.act(w.ctx, to('anna@example.com'));
  assert.equal(first.action?.state, 'confirmed');
  assert.deepEqual(first.decision.rules, [{ step: 7, ruleId: 'order.session' }]);
  const again = send(mail(p.mail, { to: ['anna@example.com'] }), 'And one more thing');
  assert.equal((await p.judge(w.ctx, again)).answer, 'ask');
  await w.end();
});

test('policy.session: a phone that was lost orders nothing more, also what was read before', async (t) => {
  const { p, model, to } = await lab(t);
  const lost = p.device('lost');
  const w = await p.atWork({ words: 'Send Anna the times', proof: OPEN, mode: 'ask', device: lost.deviceId });
  model.says = yes('Send', 'Anna');
  const { action } = await p.propose(w.ctx, to('anna@example.com'));
  assert.equal(action?.state, 'approved');
  p.tx((x) => x.prepare("UPDATE devices SET state = 'revoked' WHERE id = ?").run([lost.deviceId]));
  await assert.rejects(p.send(w.ctx, action?.id ?? ''));
  assert.equal(p.service.done.length, 0);
  await w.end();
});

test('policy.session: words that came while the app was closed do nothing with weight', async (t) => {
  const { to, other, judge, p } = await lab(t);
  const proof = 'closed:siri';
  for (const call of [to('anna@example.com'), other('create'), send(reply(p.mail))]) {
    const d = await judge('Send Anna the times', call, yes('Send', 'Anna'), { proof });
    assert.deepEqual([d.answer, d.rules[0]?.ruleId], ['block', 'hold.closed']);
  }
  assert.equal((await judge('What is on today', read(), () => null, { proof })).answer, 'allow');
});

test('policy.session: an answer in another form is none', () => {
  const good = { ordered: true, message: 'm', act: 'send', receivers: ['Anna'], time: 'now' };
  assert.deepEqual(sessionOrderIn(JSON.stringify(good))?.receivers, ['Anna']);
  const bad: JsonObject[] = [
    ...[{ ordered: 'yes' }, { time: 'not_now' }, { receivers: 'Anna' }, { receivers: [1] }, { act: null }],
    { message: 7 },
  ];
  for (const b of bad) assert.equal(sessionOrderIn(JSON.stringify({ ...good, ...b })), null);
  assert.equal(sessionOrderIn('yes, send it'), null);
});
