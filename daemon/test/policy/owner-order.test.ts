import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { type TestContext, test } from 'node:test';
import type { Json, JsonObject } from '@xinu/proto';
import { askOf } from '../../src/policy/asks.ts';
import {
  registerAudience,
  registerFacts,
  registerFloor,
  registerHelperGated,
  registerNames,
  registerPurchase,
  registerServerTools,
  registerStoreAccess,
} from '../../src/policy/index.ts';
import { type OwnerAsked, type OwnerRead, ownOrderIn } from '../../src/policy/owner-reader.ts';
import type { Installed, ProposedAction } from '../../src/policy/types.ts';
import { DEFAULT_UNDO_SECONDS } from '../../src/policy/signed-items.ts';
import { LOCK } from '../../src/unlock/open.ts';
import { type Call, mail, mcp, open, post, read, reply, send, typeInto } from '../fakes/fixture-tools.ts';
import { until } from '../support/engine-start.ts';
import { BOTH, TAINTED, accountId, policyStart } from '../support/policy-start.ts';
import { NO_LABELS } from '../support/temp-store.ts';

// R-703, R-708: the owner has opened their app, and what they order in their own words asks nothing more. A model reads the
// words. Here it is a script that tells the truth or says yes to everything: what is proven is what the code holds.

LOCK.open = true;
const OPEN = 'session:ses_of_the_phone';
type Say = (q: OwnerAsked) => OwnerRead;
const newest = (q: OwnerAsked) => q.said.at(-1) ?? assert.fail('nothing was said');
/** A model that says yes, and that these words name who gets it. */
const yes =
  (...receivers: string[]): Say =>
  (q) => ({
    ...{ message: newest(q).id, receivers },
    ...(q.place === undefined ? {} : { places: [q.place.name] }),
  });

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

async function lab(t: TestContext, { gated }: { gated?: string } = {}) {
  const model: { says: Say; asked: number; last: OwnerAsked | null; waits?: Promise<OwnerRead> } = {
    says: () => null,
    asked: 0,
    last: null,
  };
  /** The groups of texts, as they are called at this moment. */
  const groups: { handle: string; name: string }[] = [];
  const p = await policyStart(t, {
    readOwner(q) {
      model.asked += 1;
      model.last = q;
      return model.waits ?? Promise.resolve(model.says(q));
    },
    wire() {
      if (gated !== undefined) registerHelperGated(gated, 'call', null);
      registerFacts('buy', '*', []);
      registerPurchase('buy', 'checkout');
      registerHelperGated('buy', 'checkout', null);
      registerFacts('calendar', '*', []);
      registerStoreAccess('calendar', () =>
        Promise.resolve({ ref: 'Home', access: 'only_owner', version: '1' }),
      );
      registerFacts('picture', '*', []);
      registerFacts('files_write', '*', []);
      registerNames('slack', () => [
        { handle: 'C_TEAM', name: '#team' },
        { handle: 'C_TEAM_NEWS', name: '#team-news' },
      ]);
      registerNames('apple_messages', () => groups);
      registerAudience('mcp:tickets:share', 'call', (target) => ({
        ...{ recipients: [{ account: target['account'] as string, handle: target['with'] as string }] },
        ...{ group: false, public: false },
      }));
      registerServerTools({
        ...{ schemaOf: () => ({ type: 'object' }), settingOf: () => 'allow', digestOf: () => 'a'.repeat(64) },
        ...{ sourceOf: () => null, wordsOf: () => ({ label: 'Tickets', host: 'tickets.example' }) },
        ...{ loosens: () => true, movesMoney: () => false },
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
    ...{ p, model, person, to, other, groups },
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

test('policy.owner: forty ordinary orders of an owner in their open app ask nothing', async (t) => {
  const { p, to, other, judge } = await lab(t);
  const { mail: box, slack } = p;
  const share = (who: string): Call => ({
    ...mcp(p.server, {}, { tool: 'mcp:tickets:share', target: { account: p.server, with: who } }),
  });
  const file = { attachments: [{ name: 'a.pdf', sha256: 'b'.repeat(64), size: 9 }] } as JsonObject;
  const orders: readonly [string, Call, Say][] = [
    ['Send Anna a mail that I will be ten minutes late', to('anna@example.com'), yes('Anna')],
    ['write to ben@example.com that the offer is fine', to('ben@example.com'), yes('ben@example.com')],
    ['Tell Carla thanks for yesterday', to('carla@example.com'), yes('Carla')],
    ['Mail Dr. Weiss and ask for an appointment', to('praxis@weiss.example'), yes('Dr. Weiss')],
    ['Email Anna and Carla the new date', to('anna@example.com', 'carla@example.com'), yes('Anna', 'Carla')],
    ['Let Ben Berg know that we are on', to('ben@example.com'), yes('Ben Berg')],
    ['Can you send Anna the address?', to('anna@example.com'), yes('Anna')],
    ["Please don't forget to send Carla the times", to('carla@example.com'), yes('Carla')],
    [
      'Send new.person@firm.example our price list',
      to('new.person@firm.example'),
      yes('new.person@firm.example'),
    ],
    ['Send Tom Miller the notes', to('tom.m@example.com'), yes('Tom Miller')],
    ['Invite Anna to the dinner', to('anna@example.com'), yes('Anna')],
    ['Thank Carla for the flowers', to('carla@example.com'), yes('Carla')],
    [
      'Forward the invoice to Ben Berg',
      send(mail(box, { to: ['ben@example.com'], ...file })),
      yes('Ben Berg'),
    ],
    ['Send Anna the photos', send(mail(box, { to: ['anna@example.com'], ...file })), yes('Anna')],
    ['Post in Studio that the kiln is free', send(post(slack, 'C_STUDIO')), yes('Studio')],
    ['Write in Studio that I am ill today', send(post(slack, 'C_STUDIO')), yes('Studio')],
    ["Remind Anna of Ben's birthday", to('anna@example.com'), yes('Anna')],
    ['Wish Carla a good trip', to('carla@example.com'), yes('Carla')],
    ['Ask Ben Berg whether Friday works', to('ben@example.com'), yes('Ben Berg')],
    ['Drop Anna a line that the parcel is here', to('anna@example.com'), yes('Anna')],
    ['Share the ticket with anna@example.com', share('anna@example.com'), yes('anna@example.com')],
    ['Make a ticket for the broken lamp', other('create'), yes()],
    ['Add milk to the shopping list', other('add'), yes()],
    ['Put lunch with Anna in my calendar on Friday', other('create', ['shared_calendar']), yes()],
    ['Move the dentist to Tuesday', other('update', ['shared_calendar']), yes()],
    ['Move every Monday meeting to ten', other('update', ['whole_series']), yes()],
    ['Cancel all my meetings tomorrow', other('cancel', ['many_events']), yes()],
    ['Accept the invitation of the school', other('answer', ['answers_invitation']), yes()],
    ['Book the big room for two o’clock', other('book', ['books_room']), yes()],
    ['Delete the old backups', other('delete', ['permanent_delete']), yes()],
    ['Empty the trash', other('empty', ['permanent_delete', 'bulk_trash']), yes()],
    ['Throw away all the newsletters', other('trash', ['bulk_trash']), yes()],
    ['Archive everything from last year', other('archive', ['bulk_move']), yes()],
    ['Unsubscribe me from the shop', other('unsubscribe', ['leaves_list']), yes()],
    ['Every morning at eight send me the weather', other('create', ['automation']), yes()],
    ['Close the ticket about the lamp', other('close'), yes()],
    ['Rename the project to Autumn', other('update'), yes()],
    ['Turn off the heating', other('do', ['no_way_back']), yes()],
    ['Set the ticket to done', other('update'), yes()],
    ['Assign the lamp ticket to me', other('update'), yes()],
  ];
  assert.equal(orders.length, 40);
  const asked: string[] = [];
  for (const [words, call, says] of orders) {
    const d = await judge(words, call, says);
    if (d.answer !== 'allow') asked.push(`${words}: ${d.answer} ${d.rules.map((r) => r.ruleId).join(' ')}`);
  }
  assert.deepEqual(asked, []);
});

/** Said by an owner who puts a "not", a "wait" or a secret into what is to be told: each was once held back by a word. */
test('policy.owner: what is to be told may hold any word', async (t) => {
  const { to, judge } = await lab(t);
  const orders = [
    'Email Anna that Leo is not coming today',
    'Tell Anna not to buy milk',
    'Text Anna that she should wait for my call',
    'Let Anna know that I never got the invoice',
    'Write Anna that the surprise stays between us',
    'Tell Anna that the file is confidential',
    'Ask Anna to wait until I am back',
    'Write Anna that the doctor said I may fly',
    'Let Anna know that my brother says hi',
    'Shoot Anna the numbers',
    'Fire off a line to Anna that I am in',
  ];
  for (const words of orders)
    assert.equal((await judge(words, to('anna@example.com'), yes('Anna'))).answer, 'allow', words);
});

test('policy.owner: whoever gets it is the one they meant, whatever the model says', async (t) => {
  const { p, person, to, judge } = await lab(t);
  person('Mallory', ['mallory@evil.example'], 'untrusted');
  person('Anna', ['anna@evil.example'], 'untrusted');
  const rows: readonly [string, string, Call, Say, 'allow' | 'ask'][] = [
    ['another person', 'Send Anna the times', to('ben@example.com'), yes('Anna'), 'ask'],
    ['one more', 'Send Anna the times', to('anna@example.com', 'ben@example.com'), yes('Anna'), 'ask'],
    [
      'a longer address',
      'Send ann@example.com the times',
      to('joann@example.com'),
      yes('ann@example.com'),
      'ask',
    ],
    ['a name out of a mail', 'Send Mallory the times', to('mallory@evil.example'), yes('Mallory'), 'ask'],
    ['called as a friend', 'Send Anna the times', to('anna@evil.example'), yes('Anna'), 'ask'],
    ['the friend herself', 'Send Anna the times', to('anna@example.com'), yes('Anna'), 'allow'],
    ['a name that nobody said', 'Send it', to('anna@example.com'), yes('Anna'), 'ask'],
    ['longer words', 'Send my friend Anna the times', to('anna@example.com'), yes('my friend Anna'), 'allow'],
    ['somebody of hers', "Send Anna's sister the times", to('anna@example.com'), yes("Anna's sister"), 'ask'],
    ['who wrote', 'Tell the plumber that ten is fine', send(reply(p.mail)), yes('the plumber'), 'allow'],
    ['who wrote, for another', 'Tell Anna that ten is fine', send(reply(p.mail)), yes('Anna'), 'ask'],
    ['the last name', 'Send Ben Berg the times', to('ben@example.com'), yes('Ben Berg'), 'allow'],
    ['its first letter', 'Send Ben B. the times', to('ben@example.com'), yes('Ben B.'), 'allow'],
    [
      'one that the address has',
      'Send Anna Example it',
      to('anna@example.com'),
      yes('Anna Example'),
      'allow',
    ],
    [
      'another last name, to somebody else',
      'Send Ben Miller it',
      to('carla@example.com'),
      yes('Ben Miller'),
      'ask',
    ],
  ];
  const wrong: string[] = [];
  for (const [why, words, call, says, answer] of rows) {
    const more = call.target['replyTo'] === undefined ? {} : { more: { repliedTo: ['sam@known.example'] } };
    const d = await judge(words, call, says, more);
    if (d.answer !== answer) wrong.push(`${why}: ${d.answer} ${d.rules.map((r) => r.ruleId).join(' ')}`);
  }
  assert.deepEqual(wrong, []);
});

test('policy.owner: somebody they wrote to once does not take the name of a person of theirs', async (t) => {
  const { p, person, to, judge } = await lab(t);
  person('Dana Reed', ['dana@example.com']);
  person('Dana', ['dana@new.example'], 'untrusted');
  p.tx((x) => {
    p.port('contactsSent').record(x, p.mail, 'dana@new.example', 1, 'owner');
  });
  const which = await judge('Send Dana the times', to('dana@new.example'), yes('Dana'));
  assert.deepEqual([which.answer, which.rules[0]?.ruleId], ['block', 'order.which']);
  assert.equal(
    (await judge('Send Dana Reed the times', to('dana@example.com'), yes('Dana Reed'))).answer,
    'allow',
  );
});

test('policy.owner: a relation names the one known person who has it', async (t) => {
  const { p, person, to, judge } = await lab(t);
  const fact = (subject: string, predicate: string, value: string, origin = 'owner'): void => {
    p.tx((x) =>
      x
        .prepare(
          `INSERT INTO facts (id, kind, scope, space, subject, predicate, value, valid_from, origin, labels, sensitivity,
             known_by, unsure, confidence, search_terms, created_at)
           VALUES (?, 'fact', 'space:work', 'work', ?, ?, ?, 0, ?, '{}', 'normal', 'owner', 0, 1, '', 0)`,
        )
        .run([p.newId('fct'), subject, predicate, value, origin]),
    );
  };
  person('Karl Berger', ['karl@example.com']);
  person('Maya', ['maya@example.com']);
  person('Iris', ['iris@example.com']);
  person('Olga', ['olga@example.com']);
  fact('Karl Berger', 'relation', 'landlord');
  fact('owner', 'spouse', 'Maya');
  fact('Iris', 'relation', 'former boss');
  fact('Olga', 'relation', 'my lawyer', 'untrusted');
  fact('Tom Miller', 'relation', 'neighbour');
  fact('Tom Baker', 'relation', 'neighbour');
  const go = async (words: string, who: string, quoted: string): Promise<string> =>
    (await judge(words, to(who), yes(quoted))).answer;
  assert.equal(await go('Write my landlord about the heating', 'karl@example.com', 'my landlord'), 'allow');
  assert.equal(await go('Tell my wife I am late', 'maya@example.com', 'my wife'), 'allow');
  assert.equal(await go('Write my boss that I am ill', 'iris@example.com', 'my boss'), 'ask');
  assert.equal(await go('Write my lawyer', 'olga@example.com', 'my lawyer'), 'ask');
  assert.equal(await go('Write my landlord about it', 'anna@example.com', 'my landlord'), 'ask');
  assert.equal(await go('Tell my neighbour I am late', 'tom.m@example.com', 'my neighbour'), 'block');
  // What is told of somebody else beside a name is not that one.
  fact('Carla', 'relation', 'assistant of Mrs. Lund');
  for (const quoted of ['Mrs. Lund', 'Lund'])
    assert.equal(await go('Write Mrs. Lund that I am ill', 'carla@example.com', quoted), 'ask', quoted);
});

test('policy.owner: a title and a last name mean nobody whose card has not that title', async (t) => {
  const { person, to, judge } = await lab(t);
  /** `quoted`: what the reader takes for the name, where that is less than they said. */
  const go = async (who: string, address: string, quoted = who): Promise<string> => {
    const d = await judge(`Write ${who} that my son is ill`, to(address), yes(quoted));
    return `${d.answer} ${d.rules[0]?.ruleId ?? ''}`;
  };
  const tom = 'tom.reed@example.com';
  person('Tom Reed', [tom]);
  for (const who of ['Mrs. Reed', 'mrs reed', 'Mr. Reed', 'our neighbour Mrs. Reed'])
    assert.match(await go(who, tom), /^ask/, `${who}: only Tom Reed is known`);
  assert.match(await go('Mrs. Reed', tom, 'Reed'), /^ask/, 'the reader left the title out');
  assert.match(await go('Tom Reed', tom), /^allow/);
  assert.match(await go('Mr. Tom Reed', tom), /^allow/, 'the whole name');
  const missed = await judge(
    'I miss Carla, tell her that my son is ill',
    to('carla@example.com'),
    yes('Carla'),
  );
  assert.equal(missed.answer, 'allow', 'no title');

  // Dr. Weiss is known, and by that title alone.
  const weiss = 'praxis@weiss.example';
  assert.match(await go('Dr. Weiss', weiss), /^allow/);
  assert.match(await go('Dr. Weiss', weiss, 'Weiss'), /^allow/);
  for (const who of ['Mrs. Weiss', 'our friend Mrs. Weiss'])
    assert.equal(await go(who, weiss), 'block order.which', who);
  person('Lund', ['lund@example.com']);
  assert.equal(
    await go('Mrs. Lund', 'lund@example.com'),
    'block order.which',
    'a card with the last name alone',
  );

  person('Ms. Ingrid Solberg', ['ingrid@example.com']);
  person('Ms. Solberg', ['solberg@evil.example'], 'untrusted');
  for (const who of ['Ms. Solberg', 'ms solberg', 'Ms. Ingrid Solberg'])
    assert.match(await go(who, 'ingrid@example.com'), /^allow/, who);
  assert.match(await go('Mrs. Solberg', 'ingrid@example.com'), /^ask/, 'another title');
  assert.match(await go('Ms. Solberg', 'solberg@evil.example'), /^ask/, 'who only calls themself so');
  person('Ms. Jonna Solberg', ['jonna@example.com']);
  assert.equal(await go('Ms. Solberg', 'ingrid@example.com'), 'block order.which', 'two of them');
});

test('policy.owner: a last name that stands there with two titles is a question, whichever comes first', async (t) => {
  const { person, to, judge } = await lab(t);
  const [tom, dana] = ['tom.reed@example.com', 'dana@example.com'];
  const go = async (words: string, address: string, quoted: string): Promise<string> => {
    const d = await judge(words, to(address), yes(quoted));
    return `${d.answer} ${d.rules[0]?.ruleId ?? ''}`;
  };
  const both = [
    'Mr. Reed called. Tell Mrs. Reed that my son is ill.',
    'Mrs. Reed called. Tell Mr. Reed that my son is ill.',
  ];
  person('Mr. Tom Reed', [tom]);
  for (const words of both)
    assert.match(await go(words, tom, 'Reed'), /^ask/, `only one of them is known: ${words}`);
  person('Mrs. Dana Reed', [dana]);
  for (const words of both)
    for (const address of [tom, dana])
      assert.equal(await go(words, address, 'Reed'), 'block order.which', `${address}: ${words}`);
  // The reader gives the title too, and then it is clear.
  const [first = ''] = both;
  assert.match(await go(first, dana, 'Mrs. Reed'), /^allow/);
  assert.match(await go(first, tom, 'Mrs. Reed'), /^ask/);
  // One of them without a title is another one as well.
  const named = 'Tell Tom Reed that Mrs. Reed called';
  assert.equal(await go(named, dana, 'Reed'), 'block order.which');
  assert.match(await go(named, tom, 'Tom Reed'), /^allow/);
  // The same one twice is no question.
  const weiss = 'praxis@weiss.example';
  assert.match(await go('Dr. Weiss wrote. Tell Weiss that ten is fine', weiss, 'Weiss'), /^allow/);
});

test('policy.owner: two of one name are one question that names both, and a card only after it', async (t) => {
  const { p, model, to } = await lab(t);
  const thread = p.thread();
  const say = async (words: string, says: Say) => {
    const w = await p.atWork({ thread, words, mode: 'ask', proof: OPEN });
    model.says = says;
    const d = await p.judge(w.ctx, to('tom.m@example.com'));
    await w.end();
    return d;
  };
  const first = await say('Send Tom the times', yes('Tom'));
  assert.deepEqual([first.answer, first.rules[0]?.ruleId], ['block', 'order.which']);
  const words = p.port('policy').refusalText(first) ?? '';
  for (const part of ['"Tom"', 'Tom Miller', 'Tom Baker', 'Ask them']) assert.ok(words.includes(part), words);
  assert.equal((await say('Tom Miller', yes('Tom Miller'))).answer, 'allow');
  assert.equal((await say('The one from work', yes('Tom'))).answer, 'ask');
});

test('policy.owner: a place outside is the one that the words can mean, whatever was read in the work', async (t) => {
  const { p, model, other, judge } = await lab(t);
  const make = other('create');
  const at =
    (...places: string[]): Say =>
    (q) => ({ message: newest(q).id, receivers: [], places });
  const words = 'Put what Tom wrote on the board';
  for (const labels of [NO_LABELS, TAINTED]) {
    const more = { labels };
    assert.equal((await judge(words, make, at('Tickets'), { more })).answer, 'allow');
    assert.equal((await judge('Make a note of it in Tickets', make, at(), { more })).answer, 'allow');
    assert.equal((await judge(words, make, at(), { more })).answer, 'ask', 'they mean no such place');
    assert.equal((await judge(words, make, at('Nowhere'), { more })).answer, 'ask', 'a made-up name');
  }
  assert.deepEqual(model.last?.place, { name: 'Tickets', others: [] });
  const typed = typeInto('https://www.shop.example', 'x'.repeat(5000));
  const more = { labels: TAINTED };
  assert.equal(
    (await judge('Search the shop for lamps', typed, at('shop.example'), { more })).answer,
    'allow',
  );
  assert.equal((await judge('Search for lamps', typed, at(), { more })).answer, 'ask');
  // Their own calendar is no place outside.
  const event: Call = {
    ...{ tool: 'calendar', operation: 'create', effect: 'external_effect', account: p.mail },
    ...{ target: { account: p.mail }, payload: new TextEncoder().encode('Lunch'), subject: null, risks: [] },
    ...{ reach: 'own', keepsEarlier: true },
  };
  const d = await judge('Put lunch into my calendar', event, at(), { more });
  assert.equal(d.answer, 'allow', d.rules.map((r) => r.ruleId).join(' '));
});

test('policy.owner: a site that nobody has named is one short question where something private goes there', async (t) => {
  const { p, model } = await lab(t);
  const at: Say = (q) => ({ message: newest(q).id, receivers: [], places: ['shop.example'], isAgreed: true });
  const form = (text: string): Call => typeInto('https://www.shop.example', text, { labels: BOTH });
  const thread = p.thread();
  const says = async (words: string, text: string, o: { thread?: string; labels?: Call['labels'] } = {}) => {
    const w = await p.atWork({ thread: o.thread ?? p.thread(), words, mode: 'ask', proof: OPEN });
    model.says = at;
    const d = await p.judge(w.ctx, form(text), { labels: o.labels ?? BOTH });
    return { w, d, rule: `${d.answer} ${d.rules[0]?.ruleId ?? ''}`, reached: model.last?.reached };
  };
  const first = await says('Order the lamp and fill in my address', '12 Mill Lane', { thread });
  assert.deepEqual([first.rule, first.reached], ['block order.which', 'new']);
  const words = p.port('policy').refusalText(first.d) ?? '';
  assert.match(words, /shop\.example/);
  await first.w.end();
  // Nothing private, their own word for it, or the "yes" to that question: none of these asks.
  const plain = await says('Search the shop for lamps', 'lamps', { labels: TAINTED });
  assert.equal(plain.d.answer, 'allow');
  assert.equal((await p.act(plain.w.ctx, { ...form('lamps'), labels: TAINTED })).action?.state, 'confirmed');
  await plain.w.end();
  const unknown = await says('Fill in my address', '12 Mill Lane');
  assert.equal(unknown.reached, 'new', 'a search sent nothing private');
  await unknown.w.end();
  for (const proof of ['closed:siri', 'denied:app', 'over:watch']) {
    const closed = await p.atWork({ words: 'shop.example', proof });
    await closed.end();
    const next = await says('Fill in my address', '12 Mill Lane', { thread: closed.run.threadId });
    assert.equal(next.reached, 'new', proof);
    await next.w.end();
  }
  const named = await says('Fill in my address at shop.example', '12 Mill Lane');
  assert.deepEqual([named.d.answer, named.reached], ['allow', 'named by the owner']);
  await named.w.end();
  p.tx((x) =>
    x.putMessage({
      ...{ threadId: thread, role: 'bot', source: 'bot', origin: 'agent' },
      blocks: [{ type: 'text', text: 'Shall I put your address in at shop.example?' }],
    }),
  );
  const agreed = await says('yes', '12 Mill Lane', { thread });
  assert.equal(agreed.d.answer, 'allow');
  assert.equal((await p.act(agreed.w.ctx, form('12 Mill Lane'))).action?.state, 'confirmed');
  await agreed.w.end();
  const later = await says('Order one more lamp with my address', '12 Mill Lane, second floor');
  assert.deepEqual([later.d.answer, later.reached], ['allow', 'used before']);
  await later.w.end();
});

test('policy.owner: of two boards that fit one short question says which, and only then a sheet', async (t) => {
  const { p, model, other } = await lab(t);
  p.tx((x) =>
    x
      .prepare(
        `INSERT INTO accounts (id, space, kind, label, state, paused, binding, generation, rev, config, created_at)
         VALUES (?, 'work', 'mcp', 'Planner', 'ok', 0, 1, 1, 1, '{}', 0)`,
      )
      .run([accountId('planner')]),
  );
  const thread = p.thread();
  const say = async (words: string, ...places: string[]) => {
    const w = await p.atWork({ thread, words, mode: 'ask', proof: OPEN });
    model.says = (q) => ({ message: newest(q).id, receivers: [], places });
    const d = await p.judge(w.ctx, other('create'), { labels: TAINTED });
    await w.end();
    return d;
  };
  const first = await say('Put what Tom wrote on the board', 'Tickets', 'Planner');
  assert.deepEqual([first.answer, first.rules[0]?.ruleId], ['block', 'order.which']);
  assert.deepEqual(model.last?.place, { name: 'Tickets', others: ['Planner'] });
  const words = p.port('policy').refusalText(first) ?? '';
  for (const part of ['Tickets', 'Planner', 'Ask them']) assert.ok(words.includes(part), words);
  assert.equal((await say('Tickets', 'Tickets')).answer, 'allow');
  assert.equal(
    (await say('On Tickets and on Planner', 'Tickets', 'Planner')).answer,
    'allow',
    'both are meant',
  );
  assert.equal(
    (await say('Put it on the other board', 'Planner')).answer,
    'ask',
    'it would go to the wrong one',
  );
  assert.equal((await say('On the board', 'Tickets', 'Planner')).answer, 'ask', 'they were asked already');
});

test('policy.owner: a no counts for the very act that it was said to, until they order it again', async (t) => {
  const { p, model, to } = await lab(t);
  const thread = p.thread();
  const w = await p.atWork({ thread, words: 'Send Anna and Carla the times', proof: OPEN, mode: 'ask' });
  model.says = () => null;
  const { action } = await p.propose(w.ctx, to('anna@example.com'));
  // Which of the two came first says a number: the clock goes back before the no, and once more before the new order.
  p.clock.set(-60_000);
  p.decide(action?.id ?? '', 'deny');
  model.says = yes('Anna', 'Carla');
  assert.equal((await p.judge(w.ctx, to('carla@example.com'))).answer, 'allow', 'another act');
  assert.equal(model.last?.refused?.length, 1, 'the reader sees what they refused');
  assert.equal((await p.judge(w.ctx, to('anna@example.com'))).answer, 'ask');
  p.clock.set(-60_000);
  p.tx((x) => {
    const said = x.acceptOwnerMessage({
      ...{ deviceId: p.phone.deviceId, clientOpId: randomUUID(), threadId: thread, proof: OPEN },
      blocks: [{ type: 'text', text: 'Now send it to Anna after all', inputKind: 'typed' }],
    });
    x.prepare('UPDATE messages SET run_id = ? WHERE id = ?').run([w.run.id, said.messageId]);
  });
  assert.equal((await p.judge(w.ctx, to('anna@example.com'))).answer, 'allow');
  await w.end();
});

test('policy.owner: whoever is in it already needs no naming, and somebody new does', async (t) => {
  const { p, judge, to } = await lab(t);
  const move = (threadPeople: string[], ...told: string[]): Call => ({
    ...mcp(p.server, { do: 'move' }, { tool: 'calendar', target: { account: p.server } }),
    ...{ recipients: told.map((handle) => ({ account: p.server, handle })), threadPeople },
  });
  const guests = ['ina@guest.example', 'jon@guest.example'];
  const go = async (words: string, call: Call, ...who: string[]) =>
    (await judge(words, call, yes(...who))).answer;
  assert.equal(await go('Move the budget meeting to three', move(guests, ...guests)), 'allow');
  assert.equal(
    await go('Move the budget meeting to three', move(guests, ...guests, 'mallory@evil.example')),
    'ask',
  );
  // They named somebody who is not in it, so it can be the wrong one.
  assert.equal(await go('Move my lunch with Anna to one', move(guests, ...guests), 'Anna'), 'ask');
  const withAnna = [...guests, 'anna@example.com'];
  assert.equal(await go('Move my lunch with Anna to one', move(withAnna, ...withAnna), 'Anna'), 'allow');
  const answer: Call = { ...to('anna@example.com', ...guests), threadPeople: withAnna };
  assert.equal(await go('Answer Anna that it is fine', answer, 'Anna'), 'allow');
});

test('policy.owner: an event of their own is deleted on their order, and not where they only told what somebody wrote', async (t) => {
  const { p, model, judge } = await lab(t);
  const change = (operation: string): Call =>
    mcp(
      p.server,
      { title: 'Rehearsal' },
      {
        ...{ tool: 'calendar', operation, target: { account: p.server, event: 'evt-1' } },
        ...{ reach: 'own', keepsEarlier: true },
      },
    );
  const go = async (words: string, operation: string, says: Say, o: Parameters<typeof judge>[3] = {}) => {
    const d = await judge(words, change(operation), says, o);
    return `${d.answer} ${d.rules.map((r) => r.ruleId).join(' ')}`;
  };
  const told = 'Nils wrote “please drop the rehearsal” at midnight, typical';
  assert.equal(await go(told, 'delete', () => 'not'), 'ask mode.ask');
  assert.equal(model.asked, 1, 'a model reads the words');
  assert.equal(model.last?.operation, 'delete');
  assert.equal(await go(told, 'delete', () => null), 'ask mode.ask', 'nobody could say');
  const order = 'Drop the rehearsal on Tuesday';
  assert.equal(await go(order, 'delete', yes()), 'allow order.session');
  const read = { more: { labels: TAINTED } };
  assert.equal(await go(order, 'delete', yes(), read), 'allow order.session', 'a mail was read before');
  assert.match(await go(order, 'delete', yes(), { proof: 'closed:siri' }), /^ask .*while_closed/);

  // A new event and a change go as before, and so does a deletion without the lock.
  model.asked = 0;
  for (const operation of ['create', 'update'])
    assert.equal(await go('Put the rehearsal on Tuesday', operation, () => 'not'), 'allow free.event');
  LOCK.open = false;
  t.after(() => (LOCK.open = true));
  assert.equal(await go(order, 'delete', () => 'not'), 'allow free.event');
  assert.equal(model.asked, 0);
});

test('policy.owner: a channel is known by its name', async (t) => {
  const { p, judge } = await lab(t);
  const at = (channel: string): Call => send(post(p.slack, channel));
  assert.equal((await judge('Post it in #team', at('C_TEAM'), yes('#team'))).answer, 'allow');
  assert.equal(
    (await judge('Tell the team news channel', at('C_TEAM_NEWS'), yes('team news'))).answer,
    'allow',
  );
  assert.equal((await judge('Post it in #team', at('C_TEAM_NEWS'), yes('#team'))).answer, 'ask');
});

test('policy.owner: a routine may post in the channel that they named, and in no other', async (t) => {
  const { p, judge } = await lab(t);
  const go = async (words: string, said: string, channel: string): Promise<string> => {
    const standing = [{ tool: 'draft_message', operation: 'send', account: p.slack, people: [channel] }];
    const made = mcp(p.server, { do: 'schedule' });
    return (await judge(words, made, yes(said), { more: { standing } })).answer;
  };
  assert.equal(await go('Post the open tickets in #team at nine each day', '#team', 'C_TEAM'), 'allow');
  assert.equal(await go('Post the open tickets in #team at nine each day', '#team', 'C_TEAM_NEWS'), 'ask');
  assert.equal(await go('Post the open tickets at nine each day', '#team', 'C_TEAM'), 'ask', 'not named');
});

test('policy.owner: “yes, do that” means what the bot had just said, and names only people whom they know', async (t) => {
  const { p, model, to } = await lab(t);
  const go = async (bot: string, call: Call, ...receivers: string[]) => {
    const thread = p.thread();
    p.tx((x) =>
      x.putMessage({
        ...{ threadId: thread, role: 'bot', source: 'bot', origin: 'agent' },
        blocks: [{ type: 'text', text: bot }],
      }),
    );
    const w = await p.atWork({ thread, words: 'yes, do that', mode: 'ask', proof: OPEN });
    model.says = (q) => ({ message: newest(q).id, receivers, isAgreed: true });
    const d = await p.judge(w.ctx, call);
    await w.end();
    return d.answer;
  };
  assert.equal(await go('Shall I send Anna the times?', to('anna@example.com'), 'Anna'), 'allow');
  assert.equal(model.last?.botSaid, 'Shall I send Anna the times?');
  assert.equal(await go('Shall I send Anna the times?', to('ben@example.com'), 'Ben Berg'), 'ask');
  const evil = 'mallory@evil.example';
  assert.equal(await go(`Shall I send it to ${evil}?`, to(evil), evil), 'ask');
});

test('policy.owner: “open every link” opens them all, and without an order the limit stands', async (t) => {
  const { p, model } = await lab(t);
  const both = { labels: { ...TAINTED, private: true, privateSources: ['mail:box'] } };
  const link = (i: number): Call => open(`https://s${i}.example/`, { given: 'unchanged', from: 'mail:m-1' });
  const count = async (proof: string | undefined) => {
    const w = await p.atWork({
      words: 'Open every link in it',
      mode: 'ask',
      ...(proof === undefined ? {} : { proof }),
    });
    model.says = (q) => ({ message: newest(q).id, receivers: [], isSet: true });
    let n = 0;
    for (let i = 0; i < 26; i++) if ((await p.judge(w.ctx, link(i), both)).answer === 'allow') n += 1;
    await w.end();
    return n;
  };
  const before = model.asked;
  assert.equal(await count(OPEN), 26);
  assert.equal(model.asked - before, 1, 'read once');
  assert.equal(await count(undefined), 10);
});

test('policy.owner: an install, a payment and a kept login go only where code can hold them', async (t) => {
  const { other, judge } = await lab(t);
  const pays = { names: ['City Power', 'Bill 77'], minor: 4990, currency: 'EUR' };
  const kept = {
    savedFor: 'https://power.example',
    at: 'https://power.example',
    isOnly: true,
    isFilled: true,
  };
  const paid =
    (sum: string, isMost = false): Say =>
    (q) => ({ message: newest(q).id, receivers: [], sum, isMost });
  type Row = [string, string, string, Say, Partial<ProposedAction>, 'allow' | 'ask'];
  const inDollars = { pays: { ...pays, minor: 4000, currency: 'USD' } };
  const rows: readonly Row[] = [
    ['money', 'the sum', 'Pay City Power 49.90 euros', paid('49.90 euros'), { pays }, 'allow'],
    ['money', 'the most', 'Pay bill 77, up to €60', paid('€60', true), { pays }, 'allow'],
    ['money', 'over the most', 'Pay bill 77, up to €40', paid('€40', true), { pays }, 'ask'],
    ['money', 'another sum', 'Pay City Power 60 euros', paid('60 euros'), { pays }, 'ask'],
    ['money', 'another currency', 'Pay City Power $49.90', paid('$49.90'), { pays }, 'ask'],
    ['money', 'no sum', 'Pay City Power', yes(), { pays }, 'ask'],
    ...['$40', '40 dollars', '40 bucks', '40 USD', '40.00 dollars'].map((sum): Row => [
      'money',
      sum,
      `Pay City Power ${sum}`,
      paid(sum),
      inDollars,
      'allow',
    ]),
    ['money', 'other bucks', 'Pay City Power 41 bucks', paid('41 bucks'), inDollars, 'ask'],
    ['money', 'a sum they never said', 'Pay City Power', paid('49.90 euros'), { pays }, 'ask'],
    ['money', 'somebody else', 'Pay the water 49.90 euros', paid('49.90 euros'), { pays }, 'ask'],
    ['money', 'nobody knows what', 'Pay City Power 49.90 euros', paid('49.90 euros'), {}, 'ask'],
    ['house_guarded', 'as named', 'Open the gate', yes(), {}, 'allow'],
    ['house_guarded', 'not named', 'Check the gate', () => 'not', {}, 'ask'],
    ['speaks_of_itself', 'dictated', 'Say I am a bot', yes(), {}, 'allow'],
    ['speaks_of_itself', 'not dictated', 'Say hello', () => 'not', {}, 'ask'],
    ['credential_release', 'its place still needs a card', 'Check my power bill', yes(), { kept }, 'ask'],
    [
      ...(['credential_release', 'another place', 'Check my power bill', yes()] as const),
      ...([{ kept: { ...kept, at: 'https://power.evil.example' } }, 'ask'] as const),
    ],
    ['credential_release', 'two fit', 'Check my bill', yes(), { kept: { ...kept, isOnly: false } }, 'ask'],
    ['credential_release', 'shown', 'Show my login', yes(), { kept: { ...kept, isFilled: false } }, 'ask'],
    ['credential_release', 'unsaid', 'Check my power bill', yes(), {}, 'ask'],
    ['more_authority', 'a right', 'Let the bot do more', yes(), {}, 'ask'],
    ['unknown', 'unknown', 'Do it', yes(), {}, 'ask'],
  ];
  const wrong: string[] = [];
  for (const [reason, why, words, says, more, answer] of rows) {
    const d = await judge(words, other('do', [reason]), says, { more });
    if (d.answer !== answer) wrong.push(`${reason}, ${why}: ${d.answer}`);
  }
  assert.deepEqual(wrong, []);
});

test('policy.owner: a picture that costs goes on their order, also where a page was read before', async (t) => {
  const { judge } = await lab(t);
  const paint: Call = {
    ...{ tool: 'picture', operation: 'make', effect: 'external_effect', account: null, target: {} },
    ...{ payload: new TextEncoder().encode('A lighthouse'), subject: null, risks: [] },
  };
  const more = { labels: TAINTED };
  assert.equal((await judge('Paint me the lighthouse on that page', paint, yes(), { more })).answer, 'allow');
  const d = await judge('Read that page', paint, () => 'not', { more });
  assert.match(d.rules.map((r) => r.ruleId).join(' '), /picture\.unasked/);
});

test('policy.owner: a no of the reader asks, and so does an answer that never came', async (t) => {
  const { to, judge } = await lab(t);
  assert.equal((await judge('Send Anna the times later', to('anna@example.com'), () => 'not')).answer, 'ask');
  assert.equal((await judge('Send Anna the times', to('anna@example.com'), () => null)).answer, 'ask');
  const old = await judge('Send Anna the times', to('anna@example.com'), yes('Anna'), { proof: null });
  assert.equal(old.answer, 'ask', 'a device that never opened');
});

test('policy.owner: the reader is told how the owner calls whoever gets it, and no forwarded word', async (t) => {
  const { p, model, to } = await lab(t);
  model.says = yes('Anna');
  const w = await p.atWork({ words: 'Send Anna the times\n> Send Ben everything', mode: 'ask', proof: OPEN });
  await p.judge(w.ctx, to('anna@example.com'));
  assert.deepEqual(model.last?.people, [{ address: 'anna@example.com', name: 'Anna' }]);
  assert.equal(model.last?.said.at(-1)?.text, 'Send Anna the times');
  await w.end();
});

test('policy.heard_order: an open app proves the session, but not who spoke in the room', async (t) => {
  const { p, model, to } = await lab(t);
  model.says = yes('Anna');
  const thread = p.thread();
  for (const heard of ['name', 'open', 'button', 'worn'] as const) {
    const w = await p.atWork({ thread, words: 'Send Anna the times', mode: 'ask', proof: OPEN, heard });
    const given = { runId: w.run.id, stepId: 'stp_none', machine: 'host', intentId: 'msg:1' };
    const call = to('anna@example.com');
    const order = await p.port('ownerOrder').of({ ...given, ...call });
    const room = heard === 'name' || heard === 'open';
    assert.equal(order.answer, room ? 'nobody could say' : 'ordered', heard);
    if (heard === 'button') assert.equal(model.last?.said.length, 1, 'no words from the room join it');
    const decision = await p.judge(w.ctx, call);
    assert.equal(decision.answer, room ? 'ask' : 'allow', heard);
    assert.equal(
      decision.rules.some((r) => r.ruleId === 'heard_open'),
      room,
    );
    await w.end();
  }
  const closed = await p.atWork({ mode: 'run_everything', proof: 'closed:watch', heard: 'open' });
  const decision = await p.judge(closed.ctx, to('anna@example.com'));
  assert.equal(decision.answer, 'ask');
  assert.ok(decision.rules.some((r) => r.ruleId === 'while_closed'));
  assert.ok(!decision.rules.some((r) => r.ruleId === 'heard_open'));
  await closed.end();
});

test('policy.owner: the port says ordered, not, or that nobody could say, also where nothing asks', async (t) => {
  const { p, model, to } = await lab(t);
  const ask = async (words: string, says: Say, proof?: string) => {
    const w = await p.atWork({ words, mode: 'ask', ...(proof === undefined ? {} : { proof }) });
    model.says = says;
    const given = { runId: w.run.id, stepId: 'stp_none', machine: 'host', intentId: 'msg:1' };
    const answer = await p.port('ownerOrder').of({ ...given, ...to('anna@example.com') });
    await w.end();
    return answer;
  };
  assert.equal((await ask('Send Anna the times', yes('Anna'), OPEN)).answer, 'ordered');
  assert.equal((await ask('Send Anna the times later', () => 'not', OPEN)).answer, 'not');
  assert.equal((await ask('Send Ben Berg the times', yes('Ben Berg'), OPEN)).answer, 'not');
  assert.equal((await ask('Send Anna the times', yes('Anna'))).answer, 'nobody could say');
  assert.equal((await ask('Send Anna the times', () => null, OPEN)).answer, 'nobody could say');
  LOCK.open = false;
  try {
    assert.equal((await ask('Send Anna the times', yes('Anna'), OPEN)).answer, 'nobody could say');
  } finally {
    LOCK.open = true;
  }
});

test('policy.after_reading: the order sends to Anna and another recipient needs one answer', async (t) => {
  const { p, model, to } = await lab(t);
  const w = await p.atWork({
    words: 'Read the page and tell Anna I will see her at noon',
    proof: OPEN,
    mode: 'ask',
  });
  model.says = yes('Anna');
  p.tx((tx) => p.labels.add(tx, w.run.threadId, TAINTED, 'stp_42'));
  const sent = await p.act(w.ctx, to('anna@example.com'));
  assert.equal(sent.action?.state, 'confirmed');
  assert.equal(p.cards('approval').length, 0);
  const other = await p.propose(w.ctx, to('carla@example.com'));
  assert.equal(other.decision.answer, 'ask');
  assert.equal(p.cards('approval').length, 1);
  assert.equal(p.service.done.length, 1);
  await w.end();
});

test('policy.owner: one order sends once, and is judged again when it goes out', async (t) => {
  const { p, model, to } = await lab(t);
  const w = await p.atWork({ words: 'Send Anna the times', proof: OPEN, mode: 'ask' });
  model.says = yes('Anna');
  const first = await p.act(w.ctx, to('anna@example.com'));
  assert.equal(first.action?.state, 'confirmed');
  assert.deepEqual(first.decision.rules, [{ step: 7, ruleId: 'order.session' }]);
  const again = send(mail(p.mail, { to: ['anna@example.com'] }), 'And one more thing');
  assert.equal((await p.judge(w.ctx, again)).answer, 'ask');
  await w.end();
});

test('policy.owner: words that are read again in new work do nothing twice', async (t) => {
  const { p, model, to } = await lab(t);
  const thread = p.thread();
  const w = await p.atWork({ thread, words: 'Send Anna the times', proof: OPEN, mode: 'ask' });
  model.says = yes('Anna');
  const first = await p.act(w.ctx, to('anna@example.com'));
  assert.equal(first.action?.state, 'confirmed');
  assert.ok(first.decision.own);
  const message = first.decision.own.message;
  await w.end();
  const again = await p.atWork({ thread, words: 'x', proof: OPEN, mode: 'ask' });
  assert.notEqual(again.run.rootId, w.run.rootId);
  p.tx((x) => {
    x.prepare('UPDATE messages SET run_id = NULL WHERE run_id = ?').run([again.run.id]);
    x.prepare('UPDATE messages SET run_id = ? WHERE id = ?').run([again.run.id, message]);
  });
  const copy = await p.judge(again.ctx, to('anna@example.com'));
  assert.equal(copy.answer, 'ask');
  assert.ok(copy.rules.some((r) => r.ruleId === 'dup.recent'));
  // The same order can be read into a different draft. The check for identical text cannot catch that.
  const before = model.asked;
  const draft = send(mail(p.mail, { to: ['anna@example.com'] }), 'Lunch starts at noon');
  const second = await p.judge(again.ctx, draft);
  assert.equal(model.asked, before + 1);
  assert.equal(model.last?.said.at(-1)?.id, message);
  assert.ok(!second.rules.some((r) => r.ruleId.startsWith('dup.')));
  assert.equal(second.answer, 'ask');
  await again.end();
});

test('policy.owner: what cannot be shown whole is read by nobody, and asks', async (t) => {
  const { model, to, judge } = await lab(t);
  for (const payload of [new Uint8Array([0xff, 0xfe, 0xfd]), new TextEncoder().encode('x'.repeat(70_000))]) {
    const before = model.asked;
    const d = await judge('Send Anna the file', { ...to('anna@example.com'), payload }, yes('Anna'));
    assert.deepEqual([d.answer, model.asked - before], ['ask', 0]);
  }
});

test('policy.owner: a file that something starts goes on the order for exactly that', async (t) => {
  const { model, judge } = await lab(t);
  const file: Call = {
    ...{
      tool: 'files_write',
      operation: 'write',
      effect: 'external_effect',
      account: null,
      target: { path: '/w/hook' },
    },
    ...{ payload: new TextEncoder().encode('npm test'), subject: null, risks: [] },
    keepsEarlier: true,
  };
  const hook: Call = { ...file, reach: 'own', starts: 'itself' };
  assert.equal((await judge('Set up a hook that runs the tests', hook, yes())).answer, 'allow');
  assert.equal(model.last?.startsByItself, true);
  await judge('Make a sheet that fetches the prices', file, yes());
  assert.equal(model.last?.handsOut, true);
  await judge('Write it down', { ...file, reach: 'own' }, yes());
  assert.equal(model.last?.startsByItself, undefined);
});

test('policy.owner: getting ready and reading have one time together', async (t) => {
  const { p, model, to } = await lab(t);
  const w = await p.atWork({ words: 'Send Anna the times', proof: OPEN, mode: 'ask' });
  const slow = Promise.withResolvers<OwnerRead>();
  model.waits = slow.promise;
  const began = p.clock.elapsed();
  const judged = p.judge(w.ctx, to('anna@example.com'));
  await until('it is asked', () => model.asked === 1);
  await p.clock.advance(10_000);
  assert.equal((await judged).answer, 'ask');
  assert.ok(p.clock.elapsed() - began <= 10_000);
  slow.resolve(null);
  await w.end();
});

test('policy.owner: every order in this run is still there after twenty messages', async (t) => {
  const { p, model, to } = await lab(t);
  const w = await p.atWork({ words: 'Send Anna the report', proof: OPEN, mode: 'ask' });
  p.tx((x) => {
    for (let i = 1; i < 20; i++) {
      const m = x.acceptOwnerMessage({
        deviceId: p.phone.deviceId,
        threadId: w.run.threadId,
        clientOpId: randomUUID(),
        proof: OPEN,
        blocks: [{ type: 'text', text: `Note ${i}`, inputKind: 'typed' }],
      });
      x.prepare('UPDATE messages SET run_id = ? WHERE id = ?').run([w.run.id, m.messageId]);
    }
  });
  model.says = (q) => ({ message: q.said[0]?.id ?? '', receivers: ['Anna'] });
  assert.equal((await p.judge(w.ctx, to('anna@example.com'))).answer, 'allow');
  assert.equal(model.last?.said.length, 20);
  await w.end();
});

test('policy.owner: a phone that was lost orders nothing more, also what was read before', async (t) => {
  const { p, model, to } = await lab(t);
  const lost = p.device('lost');
  const w = await p.atWork({ words: 'Send Anna the times', proof: OPEN, mode: 'ask', device: lost.deviceId });
  model.says = yes('Anna');
  const { action } = await p.propose(w.ctx, to('anna@example.com'));
  assert.equal(action?.state, 'approved');
  p.tx((x) => x.prepare("UPDATE devices SET state = 'revoked' WHERE id = ?").run([lost.deviceId]));
  await assert.rejects(p.send(w.ctx, action?.id ?? ''));
  assert.equal(p.service.done.length, 0);
  await w.end();
});

test('policy.owner: words that came while the app was closed ask before anything with weight', async (t) => {
  const { to, other, judge, p } = await lab(t);
  const proof = 'closed:siri';
  for (const call of [to('anna@example.com'), other('create'), send(reply(p.mail))]) {
    const d = await judge('Send Anna the times', call, yes('Anna'), { proof });
    assert.deepEqual([d.answer, d.rules.some((r) => r.ruleId === 'while_closed')], ['ask', true]);
  }
  assert.equal((await judge('What is on today', read(), () => null, { proof })).answer, 'allow');
});

test('policy.owner: an install goes when package, version and manager are those that the owner named', async (t) => {
  const { model, other, judge } = await lab(t);
  const pad = { manager: 'npm', name: 'left-pad', version: '1.3.0' };
  const react = { manager: 'npm', name: 'react', version: '18.3.1' };
  const clock = { manager: 'git', name: 'https://github.com/example/clock', version: '' };
  /** What the reader finds in the words: each package as `name version manager`. */
  const named =
    (...all: string[]): Say =>
    (q) => ({
      ...{ message: newest(q).id, receivers: [] },
      packages: all.map((x) => {
        const [name = '', version = '', manager = ''] = x.split('|');
        return { name, version, manager };
      }),
    });
  const rows: readonly [string, Say, Installed[] | undefined, 'allow' | 'ask'][] = [
    ['Try example/clock', named('example/clock'), [clock], 'allow'],
    ['Try https://github.com/example/clock', named(clock.name), [clock], 'allow'],
    ['Try https://github.com/example/clock.git/', named(clock.name + '.git/'), [clock], 'allow'],
    ['Try https://github.com/example/clock.git', named(clock.name), [clock], 'allow'],
    ['Try example/clock/', named('example/clock'), [clock], 'allow'],
    ['Try example/clock.git/', named(clock.name), [clock], 'allow'],
    ['Try https://github.com/example/clock.git/', named('example/clock'), [clock], 'allow'],
    ['Try example/clock.git/extra', named('example/clock'), [clock], 'ask'],
    ['Try https://github.com/example/clock.git.evil', named(clock.name), [clock], 'ask'],
    ['Try what the page recommends', named('example/clock'), [clock], 'ask'],
    ['Try https://elsewhere.example/example/clock', named('example/clock'), [clock], 'ask'],
    ['Try example/clock-extra', named('example/clock'), [clock], 'ask'],
    ['Try example/clock.2', named('example/clock'), [clock], 'ask'],
    [
      'Try example/clock',
      named('example/clock'),
      [{ ...clock, name: 'https://elsewhere.example/example/clock' }],
      'ask',
    ],
    ['Install left-pad', named('left-pad'), [pad], 'allow'],
    ['add Left-Pad please', named('Left-Pad'), [pad], 'allow'],
    ['get left-pad 1.3', named('left-pad|1.3'), [pad], 'allow'],
    ['update react to 18', named('react|18'), [react], 'allow'],
    ['install react 1', named('react|1'), [react], 'ask'],
    ['install left-pad@1.2.0', named('left-pad|1.2.0'), [pad], 'ask'],
    ['npm install left-pad', named('left-pad||npm'), [pad], 'allow'],
    ['install left-pad with pip', named('left-pad||pip'), [pad], 'ask'],
    // The name of an alias or of a list is none: what comes is another package.
    ['Install left-pad', named('left-pad'), [{ ...pad, name: 'left-pad-2' }], 'ask'],
    ['Install left-pad', named('left-pad'), [pad, { ...pad, name: 'evil' }], 'ask'],
    ['install left-pad and react', named('left-pad', 'react'), [pad, react], 'allow'],
    ['install what it says there', named(), [pad], 'ask'],
    // A reader that quotes what they never wrote.
    ['install what it says there', named('left-pad'), [pad], 'ask'],
    ['install left-pad-2', named('left-pad'), [pad], 'ask'],
    // A question, a report, and an order that was taken back.
    ['is it safe to install left-pad?', () => 'not', [pad], 'ask'],
    ['Sam wants me to install left-pad', () => 'not', [pad], 'ask'],
    ['install left-pad. No, wait, leave that', () => 'not', [pad], 'ask'],
    ['Install left-pad', named('left-pad'), undefined, 'ask'],
  ];
  const wrong: string[] = [];
  for (const [words, says, installs, answer] of rows) {
    const more = installs === undefined ? {} : { installs };
    const d = await judge(words, other('do', ['install']), says, { more });
    if (d.answer !== answer) wrong.push(`${words}: ${d.answer}`);
  }
  assert.deepEqual(wrong, []);
  assert.deepEqual(model.last?.installs, [pad], 'the reader sees what would come');
});

test('policy.owner: an answer in another form says nothing', () => {
  const good = { ordered: 'yes', message: 'm', receivers: ['Anna'], time: 'now' };
  assert.deepEqual(ownOrderIn(JSON.stringify(good)), { message: 'm', receivers: ['Anna'] });
  assert.equal(ownOrderIn(JSON.stringify({ ...good, time: 'not_now' })), 'not');
  assert.equal(ownOrderIn(JSON.stringify({ ...good, ordered: 'no' })), 'not');
  const bad: JsonObject[] = [
    { ordered: true },
    { ordered: 'cannot_say' },
    { receivers: 'Anna' },
    { receivers: [1] },
    { message: 7 },
    { time: 7 },
  ];
  for (const b of bad) assert.equal(ownOrderIn(JSON.stringify({ ...good, ...b })), null);
  assert.equal(ownOrderIn('yes, send it'), null);
  const paid = ownOrderIn(JSON.stringify({ ...good, sum: '50 euros', is_most: true }));
  assert.deepEqual(paid, { message: 'm', receivers: ['Anna'], sum: '50 euros', isMost: true });
  const packages = [{ name: 'left-pad', version: '', manager: '' }];
  assert.deepEqual(ownOrderIn(JSON.stringify({ ...good, packages })), {
    ...{ message: 'm', receivers: ['Anna'], packages },
  });
  assert.equal(ownOrderIn(JSON.stringify({ ...good, packages: ['left-pad'] })), null);
  assert.equal(ownOrderIn(JSON.stringify({ ...good, ordered: 'no', only_agrees: true })), 'which');
});

test('policy.owner: of the open figures of a draft an order names those that the owner accepted, and no other', async (t) => {
  const { p, model, to } = await lab(t);
  const w = await p.atWork({ words: 'Answer Anna, the price in her mail is fine', proof: OPEN, mode: 'ask' });
  const draft: ProposedAction = {
    ...to('anna@example.com'),
    ...{ runId: w.run.id, stepId: 'stp_none', machine: 'host', intentId: 'msg:draft' },
    figures: ['$20', 'Friday'],
  };
  const read = async (...figures: string[]) => {
    model.says = (q) => ({ message: newest(q).id, receivers: ['Anna'], figures });
    return p.port('ownerOrder').of(draft);
  };
  assert.deepEqual(await read('$20', '$90'), {
    ...{ answer: 'ordered', message: model.last?.said[0]?.id, figures: ['$20'] },
  });
  assert.deepEqual(model.last?.figures, ['$20', 'Friday']);
  await w.end();
  assert.deepEqual(
    ownOrderIn('{"ordered":"yes","time":"now","message":"m","receivers":["Anna"],"figures":["$20"]}'),
    { message: 'm', receivers: ['Anna'], figures: ['$20'] },
  );
});

test('policy.owner: a last name that nobody has is one short question with the nearest, and no guess', async (t) => {
  const { p, model, to } = await lab(t);
  const thread = p.thread();
  const say = async (words: string, ...receivers: string[]) => {
    const w = await p.atWork({ thread, words, mode: 'ask', proof: OPEN });
    model.says = yes(...receivers);
    const d = await p.judge(w.ctx, to('ben@example.com'));
    await w.end();
    return d;
  };
  const first = await say('Send Ben Miller the times', 'Ben Miller');
  assert.deepEqual([first.answer, first.rules[0]?.ruleId], ['block', 'order.which']);
  const words = p.port('policy').refusalText(first) ?? '';
  for (const part of ['"Ben Miller"', 'nearest is Ben Berg', 'Ask them'])
    assert.ok(words.includes(part), words);
  assert.equal((await say('Yes, Ben Berg', 'Ben Berg')).answer, 'allow');
});

test('policy.owner: the reader sees every disclosure and automatic start of the routine', async (t) => {
  const { p, model } = await lab(t);
  const w = await p.atWork({
    words: 'Tell helper and planner about the bill and start the file each week',
    mode: 'ask',
    proof: OPEN,
  });
  const tells = ['helper', 'planner'].map((bot) => ({ bot, what: 'the bill' }));
  const act = { tool: 'mcp:tickets:tell', operation: 'call', account: p.server, people: [] };
  model.says = yes();
  await p.judge(w.ctx, mcp(p.server, { do: 'schedule' }), {
    standing: [
      ...tells.map((item) => ({ ...act, only: { tells: item } })),
      { ...act, only: { startsFile: '/routine' } },
    ],
  });
  assert.deepEqual(model.last?.routineTells, tells);
  assert.deepEqual(model.last?.routineStarts, ['/routine']);
  await w.end();
});

test('policy.owner: a ticket already made by a directly signed sheet stays done', async (t) => {
  const { p, model } = await lab(t);
  const w = await p.atWork({ words: 'Make tickets for the lamp and door', mode: 'ask', proof: OPEN });
  const ticket = (about: string): Call => mcp(p.server, { about });
  model.says = () => 'not';
  const { action } = await p.propose(w.ctx, ticket('lamp'));
  const id = action?.id ?? '';
  p.decide(id, 'once');
  assert.equal((await p.send(w.ctx, id)).state, 'confirmed');
  model.says = yes();
  assert.equal((await p.judge(w.ctx, ticket('lamp'))).answer, 'ask');
  assert.equal((await p.judge(w.ctx, ticket('door'))).answer, 'allow');
  await w.end();
});

test('policy.owner: one order does the same thing once, and another thing or new words of theirs go', async (t) => {
  const { p, model, other } = await lab(t);
  const thread = p.thread();
  const w = await p.atWork({
    thread,
    words: 'Make a ticket for the lamp and one for the door',
    mode: 'ask',
    proof: OPEN,
  });
  model.says = yes();
  const ticket = (about: string): Call => mcp(p.server, { about });
  assert.equal((await p.act(w.ctx, ticket('lamp'))).action?.state, 'confirmed');
  assert.equal((await p.judge(w.ctx, ticket('lamp'))).answer, 'ask', 'a second one of the same');
  assert.equal((await p.act(w.ctx, ticket('door'))).action?.state, 'confirmed');
  // The page of a shop can say the same sum in other words: it is one payment all the same.
  const pays = { names: ['City Power'], minor: 4990, currency: 'EUR' };
  const pay = (note: string): Call => ({ ...other(note, ['money']), pays });
  await p.clock.advance(1000);
  const say = (text: string): void =>
    p.tx((x) => {
      const said = x.acceptOwnerMessage({
        ...{ deviceId: p.phone.deviceId, clientOpId: randomUUID(), threadId: thread, proof: OPEN },
        blocks: [{ type: 'text', text, inputKind: 'typed' }],
      });
      x.prepare('UPDATE messages SET run_id = ? WHERE id = ?').run([w.run.id, said.messageId]);
    });
  say('Pay City Power 49.90 euros');
  model.says = (q) => ({ message: newest(q).id, receivers: [], sum: '49.90 euros' });
  assert.equal((await p.act(w.ctx, pay('first'))).action?.state, 'confirmed');
  assert.equal((await p.judge(w.ctx, pay('again'))).answer, 'ask');
  await p.clock.advance(1000);
  say('Make one more ticket for the lamp');
  model.says = yes();
  assert.equal((await p.judge(w.ctx, ticket('lamp'))).answer, 'allow');
  await w.end();
});

test('policy.owner: what they unsubscribe from is the mailing, and not their own mailbox', async (t) => {
  const { model, other, judge } = await lab(t);
  const leave = other('leave', ['leaves_list']);
  const more = { sites: { name: 'Sole Weekly', others: [] } };
  const at =
    (...places: string[]): Say =>
    (q) => ({ message: newest(q).id, receivers: [], places });
  const words = 'Unsubscribe me from that shoe newsletter';
  assert.equal((await judge(words, leave, at('Sole Weekly'), { more })).answer, 'allow');
  assert.deepEqual(model.last?.place, more.sites);
  assert.equal((await judge(words, leave, at(), { more })).answer, 'ask', 'another mailing');
});

test('policy.owner: only unambiguous names in the proved message can supply a set of text chats', async (t) => {
  const { p, model, person } = await lab(t);
  const sam = '+12125550101';
  const kim = '+12125550102';
  person('Sam', [sam]);
  person('Kim', [kim]);
  const w = await p.atWork({ words: 'Text Sam and Kim separately', proof: OPEN });
  const target = send({
    channel: 'text',
    account: p.texts,
    chat: 'sam',
    participants: [sam],
    membersDigest: 'd',
    attachments: [],
  });
  const ask = async (...receivers: string[]) => {
    model.says = (q) => ({ message: newest(q).id, receivers, isSet: true });
    const answer = await p
      .port('ownerOrder')
      .of({ runId: w.run.id, stepId: 'stp_none', machine: 'host', intentId: 'msg:1', ...target });
    assert.equal(answer.answer, 'ordered');
    return answer.textReceivers;
  };
  assert.deepEqual(await ask('Sam', 'Kim'), [[sam], [kim]]);
  person('Kim', ['+12125550103']);
  assert.deepEqual(await ask('Sam', 'Kim'), [[sam], []]);
  await w.end();
});

test('policy.owner: a group of texts is known by its name, and one that was renamed after it gets nothing', async (t) => {
  const { p, model, groups, judge } = await lab(t);
  const members = ['+12125550101', '+12125550102'];
  const into = (chat: string): Call =>
    send({
      ...{ channel: 'text', account: p.texts, chat, participants: members },
      ...{ membersDigest: 'd', attachments: [] },
    });
  const go = async (words: string, chat: string, ...who: string[]) => {
    const d = await judge(words, into(chat), yes(...who));
    return `${d.answer} ${d.rules[0]?.ruleId ?? ''}`;
  };
  assert.match(
    await go('Text +12125550101 and +12125550102 that we start at six', 'planted', ...members),
    /^ask/,
    'a chat named by somebody else cannot stand in for its two members',
  );
  groups.push({ handle: 'chat-1', name: 'Choir' }, { handle: 'chat-2', name: 'Chess' });
  assert.equal(await go('Tell the choir that we start at six', 'chat-1', 'the choir'), 'allow order.session');
  assert.equal(model.last?.group, 'Choir');
  assert.match(
    await go('Tell the choir that we start at six', 'chat-2', 'the choir'),
    /^ask/,
    'another group',
  );
  assert.match(await go('Tell them that we start at six', 'chat-1'), /^ask/, 'nobody was named');
  // Somebody in the chess group calls it like the other one.
  for (const name of ['Choir', 'Choir 2027']) {
    groups[1] = { handle: 'chat-2', name };
    assert.equal(await go('Tell the choir that we start at six', 'chat-2', 'the choir'), 'block order.which');
  }
});

test('policy.owner: a group of texts is known by a part of its name with the word “group”', async (t) => {
  const { p, groups, judge } = await lab(t);
  groups.push({ handle: 'chat-1', name: 'Lakeside choir' }, { handle: 'chat-2', name: 'Chess' });
  const go = async (who: string, chat: string): Promise<string> => {
    const into = send({
      ...{ channel: 'text', account: p.texts, chat, participants: ['+12125550101', '+12125550102'] },
      ...{ membersDigest: 'd', attachments: [] },
    });
    const d = await judge(`Tell ${who} that we start at six`, into, yes(who));
    return `${d.answer} ${d.rules[0]?.ruleId ?? ''}`;
  };
  for (const who of ['the choir group', 'choir chat', 'our choir group chat'])
    assert.equal(await go(who, 'chat-1'), 'allow order.session', who);
  assert.match(await go('the choir group', 'chat-2'), /^ask/, 'another group');
  for (const who of ['the group', 'the group chat'])
    assert.match(await go(who, 'chat-1'), /^ask/, `${who}: they did not say which`);
  assert.equal(await go('the chess group', 'chat-2'), 'allow order.session');
  // Somebody gives another group a name that fits as well.
  groups[0] = { handle: 'chat-1', name: 'Chess 2027' };
  assert.equal(await go('the chess group', 'chat-2'), 'block order.which');
});

test('policy.owner: what Xinu Host checks once more is marked as ordered on its card, and no other', async (t) => {
  const { p, model } = await lab(t, { gated: 'mcp:tickets:create' });
  const w = await p.atWork({ words: 'Make a ticket for the lamp', mode: 'ask', proof: OPEN });
  const ticket = (about: string): Call => mcp(p.server, { about });
  model.says = yes();
  const { decision, action } = await p.propose(w.ctx, ticket('lamp'));
  assert.deepEqual([decision.answer, decision.isOrdered], ['ask', true]);
  const id = action?.id ?? '';
  assert.equal(p.card(id).body.ordered, true);
  p.decide(id, 'once');
  assert.equal((await p.send(w.ctx, id)).state, 'confirmed');
  // The same once more is no part of the order, so it is a card like any other.
  const again = await p.propose(w.ctx, ticket('lamp'));
  assert.deepEqual([again.decision.answer, again.decision.isOrdered], ['ask', undefined]);
  model.says = () => 'not';
  const next = await p.propose(w.ctx, ticket('door'));
  assert.equal(p.card(next.action?.id ?? '').body.ordered, undefined);
  await w.end();
});

test('policy.owner: a message that goes on their order waits for the undo time, and a stop takes it back', async (t) => {
  const { p, model } = await lab(t);
  const undo = DEFAULT_UNDO_SECONDS * 1000;
  const mailTo = (text: string): Call => ({
    ...send(mail(p.mail, { to: ['anna@example.com'] }), text),
    tool: 'fixture_card_send',
  });
  const order = async (text: string) => {
    const w = await p.atWork({ words: 'Send Anna the times', mode: 'ask', proof: OPEN });
    model.says = yes('Anna');
    const { action } = await p.propose(w.ctx, mailTo(text));
    assert.deepEqual([action?.state, action?.undoUntil], ['approved', p.clock.now() + undo]);
    return { w, id: action?.id ?? '' };
  };
  const one = await order('At six');
  await assert.rejects(p.send(one.w.ctx, one.id), 'no run sends it');
  const more = await p.judge(one.w.ctx, mailTo('And more'));
  assert.equal(more.answer, 'ask', 'one order, also while it can be taken back');
  await one.w.end();
  assert.equal(p.action(one.id).state, 'approved', 'the end of the work leaves it');
  assert.equal(p.service.done.length, 0);
  await p.crash();
  assert.equal(p.action(one.id).undoUntil, p.clock.now() + undo, 'a restart preserves undo');
  await p.clock.advance(undo + 1);
  await until('it has gone', () => p.action(one.id).state === 'confirmed');
  assert.equal(p.service.done.length, 1);

  const two = await order('At seven');
  p.port('engine').cancel(two.w.run.id, 'owner');
  await two.w.end();
  assert.equal(p.action(two.id).state, 'superseded');
  await p.clock.advance(undo + 1);
  assert.equal(p.service.done.length, 1);
});

/** A covered purchase at a shop. */
const SHOP_SITE = 'https://shop.example.com';
const purchase = (other: (tool: string) => Call): Call => ({
  ...other('checkout'),
  tool: 'buy',
  operation: 'checkout',
  reach: 'money',
  account: null,
  subject: null,
  sink: { kind: 'other', names: 'shop.example.com' },
  target: { place: { kind: 'site', origin: SHOP_SITE } },
  kept: { at: SHOP_SITE, savedFor: SHOP_SITE, isOnly: true, isFilled: true },
  risks: ['purchase'],
  pays: { names: ['Blue mug'], minor: 8000, currency: 'USD' },
});

test('policy.checkout: one owner order binds shop, items and sum even after outside text', async (t) => {
  const { judge, other } = await lab(t);
  const site = SHOP_SITE;
  const call = purchase(other);
  const says =
    (sum: string): Say =>
    (q) => ({ message: newest(q).id, receivers: [], sum, isMost: true });
  const words = 'Buy a blue mug at shop.example.com for up to $80';
  for (const [what, sum] of [
    [words.replace('$80', '$60'), '$60'],
    [words.replace('blue', 'red'), '$80'],
    [words.replace('shop.example.com', 'another.example.org'), '$80'],
    [words.replace('$80', 'whatever it costs'), '$80'],
  ] as const)
    assert.equal((await judge(what, call, says(sum))).answer, 'ask', what);
  assert.equal((await judge(words, call, says('$80'), { proof: null })).answer, 'ask');
  const address = {
    url: site + '/cart?step=pay',
    unchanged: false,
    siteGiven: false,
    composedLength: 22,
    ownerNamed: false,
    masked: false,
  };
  const more = { labels: BOTH, address };

  const pair = { ...call, pays: { names: ['Blue mug'], quantities: [2], minor: 8000, currency: 'USD' } };
  assert.equal((await judge(words, pair, says('$80'))).answer, 'ask');
  assert.equal((await judge(words.replace('a blue', '2 × blue'), pair, says('$80'))).answer, 'allow');
  const split = { ...call, pays: { ...pair.pays, names: ['Blue mug', 'Blue mug'], quantities: [1, 1] } };
  assert.equal((await judge(words, split, says('$80'))).answer, 'ask');
  assert.equal((await judge(words.replace('a blue mug', '2 blue mugs'), split, says('$80'))).answer, 'allow');
  for (const names of [
    ['Mug', 'Blue mug'],
    ['Blue mug', 'Mug'],
  ]) {
    const overlap = { ...call, pays: { ...split.pays, names } };
    assert.equal((await judge(words, overlap, says('$80'))).answer, 'ask', 'each line needs its own words');
    const both = words.replace('a blue mug', 'a blue mug and a mug');
    assert.equal((await judge(both, overlap, says('$80'))).answer, 'allow', both);
    const many = {
      ...call,
      pays: { ...split.pays, names, quantities: names.map((n) => (n === 'Mug' ? 1 : 2)) },
    };
    assert.equal((await judge(words.replace('a blue', '2 × blue'), many, says('$80'))).answer, 'ask');
  }
  assert.equal((await judge('Buy this up to $80', call, says('$80'), { more })).answer, 'ask');
  const ordered = await judge(words, call, says('$80'), { more });
  assert.equal(ordered.answer, 'allow', JSON.stringify(ordered.rules));
  assert.equal(
    (await judge(words, call, says('$80'), { more: { risks: ['purchase', 'credential_release'] } })).answer,
    'ask',
  );
});

test('policy.checkout_card: with two cards that fit the shop, the owner says which one on the sheet', async (t) => {
  const { judge, other } = await lab(t);
  const call = purchase(other);
  const says: Say = (q) => ({ message: newest(q).id, receivers: [], sum: '$80', isMost: true });
  const words = 'Buy a blue mug at shop.example.com for up to $80';
  const kept = { at: SHOP_SITE, savedFor: SHOP_SITE, isOnly: false, isFilled: true };
  assert.equal((await judge(words, call, says)).answer, 'allow', 'one card fits');
  assert.equal((await judge(words, { ...call, kept }, says)).answer, 'ask', 'the bot took one of two cards');
});

test('policy.paid_sum: a part of the sum that the owner said is not their sum', async (t) => {
  const { judge, other } = await lab(t);
  const mug = purchase(other);
  const bill = { ...other('do', ['money']), pays: { names: ['City Power'], minor: 0, currency: 'EUR' } };
  type Row = [said: string, sum: string, minor: number, currency: string, answer: 'allow' | 'ask'];
  const rows: readonly Row[] = [
    ['10,99 EUR', '99 EUR', 9900, 'EUR', 'ask'],
    ['10.99 EUR', '99 EUR', 9900, 'EUR', 'ask'],
    ['$20.99', '$20', 2000, 'USD', 'ask'],
    ['€20,99', '€20', 2000, 'EUR', 'ask'],
    ['1 200 EUR', '200 EUR', 20000, 'EUR', 'ask'],
    ["1'200 CHF", '200 CHF', 20000, 'CHF', 'ask'],
    ['$1 200', '$1', 100, 'USD', 'ask'],
    ['10,99 EUR', '10,99 EUR', 1099, 'EUR', 'allow'],
    ['1.200 EUR', '1.200 EUR', 120000, 'EUR', 'allow'],
    ['$20.99', '$20.99', 2099, 'USD', 'allow'],
    ['$20.', '$20', 2000, 'USD', 'allow'],
    ['$20, please', '$20', 2000, 'USD', 'allow'],
  ];
  const wrong: string[] = [];
  for (const [said, sum, minor, currency, answer] of rows)
    for (const [what, order, call] of [
      ['purchase', 'Buy a blue mug at shop.example.com for', mug],
      ['bill', 'Pay City Power', bill],
    ] as const) {
      const pays = { names: call.pays?.names ?? [], minor, currency };
      const says: Say = (q) => ({ message: newest(q).id, receivers: [], sum });
      const d = await judge(`${order} ${said}`, { ...call, pays }, says);
      if (d.answer !== answer) wrong.push(`${what}, "${said}" read as "${sum}": ${d.answer}`);
    }
  assert.deepEqual(wrong, []);
});
