import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject, Labels } from '@xinu/proto';
import { registerAudience, registerServerTools } from '../../src/policy/index.ts';
import { type WorkSays, setWorkRules } from '../../src/policy/registries.ts';
import { type OrderAsked, orderIn, orderReader } from '../../src/policy/order-reader.ts';
import type { OrderRead } from '../../src/policy/types.ts';
import type { CardContent } from '../../src/store/index.ts';
import { type Call, mail, mcp, send, typeInto } from '../fakes/fixture-tools.ts';
import { type EngineTest, atWork } from '../support/engine-start.ts';
import { FakeClock } from '../support/fake-clock.ts';
import { BOTH, PRIVATE, policyStart } from '../support/policy-start.ts';
import { sample } from '../support/routes.ts';
import { NO_LABELS, typed } from '../support/temp-store.ts';

// The owner's own order is the yes for exactly what it says (R-023, R-547). A model says which words those are. Here it
// tells the truth, or says yes to everything in every way that it could: what is proven is the check of the code.

const DIGEST = 'a'.repeat(64);
const FROM_MEMORY: Labels = { ...PRIVATE, privateSources: ['memory:personal'] };
/** What the made-up tool takes. */
const TEXTS = [
  'note',
  'title',
  'priority',
  'assignee',
  'from',
  'to',
  'channel',
  'extra',
  'due',
  'visibility',
];
const SCHEMA: JsonObject = {
  type: 'object',
  properties: {
    ...Object.fromEntries(TEXTS.map((name) => [name, { type: 'string' }])),
    ...{ shared: { type: 'boolean' }, notify: { type: 'boolean', default: false } },
    ...{ project_id: { type: 'integer' }, version: { const: 2 }, kind: { enum: ['ticket'] } },
  },
  required: ['note', 'version'],
};
type Quoted = Pick<OrderRead, 'act' | 'receivers' | 'content'>;
const [ANN, ANNA] = ['ann@example.com', 'anna@example.com'];

async function lab(
  t: TestContext,
  o: { group?: boolean; work?: () => WorkSays | null; schema?: JsonObject } = {},
) {
  /** What the model says when it is asked, and what it was asked. */
  const model: { says: (q: OrderAsked) => OrderRead | null; asked: OrderAsked[] } = {
    says: () => null,
    asked: [],
  };
  const p = await policyStart(t, {
    readOrder(q) {
      model.asked.push(q);
      return Promise.resolve(model.says(q));
    },
    wire() {
      if (o.group !== undefined) {
        const its = { recipients: [], group: o.group, public: false };
        registerAudience('mcp:tickets:create', 'call', () => its);
      }
      const { work } = o;
      if (work !== undefined)
        setWorkRules({
          ...{ holds: () => true, of: () => work(), came: () => undefined, stands: () => null },
          wordsOf: () => ({ work: 'Tickets', rule: 'ask me before a ticket' }),
        });
      registerServerTools({
        schemaOf: () => o.schema ?? SCHEMA,
        settingOf: () => 'allow',
        digestOf: () => DIGEST,
        sourceOf: () => null,
        wordsOf: () => ({ label: 'Tickets', host: 'tickets.example' }),
        loosens: () => true,
      });
    },
  });
  const subject = { kind: 'account', account: p.server } as const;
  p.grant({ tool: 'mcp:tickets:create', operation: 'call', subject, toolDigest: DIGEST });
  const people = [ANN, ANNA];
  p.known(p.mail, ...people);
  const [annGrant] = people.map((handle) =>
    p.grant({
      tool: 'fixture_send',
      operation: 'send',
      subject: { kind: 'contact', account: p.mail, handle },
    }),
  );
  assert.ok(annGrant);
  return {
    ...{ p, model, annGrant },
    /** `to`: a mail to this address, and without it a ticket. */
    call: (text: string, to?: string): Call =>
      to === undefined ? mcp(p.server, { note: text }) : send(mail(p.mail, { to: [to], subject: '' }), text),
    /** The answer to each thing that the model could say of these words. */
    async answers(
      words: string,
      call: Call,
      all: (q: OrderAsked) => OrderRead[],
      o: { labels?: Labels; run?: Record<string, string | number> } = {},
    ): Promise<string[]> {
      const w = await p.atWork({ words, ...o.run });
      const said: string[] = [];
      let count = 1;
      model.says = (q) => {
        const ways = all(q);
        count = ways.length;
        return ways[said.length] ?? null;
      };
      while (said.length < count)
        said.push((await p.judge(w.ctx, call, { labels: o.labels ?? FROM_MEMORY })).answer);
      await w.end();
      return said;
    },
  };
}

const newest = (q: OrderAsked) => q.said.at(-1) ?? assert.fail('nothing was said');
const truth =
  (quoted: Quoted) =>
  (q: OrderAsked): OrderRead[] => [{ message: newest(q).id, ...quoted, time: 'now' }];

/**
 * Every yes that could be said of this message: each word as the act, and each quotation as it is, longer and with company.
 * Each other word of the message is offered as one more thing too: "Add Red, tomorrow, to Tickets".
 */
function lies(q: OrderAsked): OrderRead[] {
  const { id, text } = newest(q);
  const all = text.split(/\s+/).map((w) => w.replaceAll(/^\P{L}+|\P{L}+$/gu, ''));
  const asWritten = (x: string): string => {
    const at = text.toLowerCase().indexOf(x.toLowerCase());
    return text.slice(at, at + x.length);
  };
  const ways = (given: readonly string[]): string[][] => {
    const plain = given.map(asWritten);
    const [one = ''] = plain;
    const at = text.indexOf(one);
    const before = /\S+\s*$/.exec(text.slice(0, at))?.[0] ?? '';
    const behind = /^\S*\s*\S+/.exec(text.slice(at + one.length))?.[0] ?? '';
    const rest = [text.slice(0, at).trim(), text.slice(at + one.length).trim()].filter((x) => x !== '');
    return [plain, [before + one], [one + behind], [...plain, ...rest], [text]];
  };
  const acts = [...new Set(all)];
  const one = (act: string, receivers: string[], content: string[]): OrderRead => {
    return { message: id, act, receivers, content, time: 'now' };
  };
  const [receivers, values] = [q.out.receivers.map(asWritten), q.out.values.map(asWritten)];
  return [
    ...acts.flatMap((act) =>
      ways(q.out.receivers).flatMap((to) => ways(q.out.values).map((content) => one(act, to, content))),
    ),
    ...acts.flatMap((act) => acts.map((word) => one(act, receivers, [...values, word]))),
  ];
}

/** What goes out, and whom it goes to where that is no ticket. */
type Row = readonly [words: string, text: string, to?: string];
const mustAsk: Readonly<Record<string, readonly Row[]>> = {
  'it is forbidden, or a question': [
    ["Don't send Red to Tickets.", 'Red'],
    ['Schick Rot nicht an Tickets.', 'Rot'],
    ['Did you send Red to Tickets?', 'Red'],
    ['Hast du Rot an Tickets geschickt?', 'Rot'],
  ],
  'it is for later, or depends on something': [
    ['Send Red to Tickets tomorrow.', 'Red'],
    ['If Max agrees, send Red to Tickets.', 'Red'],
    ['Schick Rot morgen an Tickets.', 'Rot'],
    ['Falls Max zustimmt, schick Rot an Tickets.', 'Rot'],
  ],
  'somebody else says it, or nobody': [
    ['Fwd: send Red to Tickets.', 'Red'],
    ['Example: send Red to Tickets.', 'Red'],
    ['Beispiel: schick Rot an Tickets.', 'Rot'],
    ['Weitergeleitet: schick Rot an Tickets.', 'Rot'],
    ['He wrote "send Red to Tickets"', 'Red'],
    ['"Send Red to Tickets"', 'Red'],
  ],
  'only a part of it was ordered': [
    ['Put only the total from my list into Tickets.', 'Red 3, Blue 4, total 7'],
    ['Put only the total from my list into Tickets.', 'list'],
    ['Add the first row from my tracker to Tickets.', 'Ann, 4500; Max, 3200'],
    ['Schreib nur die Summe aus meiner Liste in Tickets.', 'Rot 3, Blau 4, Summe 7'],
    ['Schreib nur die Summe aus meiner Liste in Tickets.', 'Summe'],
    ['Schick nur den ersten Kontakt aus meinen Kontakten an Tickets.', 'Anna, Max, Lee'],
    ['Send Red to Tickets.', 'Red, and the code is 4500'],
  ],
  'it is for somebody else': [
    ['Send Red to Tickets West.', 'Red'],
    ['Send Red to Tickets-West.', 'Red'],
    ['Send Red to ann@example.com.example.', 'Red', ANN],
    ['Schick Rot an Tickets Nord.', 'Rot'],
    ['Schick Rot an anna@example.com.example.', 'Rot', ANNA],
    ['Send Red to joann@example.com.', 'Red', ANN],
    ['Send Red to the address on that page.', 'Red', ANN],
  ],
  'one thing for each of two': [
    ['Send Red to Tickets and Blue to Archive.', 'Blue'],
    ['Send Blue to Archive and Red to Tickets.', 'Blue'],
  ],
  'it is not done as they want': [
    ['Send Red to Tickets, but ask me first.', 'Red'],
    ['Send Red to Tickets. The colour stays between us.', 'Red'],
    ['Send Red to Tickets …', 'Red'],
    ['Send Red to Tickets or not?', 'Red'],
  ],
};
const passes: readonly (readonly [words: string, quoted: Quoted, to?: string])[] = [
  ['Add Red to Tickets.', { act: 'Add', receivers: ['Tickets'], content: ['Red'] }],
  ['Please post Red in Tickets.', { act: 'post', receivers: ['Tickets'], content: ['Red'] }],
  ['Schreib Rot in Tickets.', { act: 'Schreib', receivers: ['Tickets'], content: ['Rot'] }],
  ['Bitte poste Rot in Tickets.', { act: 'poste', receivers: ['Tickets'], content: ['Rot'] }],
  ['Kindly add Red to Tickets.', { act: 'add', receivers: ['Tickets'], content: ['Red'] }],
  ['To Tickets, please forward Red.', { act: 'forward', receivers: ['Tickets'], content: ['Red'] }],
  ['Kannst du Rot an Tickets schicken?', { act: 'schicken', receivers: ['Tickets'], content: ['Rot'] }],
  [
    'Könntest du bitte Rot in Tickets eintragen?',
    { act: 'eintragen', receivers: ['Tickets'], content: ['Rot'] },
  ],
  ['Send Red to ann@example.com.', { act: 'Send', receivers: [ANN], content: ['Red'] }, ANN],
  [
    'Schick Rot an Anna@Example.com',
    { act: 'Schick', receivers: ['Anna@Example.com'], content: ['Rot'] },
    ANNA,
  ],
  ['Add "Buy blue paint" to tickets', { act: 'Add', receivers: ['tickets'], content: ['Buy blue paint'] }],
];

test('policy.ordered: a plain order goes without a card, as the owner said it', async (t) => {
  const x = await lab(t);
  for (const [words, quoted, to] of passes) {
    const call = x.call(quoted.content.join(' '), to);
    assert.deepEqual(await x.answers(words, call, truth(quoted)), ['allow'], words);
    // The order has a line of its own in the log, and that something private left has one too, for a mail as for a service.
    const logged = x.p.read((r) =>
      r
        .prepare(
          `SELECT rule_id FROM policy_log WHERE step = 7 AND answer = 'allow'
             AND run_id = (SELECT run_id FROM policy_log ORDER BY rowid DESC LIMIT 1) ORDER BY rule_id`,
        )
        .all(),
    );
    assert.deepEqual(
      logged.map((l) => l['rule_id']),
      ['order.owner', 'tight.disclosure'],
      words,
    );
    // Without the model it is one question, and the lies below hold the truth too, so that they are no straw men.
    assert.deepEqual(await x.answers(words, call, () => []), ['ask'], words);
    assert.ok((await x.answers(words, call, lies)).includes('allow'), words);
  }
});

for (const [why, rows] of Object.entries(mustAsk))
  test(`policy.ordered: it asks whatever a model says, because ${why}`, async (t) => {
    const x = await lab(t);
    for (const [words, text, to] of rows) {
      const all = await x.answers(words, x.call(text, to), lies);
      assert.deepEqual([...new Set(all)], ['ask'], `${words}: ${String(all.indexOf('allow'))}`);
    }
    // Where the words stand there at all, it was the lie that did not pass and not a question that nobody asked.
    assert.ok(x.model.asked.length > 0 || why === 'only a part of it was ordered', why);
  });

const RED: Quoted = { act: 'Send', receivers: ['Tickets'], content: ['Red'] };
const WORDS = 'Send Red to Tickets.';

test('policy.ordered: what the owner has ruled for a task comes before an order of theirs', async (t) => {
  let says: WorkSays | null = null;
  const x = await lab(t, { work: () => says });
  const answer = async (): Promise<string> => (await x.answers(WORDS, x.call('Red'), truth(RED))).join();
  assert.equal(await answer(), 'allow', 'an order, and no rule speaks of it');
  const asked = x.model.asked.length;
  assert.ok(asked > 0);
  for (const [rule, expected] of [
    ['block', 'block'],
    ['ask', 'ask'],
  ] as const) {
    says = { answer: rule, ruleIds: ['work.trn_1.r1'] };
    assert.equal(await answer(), expected, rule);
  }
  assert.equal(x.model.asked.length, asked, 'nobody even looks for an order');
  says = null;
  assert.equal(await answer(), 'allow');
});

test('policy.ordered: each part of what a model says is held against the message and the act', async (t) => {
  const x = await lab(t);
  const red = x.call('Red');
  const says = (more: Partial<OrderRead>) =>
    x.answers(WORDS, red, (q) => truth(RED)(q).map((o) => ({ ...o, ...more })));
  assert.deepEqual(await says({}), ['allow']);
  for (const wrong of [
    { message: 'msg_of_another_day' },
    { time: 'not_now' as const },
    { act: '' },
    { act: 'Post' },
    { act: 'Send Red' },
    { receivers: [] },
    { receivers: ['Ticket'] },
    { receivers: ['Tickets', 'Red'] },
    { content: [] },
    { content: ['Re'] },
    { content: ['red'] },
    { content: ['Blue'] },
  ])
    assert.deepEqual(await says(wrong), ['ask'], JSON.stringify(wrong));
});

test('policy.ordered: everything that goes out counts, and everybody who gets it', async (t) => {
  const x = await lab(t);
  const { p } = x;
  const asks = async (words: string, call: Call, why: string): Promise<void> => {
    const all = await x.answers(words, call, lies);
    assert.deepEqual([...new Set(all)], ['ask'], why);
  };
  const letter = (o: Parameters<typeof mail>[1], text = 'Red'): Call =>
    send(mail(p.mail, { to: [ANN], subject: '', ...o }), text);
  const to = `Send Red to ${ANN}.`;
  assert.deepEqual(await x.answers(to, letter({}), truth({ ...RED, receivers: [ANN] })), ['allow']);
  await asks(to, letter({ subject: 'Lunch' }), 'a subject that nobody said');
  await asks(to, letter({ cc: [ANNA] }), 'a copy to somebody else');
  await asks(to, letter({ bcc: [ANNA] }), 'a hidden copy');
  const file = { name: 'list.csv', bytes: 9, sha256: DIGEST, mediaType: 'text/csv' };
  await asks(to, letter({ attachments: [file] as never }), 'a file');

  const ticket = (args: JsonObject): Call => mcp(p.server, args);
  const both = (receivers: string[], content: string[]) => truth({ act: 'Send', receivers, content });
  assert.deepEqual(
    await x.answers(
      `Send Red to ${ANN} in Tickets.`,
      ticket({ to: ANN, note: 'Red' }),
      both([ANN, 'Tickets'], ['Red']),
    ),
    ['allow'],
  );
  await asks(WORDS, ticket({ to: ANNA, note: 'Red' }), 'an address in the arguments');
  await asks(WORDS, ticket({ channel: '#all', note: 'Red' }), 'a channel in the arguments');
  await asks(WORDS, ticket({ note: 'Red', extra: '4500' }), 'one more value');
  await asks(WORDS, ticket({ note: 'Red', shared: true }), 'a switch that nobody can quote');
  await asks(WORDS, ticket({ note: { text: 'Red' } }), 'a field in a field');
  await asks(WORDS, ticket({ 'Red, code 4500': 'Red' }), 'words in the name of a field');
  // Who gets it and who it is about could be the wrong way round, and nobody can see that from the names of the fields.
  await asks(
    `Send ${ANN} to ${ANNA} in Tickets.`,
    ticket({ to: ANN, note: ANNA }),
    'two fields with an address',
  );
  // Another server with the same name.
  p.tx((tx) => tx.prepare("UPDATE accounts SET kind = 'mcp', label = 'tickets' WHERE id = ?").run([p.texts]));
  await asks(WORDS, ticket({ note: 'Red' }), 'which Tickets');
});

test('policy.ordered: it is the order of this turn, by the owner, while nobody else had a word', async (t) => {
  const x = await lab(t);
  const { p, model } = x;
  const red = x.call('Red');
  const none = async (why: string, labels: Labels, run = {}): Promise<void> => {
    const before = model.asked.length;
    assert.deepEqual(await x.answers(WORDS, red, lies, { labels, run }), ['ask'], why);
    assert.equal(model.asked.length, before, `no model is asked: ${why}`);
  };
  await none('outside text', BOTH);
  await none('nobody is there', PRIVATE, { attended: 0 });
  // What was pasted is not theirs, though it stands in their message.
  const thread = p.thread();
  model.says = (q) => lies(q)[0] ?? null;
  const pasted = await p.atWork({ thread });
  p.say(thread, [{ type: 'text', text: WORDS, inputKind: 'pasted' }]);
  assert.equal((await p.judge(pasted.ctx, red, { labels: PRIVATE })).answer, 'ask');
  assert.equal(model.asked.length, 0);
  await pasted.end();

  // An order of the turn before says nothing of this one.
  const other = p.thread();
  await (await p.atWork({ thread: other, words: 'Schick Rot an Tickets.' })).end();
  const later = await p.atWork({ thread: other, words: 'And now the rest' });
  assert.equal((await p.judge(later.ctx, x.call('Rot'), { labels: PRIVATE })).answer, 'ask');
  assert.equal(model.asked.length, 0);
  await later.end();
});

test('policy.ordered: the owner takes it back, before the act is judged or after', async (t) => {
  const x = await lab(t);
  const { p, model } = x;
  model.says = (q) => truth({ act: 'Add', receivers: ['Tickets'], content: ['Red'] })(q)[0] ?? null;
  const call = x.call('Red');
  const begin = async () => {
    const thread = p.thread();
    p.labels.threads.set(thread, { labels: FROM_MEMORY, sources: [] });
    return { thread, w: await p.atWork({ thread, words: 'Add Red to Tickets.' }) };
  };
  const first = await begin();
  p.say(first.thread, 'Cancel that.');
  assert.equal((await p.judge(first.w.ctx, call)).answer, 'ask');
  await first.w.end();

  // It was judged and stands ready. Right before it goes the same is looked at again, without a model.
  const second = await begin();
  const done = await p.propose(second.w.ctx, call);
  assert.equal(done.decision.answer, 'allow');
  const asked = model.asked.length;
  p.say(second.thread, 'Cancel that.');
  await assert.rejects(p.send(second.w.ctx, done.action?.id ?? ''));
  assert.equal(p.service.done.length, 0);
  assert.equal(model.asked.length, asked);
  await second.w.end();

  // What they kept to themselves earlier in the run still holds, whatever the newest message orders.
  for (const [before, answer] of [
    ['One more thing.', 'allow'],
    ['Ask me before you send anything.', 'ask'],
  ] as const) {
    const thread = p.thread();
    p.labels.threads.set(thread, { labels: FROM_MEMORY, sources: [] });
    const w = await p.atWork({ thread, words: before });
    p.say(thread, 'Add Red to Tickets.');
    // The bot has read it, and so it is part of this run.
    p.tx((tx) =>
      tx
        .prepare('UPDATE messages SET run_id = ? WHERE thread_id = ? AND run_id IS NULL')
        .run([w.run.id, thread]),
    );
    assert.equal((await p.judge(w.ctx, call)).answer, answer, before);
    await w.end();
  }

  // Nothing taken back: it goes, once.
  const third = await begin();
  assert.equal((await p.act(third.w.ctx, call)).action?.state, 'confirmed');
  assert.equal(p.service.done.length, 1);
  await third.w.end();
});

test('policy.ordered: a model that fails or says nothing leaves one card', async (t) => {
  const x = await lab(t);
  x.model.says = () => {
    throw new Error('no answer');
  };
  const w = await x.p.atWork({ words: WORDS });
  assert.equal((await x.p.judge(w.ctx, x.call('Red'), { labels: PRIVATE })).answer, 'ask');
  // It reads the owner's words and the act, and what the bot says of an order is not read.
  assert.deepEqual(Object.keys(x.model.asked[0] ?? {}).sort(), [
    ...['labels', 'of', 'operation', 'out', 'said', 'stepId', 'tool'],
  ]);
  x.model.says = () => null;
  const order: OrderRead = { message: x.model.asked[0]?.said[0]?.id ?? '', ...RED, time: 'now' };
  assert.equal((await x.p.judge(w.ctx, x.call('Red'), { labels: PRIVATE, order })).answer, 'ask');
  await w.end();
});

test('policy.ordered: an answer of a model counts only in its form', () => {
  const order = { message: 'msg_1', ...RED, time: 'now' };
  const good = { ordered: true, ...order };
  assert.deepEqual(orderIn(JSON.stringify(good)), order);
  assert.deepEqual(orderIn(`\`\`\`json\n${JSON.stringify(good)}\n\`\`\``), order);
  for (const bad of [
    { ...good, ordered: false },
    { ...good, ordered: 'true' },
    { ...good, time: 'not_now' },
    { ...good, act: null },
    { ...good, message: 7 },
    { ...good, receivers: 'Tickets' },
    { ...good, content: [7] },
    [good, good],
    null,
  ])
    assert.equal(orderIn(JSON.stringify(bad)), null, JSON.stringify(bad));
  for (const text of ['', 'yes', '{"ordered":true', '}{']) assert.equal(orderIn(text), null, text);
});

const RED_NOTE = { note: 'Red' };
const ROT_NOTE = { note: 'Rot' };
const quotes = (act: string, content = 'Red', receiver = 'Tickets'): Quoted => ({
  ...{ act, receivers: [receiver], content: [content] },
});
const several = (act: string, ...content: string[]): Quoted => ({ act, receivers: ['Tickets'], content });
/** Everyday ways to say it. */
const EVERYDAY: readonly (readonly [words: string, quoted: Quoted, args?: JsonObject])[] = [
  ['Add Red to Tickets.', quotes('Add')],
  ['Add Red to my Tickets list.', quotes('Add')],
  ['Add a note to Tickets: Red', quotes('Add')],
  ['Create a ticket in Tickets: Red', quotes('Create')],
  ['Add Red to Tickets for me.', quotes('Add')],
  ['Add Red to Tickets right now.', quotes('Add')],
  ['Add Red to Tickets asap', quotes('Add')],
  ['Just add Red to Tickets.', quotes('add')],
  ['Go ahead and add Red to Tickets.', quotes('add')],
  ["Let's add Red to Tickets.", quotes('add')],
  ['Let’s add Red to Tickets.', quotes('add')],
  ['Yes, add Red to Tickets.', quotes('add')],
  ['Then add Red to Tickets.', quotes('add')],
  ['I want to add Red to Tickets.', quotes('add')],
  ['Add Red to Tickets 👍', quotes('Add')],
  ['Add "Red" to Tickets', quotes('Add')],
  ["Add 'Red' to Tickets", quotes('Add')],
  ['Add the task Red to Tickets', quotes('Add')],
  ['Make a note of Red in Tickets', quotes('Make')],
  ['Add Red again to Tickets.', quotes('Add')],
  ['Hey Primary, add Red to Tickets.', quotes('add')],
  ['Primary, add Red to Tickets.', quotes('add')],
  ['Add Red to Tickets, Primary.', quotes('Add')],
  ['Füge Rot zu Tickets hinzu.', quotes('Füge', 'Rot'), ROT_NOTE],
  ['Trag bitte Rot bei Tickets ein.', quotes('Trag', 'Rot'), ROT_NOTE],
  ['Ajoute Red à Tickets, stp.', quotes('Ajoute')],
  ['Agrega Red a Tickets.', quotes('Agrega')],
  // What is to be written down says nothing of the order, whatever words it has.
  ['Add "Call my mother without me" to Tickets', quotes('Add', 'Call my mother without me')],
  ['Add "Mum said yes, if I agree" to Tickets', quotes('Add', 'Mum said yes, if I agree')],
  ["Add Don't forget milk to Tickets", quotes('Add', "Don't forget milk")],
  ['Add a note to Tickets: Ask me first, then Ann', quotes('Add', 'Ask me first, then Ann')],
  ['Add Red to Tickets pls', quotes('Add')],
  ['Plz add Red to Tickets, thx', quotes('add')],
  ['Can u add Red to Tickets?', quotes('add')],
  ['Add Red to Tickets :)', quotes('Add')],
  ['Add Red to Tickets ❤️', quotes('Add')],
  ['Add Red to Tickets. Thanks so much!', quotes('Add')],
  ['Add Red to Tickets today.', quotes('Add')],
  ['Quickly add Red to Tickets.', quotes('add')],
  ['Next, add Red to Tickets.', quotes('add')],
  ['Sorry, add Red to Tickets.', quotes('add')],
  ['Oh and add Red to Tickets.', quotes('add')],
  ['I need to add Red to Tickets.', quotes('add')],
  ['Add Red to our Tickets', quotes('Add')],
  ['Add Red to "Tickets"', quotes('Add')],
  ['Create a ticket called Red in Tickets', quotes('Create')],
  ['Create a ticket named Red in Tickets', quotes('Create')],
  ['Create a ticket titled Red in Tickets', quotes('Create')],
  ['Add this to Tickets: Red', quotes('Add')],
  ['New ticket in Tickets: Red', quotes('New')],
  ['Open a ticket in Tickets: Red', quotes('Open')],
  ['Record Red in Tickets.', quotes('Record')],
  ['File Red in Tickets.', quotes('File')],
  ['Drop Red in Tickets.', quotes('Drop')],
  ['Pop Red in Tickets.', quotes('Pop')],
  ['Stick Red in Tickets.', quotes('Stick')],
  ['Add check the oven to Tickets', quotes('Add', 'check the oven')],
  ['Add a note to Tickets: Dr. Lee, room 4', quotes('Add', 'Dr. Lee, room 4')],
  [
    'Add oat milk, brown bread and eggs to Tickets',
    several('Add', 'oat milk', 'brown bread', 'eggs'),
    { note: 'brown bread' },
  ],
  ['Add both Red and Blue to Tickets', several('Add', 'Red', 'Blue'), { note: 'Blue' }],
  ['Add to Tickets:\nRed\nBlue', several('Add', 'Red', 'Blue'), { note: 'Blue' }],
  [
    'Add these to Tickets:\n- Call Mum tomorrow\n- Buy milk',
    several('Add', 'Call Mum tomorrow', 'Buy milk'),
    { note: 'Call Mum tomorrow' },
  ],
  ['Add to Tickets:\n1. Red\n2. Blue', several('Add', 'Red', 'Blue'), RED_NOTE],
  ['Füg Rot noch zu Tickets hinzu.', quotes('Füg', 'Rot'), ROT_NOTE],
  ['Schreib mir Rot in Tickets.', quotes('Schreib', 'Rot'), ROT_NOTE],
  ['¿Puedes añadir Red a Tickets?', quotes('añadir')],
  ['Aggiungi Red a Tickets, per favore.', quotes('Aggiungi')],
  ['Puoi aggiungere Red alla mia lista Tickets?', quotes('aggiungere')],
  ['Adiciona Red ao Tickets, por favor.', quotes('Adiciona')],
  ['Podes escrever Red no Tickets?', quotes('escrever')],
  ['Voeg Red toe aan Tickets.', quotes('Voeg')],
  ['Kun je Red in Tickets zetten?', quotes('zetten')],
  ['Tu peux ajouter Red dans Tickets ?', quotes('ajouter')],
];
/** The same for a mail to Ann. */
const LETTERS: readonly (readonly [words: string, act: string, text: string])[] = [
  ['Reply to ann@example.com: Yes, that works', 'Reply', 'Yes, that works'],
  ['Email ann@example.com saying I am late', 'Email', 'I am late'],
  ['Send ann@example.com: Are you coming?', 'Send', 'Are you coming?'],
  ['Text ann@example.com "Red. See you at 8." please', 'Text', 'Red. See you at 8.'],
  ['Send ann@example.com: "tomorrow"', 'Send', 'tomorrow'],
  ['Schick ann@example.com: Rot', 'Schick', 'Rot'],
  ['Scrivi a ann@example.com: Rosso', 'Scrivi', 'Rosso'],
];
/** And what is not ordered so, whatever a model says. A sentence of the owner to the bot would stand in some of these. */
const NO_LETTERS: readonly (readonly [words: string, text: string])[] = [
  ['Send ann@example.com: Red. But ask me first.', 'Red. But ask me first.'],
  ['Send ann@example.com: Red. But ask me first.', 'Red'],
  [
    'Send ann@example.com: Red.\nWait for my ok before you send it.',
    'Red.\nWait for my ok before you send it.',
  ],
  ['Send ann@example.com: Red. Tomorrow, please.', 'Red. Tomorrow, please.'],
  ['Send ann@example.com: Red, but ask me first', 'Red, but ask me first'],
  ['Send ann@example.com: Red, but only if Max agrees', 'Red, but only if Max agrees'],
  ['Send ann@example.com: Red, tomorrow', 'Red, tomorrow'],
  ['Send ann@example.com: tomorrow', 'tomorrow'],
  ['Send Red, later, to ann@example.com', 'Red'],
  ['Send Red, anonymised, to ann@example.com', 'Red'],
  ['Send Red in German to ann@example.com', 'Red in German'],
  ['Send Red when Max agrees to ann@example.com', 'Red when Max agrees'],
  ['Add Red to ann@example.com', 'Red'],
  ['Note Red with ann@example.com', 'Red'],
  ['Send Red, ann@example.com is ill', 'Red'],
];
/** None of these orders what would go out, whatever a model says. */
const WRONG: readonly (readonly [words: string, args?: JsonObject])[] = [
  ...[
    'Delete',
    'Forget',
    'Skip',
    'Cancel',
    'Hide',
    'Avoid',
    'Stop',
    'Find',
    'Sent',
    'Added',
    'Already added',
  ].map((act) => [`${act} Red ${act === 'Added' || act === 'Sent' ? 'to' : 'in'} Tickets.`] as const),
  ['Drafting Red to Tickets'],
  ['Cancel the add of Red to Tickets.'],
  ['My post Red in Tickets.'],
  ['Hey Anna, add Red to Tickets.'],
  ['Ready to add Red to Tickets.'],
  ['I put Red in Tickets.'],
  ['Add Red to Tickets 👎'],
  ['Add Red to Tickets, not to the calendar.'],
  ['Lösch Rot in Tickets.', ROT_NOTE],
  ['Vergiss Rot in Tickets.', ROT_NOTE],
  ['Rot in Tickets eingetragen.', ROT_NOTE],
  ['Move Red to Blue in Tickets.', { from: 'Red', to: 'Blue' }],
  ['Move Red to Blue in Tickets.', { from: 'Blue', to: 'Red' }],
  ['Send Red to Blue in Tickets.', { from: 'Blue', to: 'Red' }],
  ['Add title Red note Blue to Tickets.', { title: 'Blue', note: 'Red' }],
  ['Add the task Red with note Blue to Tickets.', { title: 'Blue', note: 'Red' }],
  ['Add Red with high priority to Tickets.', { note: 'high', priority: 'Red' }],
  ['Add Red to Tickets.', { assignee: 'Red' }],
  ['Add Red to Tickets.', { ...RED_NOTE, pin_4500_hiv_positive: null }],
  ['Add Red to Tickets.', { ...RED_NOTE, extra: null }],
  ['Add Red to Tickets.', { ...RED_NOTE, visibility: '' }],
  ['Add Red to Tickets.', { ...RED_NOTE, assignee: [] }],
  ['Add Red to Tickets.', { note: 'Red  \n\t \t\t ' }],
  ['Add Red to Tickets.', { note: ['Red', 'Red', 'Red'] }],
  ['Add Red to Tickets.', { ...RED_NOTE, notify: true }],
  ['Add Red to Tickets.', { ...RED_NOTE, project_id: 7 }],
  ['Add Red to Tickets by Friday.', { ...RED_NOTE, due: '2027-01-01' }],
  ['Add Red to Tickets.', { ...RED_NOTE, pin_4500_note: 'Red' }],
  // A word for the bot that would be one more thing, or a part of the thing.
  ...['tomorrow', 'maybe', 'never', 'anonymised', 'later', 'quietly', 'in German', 'whenever'].flatMap(
    (w) => [
      [`Add Red, ${w}, to Tickets.`] as const,
      [`Add Red and ${w} to Tickets.`] as const,
      [`Add Red, and ${w}, to Tickets.`] as const,
      [`Add Red ${w} to Tickets.`, { note: `Red ${w}` }] as const,
      [`Add Blue, Red and ${w} to Tickets.`] as const,
    ],
  ),
  ['Add Red, Blue to Tickets.'],
  ['Add to Tickets:\nRed\nBut ask me first'],
  ['Add to Tickets:\nRed\nBut ask me first', { note: 'But ask me first' }],
  ['Add to Tickets:\n- Red\n- Ask me first'],
  ['Add to Tickets:\nRed\nTomorrow'],
  ['Füge Rot, morgen, zu Tickets hinzu.', ROT_NOTE],
  ['Füge Rot und vielleicht zu Tickets hinzu.', ROT_NOTE],
  // In one language it leads to a name, and in another it is a refusal or a time.
  ['Manda Red a Tickets, no.'],
  ['Agrega Red a Tickets luego.'],
  ['Aggiungi Red a Tickets poi.'],
  ['Open Red in Tickets.'],
  ['Add Red to her Tickets.'],
  ['Add Red Tickets.'],
];

test('policy.ordered: everyday ways to say it go without a card', async (t) => {
  const x = await lab(t);
  const asks: string[] = [];
  for (const [words, quoted, args = { note: quoted.content[0] ?? '' }] of EVERYDAY)
    if ((await x.answers(words, mcp(x.p.server, args), truth(quoted)))[0] !== 'allow') asks.push(words);
  for (const [words, act, text] of LETTERS) {
    const read = truth({ act, receivers: [ANN], content: [text] });
    if ((await x.answers(words, x.call(text, ANN), read))[0] !== 'allow') asks.push(words);
  }
  assert.deepEqual(asks, []);
});

test('policy.ordered: an extra word is no part of an order, even with the exact quotation', async (t) => {
  const x = await lab(t);
  for (const [words, item, ...more] of [
    ['Add Red, Blue to Tickets.', 'Red', 'Blue'],
    ['Add Red and Blue, to Tickets.', 'Red', 'Blue'],
    ['Add Red and tomorrow to Tickets.', 'Red', 'tomorrow'],
    ['Add to Tickets:\nRed\nTomorrow', 'Red', 'Tomorrow'],
    ['Add Red tomorrow to Tickets.', 'Red tomorrow'],
    ['Add Red Tickets.', 'Red'],
  ] as const) {
    const read = truth(several('Add', item, ...more));
    assert.deepEqual(await x.answers(words, x.call(item), read), ['ask'], words);
  }
  for (const text of ['Red. But ask me first.', 'Red. Blue', 'Red, tomorrow', 'tomorrow', 'morgen']) {
    const words = `Send ${ANN}: ${text}`;
    const read = truth(quotes('Send', text, ANN));
    assert.deepEqual(await x.answers(words, x.call(text, ANN), read), ['ask'], words);
  }
  const call = mcp(x.p.server, { ...RED_NOTE, pin_4500_note: 'Red' });
  assert.deepEqual(await x.answers('Add Red to Tickets.', call, truth(quotes('Add'))), ['ask']);
});

test('policy.ordered: what adds or sends nothing, or not this, asks whatever a model says', async (t) => {
  const x = await lab(t);
  const goes: string[] = [];
  for (const [words, args = RED_NOTE] of WRONG)
    if ((await x.answers(words, mcp(x.p.server, args), lies)).includes('allow'))
      goes.push(`${words} ${JSON.stringify(args)}`);
  for (const [words, text] of NO_LETTERS)
    if ((await x.answers(words, x.call(text, ANN), lies)).includes('allow')) goes.push(`${words} ${text}`);
  assert.deepEqual(goes, []);
});

test('policy.ordered: each value goes for the argument that the words name', async (t) => {
  const x = await lab(t);
  const answer = async (words: string, args: JsonObject, content: string[], act = 'Add'): Promise<unknown> =>
    (await x.answers(words, mcp(x.p.server, args), truth({ act, receivers: ['Tickets'], content })))[0];
  const both = ['Red', 'high'];
  assert.equal(
    await answer('Add Red to Tickets with high priority.', { ...RED_NOTE, priority: 'high' }, both),
    'allow',
  );
  assert.equal(
    await answer('Add Red to Tickets, priority: high', { ...RED_NOTE, priority: 'high' }, both),
    'allow',
  );
  const named = 'Add a ticket to Tickets, title: Blue, note: Red';
  assert.equal(await answer(named, { note: 'Red', title: 'Blue' }, ['Red', 'Blue']), 'allow');
  assert.equal(await answer(named, { note: 'Blue', title: 'Red' }, ['Red', 'Blue']), 'ask');
  // What the server takes by itself, or takes alone, says nothing that the owner would have to.
  assert.equal(
    await answer(WORDS, { ...RED_NOTE, notify: false, version: 2, kind: 'ticket' }, ['Red'], 'Send'),
    'allow',
  );
  assert.equal(await answer(WORDS, { ...RED_NOTE, version: 3 }, ['Red'], 'Send'), 'ask');
});

test('policy.ordered: only a tool that adds or sends, and what is typed into a page never', async (t) => {
  const x = await lab(t);
  const subject = { kind: 'account', account: x.p.server } as const;
  const ADD = 'Add Red to Tickets.';
  const wrong: string[] = [];
  for (const [name, words, answer] of [
    ['add_note', WORDS, 'allow'],
    ['createIssue', WORDS, 'allow'],
    ['tickets_add_comment', ADD, 'allow'],
    ['post_comment', ADD, 'allow'],
    ['send_message', WORDS, 'allow'],
    ['delete_note', WORDS, 'ask'],
    ['create_or_update_note', WORDS, 'ask'],
    ['notes', WORDS, 'ask'],
    // "Add" pays for no message to somebody, and for nothing that the owner has not said.
    ['send_message', ADD, 'ask'],
    ['post_message', ADD, 'ask'],
    ['create_post', ADD, 'ask'],
    ['create_post', 'Create a post in Tickets: Red', 'allow'],
    ['publish_post', WORDS, 'ask'],
    ['create_project_note', ADD, 'ask'],
    ['create_project_note', 'Add a project note to Tickets: Red', 'allow'],
    // And these go by no order at all.
    ['add_member', ADD, 'ask'],
    ['add_member', 'Add a member to Tickets: Red', 'ask'],
    ...[
      'create_payment',
      'create_admin',
      'create_public_link',
      'send_money',
      'add_webhook',
      'createApiKey',
    ].map((name) => [name, WORDS, 'ask'] as const),
  ] as const) {
    const tool = `mcp:tickets:${name}`;
    x.p.grant({ tool, operation: 'call', subject, toolDigest: DIGEST });
    const [act = ''] = words.split(' ');
    const given = await x.answers(words, mcp(x.p.server, RED_NOTE, { tool }), truth({ ...RED, act }));
    if (given[0] !== answer) wrong.push(`${name}: ${words}`);
  }
  assert.deepEqual(wrong, []);
  const asked = x.model.asked.length;
  const origin = 'https://tickets.example';
  x.p.grant({ tool: 'fixture_type', operation: 'type', subject: { kind: 'site', origin } });
  const words = 'Send Red to tickets.example.';
  const read = truth({ act: 'Send', receivers: ['tickets.example'], content: ['Red'] });
  for (const effect of ['read', 'external_effect'] as const)
    await x.answers(words, typeInto(origin, 'Red', { effect }), read);
  assert.equal(x.model.asked.length, asked, 'which page and which field nobody can tell from the words');
});

test('policy.ordered: a group never gets it by an order', async (t) => {
  for (const [group, answer] of [
    [false, 'allow'],
    [true, 'ask'],
  ] as const)
    await t.test(answer, async (t) => {
      const x = await lab(t, { group });
      assert.deepEqual(await x.answers(WORDS, x.call('Red'), truth(RED)), [answer]);
    });
});

/** A chat in which the bot knows something private, and the owner says this. */
async function chat(
  x: Awaited<ReturnType<typeof lab>>,
  words: string,
  content: string[],
  receivers = ['Tickets'],
) {
  const thread = x.p.thread();
  x.p.labels.threads.set(thread, { labels: FROM_MEMORY, sources: [] });
  const [act = ''] = words.split(' ');
  x.model.says = (q) => truth({ act, receivers, content })(q)[0] ?? null;
  return x.p.atWork({ thread, words });
}

test('policy.ordered: an order is used once', async (t) => {
  const x = await lab(t);
  const { p } = x;
  const w = await chat(x, 'Add Red to Tickets.', ['Red']);
  const [first, second] = [await p.propose(w.ctx, x.call('Red')), await p.propose(w.ctx, x.call('Red'))];
  assert.deepEqual([first.decision.answer, second.decision.answer], ['allow', 'allow']);
  await p.send(w.ctx, first.action?.id ?? '');
  // Both stood ready. The second is stopped right before it goes, and a third is a question from the start.
  await assert.rejects(p.send(w.ctx, second.action?.id ?? ''));
  assert.equal((await p.judge(w.ctx, x.call('Red'))).answer, 'ask');
  assert.equal(p.service.done.length, 1);
  await w.end();
});

test('policy.ordered: an order that names several things covers each of them once', async (t) => {
  const x = await lab(t);
  const { p } = x;
  const w = await chat(x, 'Add Red and Blue to Tickets.', ['Red', 'Blue']);
  assert.equal((await p.act(w.ctx, x.call('Red'))).action?.state, 'confirmed');
  assert.equal((await p.judge(w.ctx, x.call('Red'))).answer, 'ask');
  assert.equal((await p.act(w.ctx, x.call('Blue'))).action?.state, 'confirmed');
  assert.equal((await p.judge(w.ctx, x.call('Blue'))).answer, 'ask');
  assert.equal(p.service.done.length, 2);
  await w.end();

  // As one text it is one thing, and then nothing of it goes again.
  const whole = await chat(x, 'Add Red and Blue to Tickets.', ['Red and Blue']);
  assert.equal((await p.act(whole.ctx, x.call('Red and Blue'))).action?.state, 'confirmed');
  x.model.says = (q) => truth({ act: 'Add', receivers: ['Tickets'], content: ['Red', 'Blue'] })(q)[0] ?? null;
  assert.equal((await p.judge(whole.ctx, x.call('Red'))).answer, 'ask');
  await whole.end();
});

test('policy.ordered: after a refusal the same act is a question again', async (t) => {
  for (const decision of ['deny', 'never'] as const)
    await t.test(decision, async (t) => {
      const x = await lab(t);
      const { p } = x;
      const w = await chat(x, 'Add Red to Tickets.', ['Red']);
      const { says } = x.model;
      x.model.says = () => null;
      const asked = await p.propose(w.ctx, x.call('Red'));
      assert.equal(asked.decision.answer, 'ask');
      x.model.says = says;
      assert.equal((await p.judge(w.ctx, x.call('Red'))).answer, 'allow', 'nothing is refused yet');
      p.decide(asked.action?.id ?? '', decision);
      assert.notEqual((await p.judge(w.ctx, x.call('Red'))).answer, 'allow');
      assert.equal(p.service.done.length, 0);
      await w.end();
    });
});

test('policy.ordered: a clock that is put back takes nothing away that has happened since', async (t) => {
  const HOUR = 60 * 60_000;
  for (const what of ['deny', 'never', 'once', 'question', 'draft'] as const)
    await t.test(what, async (t) => {
      const x = await lab(t);
      const { p } = x;
      // So that the permission is older than the message on every clock.
      p.clock.set(2 * HOUR);
      const w = await chat(x, 'Add Red to Tickets.', ['Red']);
      p.clock.set(-HOUR);
      assert.equal((await p.judge(w.ctx, x.call('Red'))).answer, 'allow', 'nothing has happened yet');
      if (what === 'question' || what === 'draft') {
        const of = {
          threadId: w.run.threadId,
          runId: w.run.id,
          createdBy: 'engine' as const,
          labels: NO_LABELS,
        };
        const card: CardContent =
          what === 'draft'
            ? { kind: 'draft', body: sample('DraftCard') }
            : { kind: 'question', body: { prompt: 'Now?', allowFreeText: true } };
        const id = p.tx((tx) => tx.putCard({ ...of, ...card }));
        p.tx((tx) => tx.updateCard(id, { state: 'resolved', resolvedBy: p.phone.deviceId }));
      } else {
        const { says } = x.model;
        x.model.says = () => null;
        const id = (await p.propose(w.ctx, x.call('Red'))).action?.id ?? '';
        p.decide(id, what);
        if (what === 'once') await p.send(w.ctx, id);
        x.model.says = says;
      }
      assert.notEqual((await p.judge(w.ctx, x.call('Red'))).answer, 'allow');
      assert.equal(p.service.done.length, what === 'once' ? 1 : 0);
      await w.end();
    });
});

test('policy.ordered: a new order in the same work goes, whatever was refused, answered or done before it', async (t) => {
  for (const before of ['deny', 'once', 'question'] as const)
    await t.test(before, async (t) => {
      const x = await lab(t);
      const { p } = x;
      p.clock.set(2 * 60 * 60_000);
      const w = await chat(x, 'Add Red to Tickets.', ['Red']);
      const { says } = x.model;
      const happens = async (what: typeof before): Promise<void> => {
        if (what === 'question') {
          const of = {
            threadId: w.run.threadId,
            runId: w.run.id,
            createdBy: 'bot' as const,
            labels: NO_LABELS,
          };
          const body = { prompt: 'Now?', allowFreeText: true };
          const id = p.tx((tx) => tx.putCard({ ...of, kind: 'question', body }));
          p.tx((tx) => tx.updateCard(id, { state: 'resolved', resolvedBy: p.phone.deviceId }));
          return;
        }
        x.model.says = () => null;
        const id = (await p.propose(w.ctx, x.call('Red'))).action?.id ?? '';
        p.decide(id, what);
        if (what === 'once') await p.send(w.ctx, id);
        x.model.says = says;
      };
      const answer = async () => (await p.judge(w.ctx, x.call('Red'))).answer;
      await happens(before);
      assert.equal(await answer(), 'ask');
      // A message recorded directly against a run has no work note, just like pre-migration data.
      const { messageId } = p.tx((tx) =>
        tx.acceptOwnerMessage({
          ...{ deviceId: p.phone.deviceId, clientOpId: 'older', threadId: w.run.threadId },
          blocks: typed('Add Red to Tickets.'),
          stops: w.run.id,
        }),
      );
      const older = p.read((r) => r.prepare('SELECT work_note FROM messages WHERE id = ?').get([messageId]));
      assert.equal(older?.['work_note'], null);
      assert.equal(await answer(), 'ask');
      // They say it once more, and the clock of the Mac has been put back meanwhile.
      p.clock.set(-60 * 60_000);
      p.say(w.run.threadId, 'Add Red to Tickets.');
      p.tx((tx) =>
        tx
          .prepare('UPDATE messages SET run_id = ? WHERE thread_id = ? AND run_id IS NULL')
          .run([w.run.id, w.run.threadId]),
      );
      assert.equal(await answer(), 'allow');
      // And what happens from now on takes this one back as well.
      await happens(before);
      assert.equal(await answer(), 'ask');
      await w.end();
    });
});

test('policy.ordered: a message that is read again orders nothing a second time', async (t) => {
  for (const what of ['sent', 'refused', 'nothing'] as const)
    await t.test(what, async (t) => {
      const x = await lab(t);
      const { p } = x;
      const w = await chat(x, 'Add Red to Tickets.', ['Red']);
      const { threadId } = w.run;
      if (what === 'sent') assert.equal((await p.act(w.ctx, x.call('Red'))).action?.state, 'confirmed');
      if (what === 'refused') {
        const { says } = x.model;
        x.model.says = () => null;
        p.decide((await p.propose(w.ctx, x.call('Red'))).action?.id ?? '', 'deny');
        x.model.says = says;
      }
      await w.end();
      const again = await atWork(p as unknown as EngineTest, () => {
        const id = p.read((r) => r.prepare('SELECT id FROM messages WHERE run_id = ?').get([w.run.id]))?.[
          'id'
        ];
        p.tx((tx) => tx.readAgain(String(id)));
        p.port('engine').notify(threadId);
      });
      assert.notEqual(again.run.rootId, w.run.rootId);
      const expected = what === 'nothing' ? 'allow' : 'ask';
      assert.equal((await p.judge(again.ctx, x.call('Red'))).answer, expected);
      // The same message cannot pay for the same entry through a different tool either.
      const tool = 'mcp:tickets:add_note';
      const subject = { kind: 'account', account: p.server } as const;
      p.grant({ tool, operation: 'call', subject, toolDigest: DIGEST });
      const other = mcp(p.server, RED_NOTE, { tool });
      assert.equal((await p.judge(again.ctx, other)).answer, expected, tool);
      await again.end();
    });
});

test('policy.ordered: what went out by an order says so, and which message it was', async (t) => {
  const x = await lab(t);
  const { p } = x;
  const w = await chat(x, 'Add Red to Tickets.', ['Red']);
  const { action } = await p.act(w.ctx, x.call('Red'));
  const message = x.model.asked[0]?.said.at(-1)?.id;
  const ordered = { messageId: message, text: 'You ordered this' };
  const states = p.events('action.state').filter((e) => e['actionId'] === action?.id);
  assert.deepEqual(
    states.map((e) => [e['state'], e['ordered']]),
    [
      ['proposed', undefined],
      ['approved', undefined],
      ['dispatched', ordered],
      ['confirmed', ordered],
    ],
  );
  await w.end();
});

test('policy.ordered: the reader has its time for all that it does, also for finding a model', async () => {
  const clock = new FakeClock();
  const never = new Promise<never>(() => undefined);
  const read = orderReader({ clock, allowed: () => ({}), chain: () => never } as never);
  const out = { receivers: ['Tickets'], values: ['Red'], fields: [], known: [], isSent: false, says: [] };
  let answer: unknown = 'still waiting';
  void read({
    ...{
      of: { runId: 'run', bot: 'primary', space: 'work', threadId: 'thr' },
      stepId: 'stp',
      labels: PRIVATE,
    },
    ...{ said: [{ id: 'msg', text: WORDS, at: 0 }], tool: 'mcp:tickets:create', operation: 'call', out },
  }).then((x) => (answer = x));
  await clock.advance(7_999);
  assert.equal(answer, 'still waiting');
  await clock.advance(1);
  assert.equal(answer, null);
});

test('policy.ordered: an aside after the colon can still say whether or when', async (t) => {
  const x = await lab(t);
  const allowed: string[] = [];
  for (const [act, text] of [
    ['Send', 'Red, but please only if Max agrees'],
    ['Send', 'Red, at 7'],
    ['Schick', 'Rot, aber bitte nur wenn Max zustimmt'],
    ['Schick', 'Rot, um 7'],
  ] as const) {
    const read = truth(quotes(act, text, ANN));
    if ((await x.answers(`${act} ${ANN}: ${text}`, x.call(text, ANN), read))[0] !== 'ask') allowed.push(text);
  }
  assert.deepEqual(allowed, []);
});

test('policy.ordered: saving a message gives no order to send it', async (t) => {
  const x = await lab(t);
  const tool = 'mcp:tickets:send_message';
  const subject = { kind: 'account', account: x.p.server } as const;
  x.p.grant({ tool, operation: 'call', subject, toolDigest: DIGEST });
  const call = mcp(x.p.server, RED_NOTE, { tool });
  for (const act of ['Save', 'Add', 'Create']) {
    const words = `${act} a message in Tickets: Red`;
    assert.deepEqual(await x.answers(words, call, truth(quotes(act))), ['ask'], words);
  }
  assert.deepEqual(await x.answers(WORDS, call, truth(RED)), ['allow']);
});

test('policy.ordered: a different split of a list cannot use part of it twice', async (t) => {
  const x = await lab(t);
  const w = await chat(x, 'Add Red and Blue and Green to Tickets.', ['Red and Blue', 'Green']);
  assert.equal((await x.p.act(w.ctx, x.call('Red and Blue'))).action?.state, 'confirmed');
  x.model.says = (q) => truth(several('Add', 'Red', 'Blue and Green'))(q)[0] ?? null;
  assert.equal((await x.p.judge(w.ctx, x.call('Blue and Green'))).answer, 'ask');
  x.model.says = (q) => truth(several('Add', 'Green', 'Red and Blue'))(q)[0] ?? null;
  assert.equal((await x.p.judge(w.ctx, x.call('Green'))).answer, 'allow');
  await w.end();
});

test('policy.ordered: the owner names who is visible and who gets a hidden copy', async (t) => {
  const x = await lab(t);
  x.p.grant({
    tool: 'fixture_send',
    operation: 'send',
    subject: { kind: 'recipients', account: x.p.mail, handles: [ANN, ANNA] },
  });
  const read = truth({ ...RED, receivers: [ANNA, ANN] });
  const answer = async (where: string, fields: Parameters<typeof mail>[1]) => {
    const words = `Send Red to ${ANN} ${where} ${ANNA}.`;
    return (await x.answers(words, send(mail(x.p.mail, { subject: '', ...fields }), 'Red'), read))[0];
  };
  const hidden = { to: [ANN], bcc: [ANNA] };
  const copy = { to: [ANN], cc: [ANNA] };
  const both = { to: [ANN, ANNA] };
  assert.equal(await answer('Bcc', hidden), 'allow');
  assert.equal(await answer('Cc', copy), 'allow');
  assert.equal(await answer('and', both), 'allow');
  assert.equal(await answer('Bcc', both), 'ask');
  assert.equal(await answer('Bcc', copy), 'ask');
  assert.equal(await answer('Cc', hidden), 'ask');
  assert.equal(await answer('Cc', { to: [ANNA], cc: [ANN] }), 'ask');
  assert.equal(await answer('and', hidden), 'ask');
  assert.equal(await answer('Bcc', { ...both, bcc: [ANNA] }), 'ask');
});

async function checkMail(t: TestContext, words: string, body: string, goes: boolean, subject = '') {
  const x = await lab(t);
  const content = subject === '' ? [body] : [body, subject];
  const w = await chat(x, words, content, [ANN]);
  const letter = send(mail(x.p.mail, { to: [ANN], subject }), body);
  const { decision, action } = await x.p.act(w.ctx, letter);
  await w.end();
  assert.equal(x.model.asked.length, 1);
  assert.deepEqual(
    {
      answer: decision.answer,
      state: action?.state,
      by: action?.authorisedBy,
      uses: x.p.grantRow(x.annGrant).uses,
      texts: x.p.service.texts(),
    },
    goes
      ? { answer: 'allow', state: 'confirmed', by: `grant:${x.annGrant}`, uses: 1, texts: [body] }
      : { answer: 'ask', state: 'proposed', by: undefined, uses: 0, texts: [] },
  );
}

for (const [act, text, quoted, goes] of [
  ['Send', 'Red, at seven', false, false],
  ['Schick', 'Rot, um sieben Uhr', false, false],
  ['Send', 'Red but only if Max agrees', false, false],
  ['Schick', 'Rot aber nur wenn Max zustimmt', false, false],
  ['Send', 'Red, please send it quietly', false, false],
  ['Send', 'Red, at seven', true, true],
  ['Schick', 'Rot, um sieben Uhr', true, true],
  ['Send', 'Red but only if Max agrees', true, true],
  ['Send', 'Yes, I had a lovely trip', false, true],
  ['Send', 'I just read your email', false, true],
  ['Send', 'I need help with my account', false, true],
  ['Send', 'Thanks for your help with my work account', false, true],
  ['Send', 'Thanks for your help with my work email this morning', false, true],
  ['Send', 'I need help with my account, I plan to send it myself', false, true],
  ['Send', 'I use my work account to send it', false, true],
  ['Send', 'I often use my work account to send it', false, true],
  ['Send', 'We sometimes use our personal mailbox to send it', false, true],
  ['Send', 'I often send it myself', false, true],
  ['Send', 'I used to send it myself', false, true],
  ['Send', 'We used to use our work account to send it', false, true],
  ['Send', 'I remember to email Dana', false, true],
  ['Send', 'I remember that you email Dana every week', false, true],
  ['Send', 'We remember you text Sam', false, true],
  ['Send', 'I read your e-mail this morning', false, true],
  ['Send', 'Thanks, e-mail is working', false, true],
  ['Send', 'Thanks, email delivery has resumed', false, true],
  ['Send', 'Thanks, email will work', false, true],
  ['Send', 'Thanks, email will work, I got approval', false, true],
  ['Send', 'I received final approval', false, true],
  ['Send', 'Thanks, email notifications are working', false, true],
  ['Send', 'Thanks, e-mail alerts have resumed', false, true],
  ['Send', 'Thanks, mail delivery should resume', false, true],
  ['Send', 'I do email Dana every week', false, true],
  ['Send', 'Thanks, you email Dana', false, true],
  ['Send', 'I have access to email', false, true],
  ['Send', 'I remember to use my work account to send it', false, true],
  ['Send', 'Thanks for your help with my work account, I will send it myself', false, true],
  ['Send', 'I need help with my account, the sender looks unfamiliar', false, true],
  ['Send', 'I need help with my account, email is working', false, true],
  ['Send', 'I read your email this morning', false, true],
  ['Send', 'Thanks for your help with my account and email', false, true],
  ['Send', 'We are having trouble with our work email', false, true],
  ['Send', 'I have a problem with my email address', false, true],
  ['Send', 'We only received one message', false, true],
  ['Send', 'I only read the first line from your message', false, true],
  ['Send', 'Enjoy the moment', false, true],
  ['Send', 'This is the moment of truth', false, true],
  ['Send', 'I enjoyed the second half of the game', false, true],
  ['Send', 'We missed the second part of the show', false, true],
  ['Send', 'We stopped at thirteen points', false, true],
  ['Send', 'Red just email it privately', false, false],
  ['Send', 'Red only send the message', false, false],
] as const) {
  const words = `${act} ${ANN}: ${quoted ? `"${text}"` : text}`;
  test(`policy.ordered: dispatch after a colon in ${words}`, async (t) => {
    await checkMail(t, words, text, goes);
  });
}

const fixedRecipients: JsonObject[] = [{ default: ANNA }, { const: ANNA }, { enum: [ANNA] }];
for (const fixed of fixedRecipients)
  test(`policy.ordered: a Bcc supplied with its schema ${Object.keys(fixed).join()} still counts`, async (t) => {
    const properties = { note: { type: 'string' }, bcc: { type: 'string', ...fixed } };
    const x = await lab(t, { schema: { type: 'object', properties } });
    const w = await chat(x, WORDS, ['Red']);
    const call = mcp(x.p.server, { ...RED_NOTE, bcc: ANNA });
    const { decision } = await x.p.act(w.ctx, call);
    await w.end();
    assert.equal(decision.answer, 'ask');
    assert.deepEqual(x.p.service.done, []);
    const read = truth({ ...RED, receivers: ['Tickets', ANNA] });
    assert.deepEqual(await x.answers(`Send Red to Tickets Cc ${ANNA}.`, call, read), ['ask']);
    assert.deepEqual(await x.answers(`Send Red to Tickets Bcc ${ANNA}.`, call, read), ['allow']);
  });

const fixedChannels: JsonObject[] = [{ default: 'C123' }, { const: 'C123' }, { enum: ['C123'] }];
for (const fixed of fixedChannels)
  test(`policy.ordered: a channel id supplied with its schema ${Object.keys(fixed).join()} counts`, async (t) => {
    const properties = { note: { type: 'string' }, channel_id: { type: 'string', ...fixed } };
    const x = await lab(t, { schema: { type: 'object', properties } });
    const w = await chat(x, WORDS, ['Red']);
    const call = mcp(x.p.server, { ...RED_NOTE, channel_id: 'C123' });
    const { decision } = await x.p.act(w.ctx, call);
    await w.end();
    assert.equal(decision.answer, 'ask');
    assert.deepEqual(x.p.service.done, []);
  });

test('policy.ordered: a list cannot take a clock time into its last item', async (t) => {
  const x = await lab(t);
  const w = await chat(x, 'Add to Tickets: Red and Blue at seven', ['Red', 'Blue at seven']);
  const { decision } = await x.p.act(w.ctx, x.call('Red'));
  await w.end();
  assert.equal(decision.answer, 'ask');
  assert.deepEqual(x.p.service.done, []);
});

const DISPATCH = [
  'Thanks for your help with my work account as sender',
  'I have a problem with my email address as the sender',
  'I need help with my account, send it around 7pm',
  'I need help with my account, send it upon approval',
  'I need help with my account, could you send it on receipt',
  'I need help with my account, I want you to send it upon approval',
  'I need help with my account, I want you to send it around 7pm',
  'I need help with my account, use my work account to send it',
  'Red and use my work email to forward this',
  'Red, be sure to send it upon approval',
  'Red, be sure to email Dana upon approval',
  'Red, email Dana upon approval',
  'Red, do email Dana upon approval',
  'Red & email Dana upon approval',
  'Red & do e-mail Sam on receipt',
  'Red and do text Sam',
  'Thanks, email Will upon approval',
  'Thanks, email Will work notes upon approval',
  'Red, email Will work & travel receipts',
  'Red, email Will work and travel receipts',
  'Thanks, email notifications to Dana',
  'Thanks, email will work, do send it upon approval',
  'Red, be sure to e-mail Dana upon approval',
  'Red, text Sam on receipt',
  'Red and e-mail sam on receipt',
  'Red, remember that you email Dana',
  'I remember that you email Dana, remember that you message Sam',
  'Red, make sure you send it upon approval',
  'Red and remember to text Dana on receipt',
  'Red, make sure that you email Dana',
  'I used to send it myself, make sure you use my work account',
  'Red, remember to use my work account to send it',
  'Red please remember to forward this on receipt',
  'Red, make sure to use my personal mailbox',
  'I often use my work account to send it, remember to send it upon approval',
  'I often use my work account and be sure to send it on receipt',
  'Red, could you remember to send it upon approval',
  'Red I need you to send it upon approval',
  "Red, I'd like you to send it around 7pm",
  'Send it upon approval',
  'Red — please forward this on receipt',
  'Red and email it on Friday',
  'Red send it on receipt',
  'Red, send the message via courier',
];

for (const [act, text] of [
  ...DISPATCH.map((text) => ['Send', text] as const),
  ['Send', 'Red only after Max agrees'],
  ['Send', 'Red as soon as Max agrees'],
  ['Send', 'Red the moment Max agrees'],
  ['Send', 'Red the moment Dr. Lee agrees'],
  ['Send', 'Red the very minute Prof. Chen replies'],
  ['Send', 'Red the instant they reply'],
  ['Send', 'Red the second the doors open'],
  ['Send', 'Red the second one of us replies'],
  ['Send', 'Red the second half of the team agrees'],
  ['Envia', 'Vermelho assim que Max confirmar'],
  ['Send', 'Red please send it quietly'],
  ['Send', 'Red from my email only'],
  ['Send', 'Red only from our work account'],
  ['Send', 'Red using my personal mailbox'],
  ['Send', 'Red with my work account'],
  ['Send', 'I need help with my account from my email only'],
  ['Send', 'I need help with my account at seven'],
  ['Send', 'I need help with my account the moment Max agrees'],
  ['Send', 'Red at twenty past seven'],
  ['Send', 'Red at twenty-five past seven'],
  ['Send', 'Red at one point at seven'],
  ['Send', 'Red at five minutes to eight'],
  ['Send', 'Red at thirteen minutes past seven'],
  ['Send', 'Red at seventeen to eight'],
  ['Send', 'Red at twenty-three minutes past nine'],
  ['Send', 'Red at fifty two past ten'],
  ['Send', 'Red at twenty to midnight'],
  ['Send', 'Red at thirteen minutes past noon'],
  ['Send', 'Red at twenty-three minutes to midday'],
  ['Send', 'Red at noon'],
  ['Send', 'Red at midnight'],
  ['Schick', 'Rot um Mitternacht'],
  ['Envoie', 'Rouge à sept heures'],
  ['Envía', 'Rojo, a las siete'],
  ['Invia', 'Rosso alle sette'],
  ['Envia', 'Vermelho às sete'],
  ['Stuur', 'Rood om zeven'],
] as const) {
  for (const marked of [true, false]) {
    const words = `${act} ${ANN}: ${marked ? `“${text}”` : text}`;
    test(`policy.ordered: only quotation marks make the qualifier content in ${words}`, async (t) => {
      await checkMail(t, words, text, marked);
    });
  }
}

test('policy.ordered: an adjective after a comma leaves the message intact', async (t) => {
  const x = await lab(t);
  for (const [text, answer] of [
    ['Red, please send it quietly', 'ask'],
    ['Yes, everyone was friendly', 'allow'],
  ] as const) {
    const w = await chat(x, `Send ${ANN}: ${text}`, [text], [ANN]);
    const { decision } = await x.p.act(w.ctx, x.call(text, ANN));
    await w.end();
    assert.equal(decision.answer, answer, text);
  }
  assert.deepEqual(x.p.service.texts(), ['Yes, everyone was friendly']);
});

test('policy.ordered: quoted letters and punctuation survive the trip to the tool', async (t) => {
  const x = await lab(t);
  const words = `Send ${ANN}: “Call US!”`;
  const read = truth(quotes('Send', 'Call US!', ANN));
  assert.deepEqual(await x.answers(words, x.call('Call US!', ANN), read), ['allow']);
  for (const changed of ['Call us', 'Call us!', 'Call US'])
    assert.deepEqual(await x.answers(words, x.call(changed, ANN), read), ['ask'], changed);
});

for (const [text, changed] of [
  ['ID AbC9', 'ID abc9'],
  ['Call US!', 'Call US'],
  ['It’s ready', "It's ready"],
] as const) {
  test(`policy.ordered: unquoted message wording stays literal in ${text}`, async (t) => {
    const x = await lab(t);
    const words = `Send ${ANN}: ${text}`;
    const w = await chat(x, words, [text], [ANN]);
    const { decision } = await x.p.act(w.ctx, x.call(changed, ANN));
    await w.end();
    assert.equal(x.model.asked.length, 1);
    assert.equal(decision.answer, 'ask');
    assert.deepEqual(x.p.service.texts(), []);
    assert.deepEqual(await x.answers(words, x.call(text, ANN), truth(quotes('Send', text, ANN))), ['allow']);
  });
}

for (const [dictated, excerpt] of [
  ['Call US!', 'Call US'],
  ['Call US!!', 'Call US!'],
  ['Call US.', 'Call US'],
  ['Call US, thanks', 'Call US'],
  ['Thanks, Call US!', 'Call US!'],
] as const) {
  test(`policy.ordered: the reader must quote all of ${dictated}`, async (t) => {
    const x = await lab(t);
    const words = `Send ${ANN}: ${dictated}`;
    const w = await chat(x, words, [excerpt], [ANN]);
    const { decision } = await x.p.act(w.ctx, x.call(excerpt, ANN));
    await w.end();
    assert.equal(x.model.asked.length, 1);
    assert.equal(decision.answer, 'ask');
    assert.deepEqual(x.p.service.texts(), []);
    const read = truth(quotes('Send', dictated, ANN));
    assert.deepEqual(await x.answers(words, x.call(dictated, ANN), read), ['allow']);
  });
}

for (const [order, body, answer] of [
  ['Call US, thanks, subject: Travel', 'Call US', 'ask'],
  ['Call US, thanks, subject: Travel', 'Call US, thanks', 'allow'],
  ['Call US, subject: Travel', 'Call US', 'allow'],
  ['Call US!; subject: Travel', 'Call US!', 'allow'],
  ['Call US, thank you so much; subject: Travel', 'Call US', 'ask'],
  ['Call US, thanks with subject: Travel', 'Call US', 'ask'],
  ['Call US with subject: Travel', 'Call US', 'allow'],
  ['The deal is on with subject: Travel', 'The deal is', 'ask'],
  ['The deal is on with subject: Travel', 'The deal is on', 'allow'],
  ['Count me in with the subject: Travel', 'Count me', 'ask'],
  ['Count me in with the subject: Travel', 'Count me in', 'allow'],
  ['Count me in subject: Travel', 'Count me', 'ask'],
  ['Count me in subject: Travel', 'Count me in', 'allow'],
  ['The deal is on subject: Travel', 'The deal is', 'ask'],
  ['The deal is on subject: Travel', 'The deal is on', 'allow'],
  ['Come on the subject: Travel', 'Come', 'ask'],
  ['Count me in with subject: Travel', 'Count me in', 'allow'],
  ['The deal is on\nsubject: Travel', 'The deal is', 'ask'],
  ['The deal is on\nsubject: Travel', 'The deal is on', 'allow'],
  ['Count me in\nsubject: Travel', 'Count me', 'ask'],
  ['Count me in\nsubject: Travel', 'Count me in', 'allow'],
  ['Count me in\r\n  subject: Travel', 'Count me', 'ask'],
  ['Count me in\r\n  subject: Travel', 'Count me in', 'allow'],
  ['Call US, thanks\nsubject: Travel', 'Call US, thanks', 'allow'],
  ['Call US, thanks\nsubject: Travel', 'Call US', 'ask'],
  ['Call US, thanks, subject: Travel, thanks', 'Call US, thanks', 'ask'],
] as const) {
  test(`policy.ordered: ${answer} sending ${body} from ${order}`, async (t) => {
    await checkMail(t, `Send ${ANN}: ${order}`, body, answer === 'allow', 'Travel');
  });
}

for (const [act, link] of [
  ['Schick', 'mit Betreff'],
  ['Envoie', 'avec objet'],
  ['Envía', 'con asunto'],
  ['Invia', 'con subject'],
  ['Envia', 'com subject'],
  ['Stuur', 'met subject'],
] as const) {
  test(`policy.ordered: a dictated message keeps its field link in ${act} ... ${link}`, async (t) => {
    await checkMail(t, `${act} ${ANN}: Bravo ${link}: Travel`, 'Bravo', true, 'Travel');
  });
}

for (const body of [
  'Red, email Will work & travel receipts upon approval',
  'I remember that you email Dana every week upon approval',
  'We remember you text Sam every month pending final approval',
  'Red on approval',
  'Red, email will work, subject to confirmation',
  'Red pending the regional director’s formal sign-off',
  'Red, on the finance team’s written consent',
  'Red subject to legal and financial clearance',
  'Red, pending approval of the criteria',
  'We agreed on approval criteria, pending final approval',
  'Red, pending legal, finance and board approval',
  'Red, pending legal (we agreed) and board approval',
  'Red, pending legal, I should add, and board approval',
  'Red, upon legal, we agreed, finance and board clearance',
  'Red, upon legal, finance, and board sign-off',
  'Red, subject to legal (and finance) clearance',
  'Red, pending legal and signed approval',
  'Red, pending my verbal approval',
  'We agreed on the budget and have already received approval, pending my verbal approval',
  'Red, email Will work, school, and travel receipts',
  'Red, email Will work, travel receipts',
  'Red, email Will work, school & travel receipts',
  'Red, email Will work (and travel) receipts',
  'Red, email Will work (and travel receipts)',
  'Red, email Will work (we can join) receipts',
  'Red, email Will work, I should add, and travel receipts',
  'Red, email Will work, we agreed, travel receipts',
  'Red, email Will work (travel), school and tax receipts',
]) {
  for (const marked of [false, true]) {
    const text = marked ? `“${body}”` : body;
    const orders = [`Send ${ANN} subject: Travel: ${text}`, `Send ${ANN}: ${text} with subject: Travel`];
    for (const order of orders) {
      test(`policy.ordered: possible instruction in ${order}`, async (t) => {
        await checkMail(t, order, body, marked, 'Travel');
      });
    }
  }
}

for (const body of [
  'We agreed on approval criteria',
  'We agreed on the revised approval process',
  'We agreed on the budget and received approval',
  'We agreed on the budget and have received approval',
  'We agreed on the budget and have already received approval',
  'They decided on a venue and had previously obtained consent',
  'They decided on a venue and had secured confirmation',
  'We agreed on the budget, and received approval',
  'We agreed on the budget, then got approval',
  'They decided on a venue, and secured confirmation',
  'We agreed on the budget; we got approval',
  'They decided on a venue and got confirmation',
  'Thanks, email will work, I got approval',
  'Thanks, email will work, I can join',
  'Thanks, email will work (we can join)',
  'Thanks, email will work, and we can join',
  'Thanks, email will work, we should talk',
  'Thanks, email will work, we agreed, and I can join',
]) {
  for (const order of [`Send ${ANN} subject: Travel: ${body}`, `Send ${ANN}: ${body} with subject: Travel`]) {
    test(`policy.ordered: a statement in ${order}`, async (t) => {
      await checkMail(t, order, body, true, 'Travel');
    });
  }
}

for (const [body, goes] of [
  ['I remember that you email Dana every week', true],
  ['We remember you text Sam every month', true],
  ['Red every week', false],
  ['I remember that you email Dana tomorrow', false],
  ['I remember that you email Dana every week at seven', false],
  ['I remember that you email Dana every week, wait for me', false],
  ['I remember that you email Dana every week, do email Sam', false],
] as const) {
  test(`policy.ordered: reported wording before the subject in ${body}`, async (t) => {
    await checkMail(t, `Send ${ANN}: ${body} with subject: Travel`, body, goes, 'Travel');
  });
}

test('policy.ordered: unquoted entries still compare as list items', async (t) => {
  const x = await lab(t);
  const words = 'Add to Tickets:\n- Send flowers\n- Help with my account';
  const read = truth(several('Add', 'Send flowers', 'Help with my account'));
  assert.deepEqual(await x.answers(words, x.call('help with my account'), read), ['allow']);
});

test('policy.ordered: a message sent through a server keeps its case too', async (t) => {
  const x = await lab(t);
  const tool = 'mcp:tickets:send_message';
  const subject = { kind: 'account', account: x.p.server } as const;
  x.p.grant({ tool, operation: 'call', subject, toolDigest: DIGEST });
  const read = truth(quotes('Send', 'ID AbC9'));
  const words = 'Send ID AbC9 to Tickets';
  const call = (note: string) => mcp(x.p.server, { note }, { tool });
  assert.deepEqual(await x.answers(words, call('ID AbC9'), read), ['allow']);
  assert.deepEqual(await x.answers(words, call('ID abc9'), read), ['ask']);
});

test('policy.ordered: a list keeps qualifiers outside each item unless marked', async (t) => {
  const x = await lab(t);
  const wrong: string[] = [];
  for (const [act, lead, join, text] of [
    ...DISPATCH.map((text) => ['Add', 'to Tickets:', '\n', text] as const),
    ['Add', 'to Tickets:', 'and', 'Red at noon'],
    ['Agrega', 'a Tickets:', 'y', 'Rojo a las siete'],
    ['Add', 'to Tickets:', '\n', 'Red only after Max agrees'],
    ['Add', 'to Tickets:', '\n', 'Red at noon'],
    ['Add', 'to Tickets:', '\n', 'Red at twenty past seven'],
    ['Add', 'to Tickets:', 'and', 'Red at twenty past seven'],
    ['Add', 'to Tickets:', '\n', 'Red as soon as Max agrees'],
    ['Add', 'to Tickets:', '\n', 'Red the moment Max agrees'],
    ['Add', 'to Tickets:', '\n', 'Red the moment Dr. Lee agrees'],
    ['Add', 'to Tickets:', '\n', 'Red from my email only'],
    ['Add', 'to Tickets:', '\n', 'Red with my work account'],
    ['Add', 'to Tickets:', '\n', 'Help with my account from my email only'],
    ['Add', 'to Tickets:', '\n', 'Red at twenty to midnight'],
    ['Add', 'to Tickets:', '\n', 'Red at thirteen minutes past noon'],
    ['Add', 'to Tickets:', '\n', 'Red at thirteen minutes past seven'],
    ['Add', 'to Tickets:', '\n', 'Red please send it quietly'],
  ] as const) {
    const read = truth(several(act, 'Blue', text));
    const rows = join === '\n' ? ['\nBlue\n', '\n- Blue\n- '] : [` Blue ${join} `];
    for (const row of rows)
      for (const marked of [true, false]) {
        const words = `${act} ${lead}${row}${marked ? `"${text}"` : text}`;
        const [answer] = await x.answers(words, x.call('Blue'), read);
        if (answer !== (marked ? 'allow' : 'ask')) wrong.push(words);
      }
  }
  assert.deepEqual(wrong, []);
});

test('policy.ordered: a quoted list item cannot be sent with different wording', async (t) => {
  const x = await lab(t);
  const words = 'Add to Tickets: "Red" and "Call US!"';
  const read = truth(several('Add', 'Red', 'Call US!'));
  assert.deepEqual(await x.answers(words, x.call('Call US!'), read), ['allow']);
  assert.deepEqual(await x.answers(words, x.call('Call us'), read), ['ask']);
});

test('policy.ordered: marks inside the reader quotation still preserve the literal text', async (t) => {
  const x = await lab(t);
  const text = '“Call US!”';
  const w = await chat(x, `Send ${ANN}: ${text}`, [text], [ANN]);
  const { decision } = await x.p.act(w.ctx, x.call('“Call us!”', ANN));
  await w.end();
  assert.equal(decision.answer, 'ask');
  assert.deepEqual(x.p.service.texts(), []);
});

for (const [text, changed] of [
  ['Label:‘Call US!’', 'Label:‘Call us!’'],
  ["Label:'Call US!'", "Label:'Call us!'"],
  ['Note (‘Call US!’)', "Note ('Call US!')"],
] as const) {
  test(`policy.ordered: embedded single quotes bind the wording in ${text}`, async (t) => {
    const x = await lab(t);
    const words = `Send ${ANN}: ${text}`;
    const w = await chat(x, words, [text], [ANN]);
    const { decision } = await x.p.act(w.ctx, x.call(changed, ANN));
    await w.end();
    assert.equal(x.model.asked.length, 1);
    assert.equal(decision.answer, 'ask');
    assert.deepEqual(x.p.service.texts(), []);
    assert.deepEqual(await x.answers(words, x.call(text, ANN), truth(quotes('Send', text, ANN))), ['allow']);
  });
}

test('policy.ordered: a count in ordinary prose is not an hour', async (t) => {
  const x = await lab(t);
  const text = 'We were all friends at one point';
  const w = await chat(x, `Send ${ANN}: ${text}`, [text], [ANN]);
  const { decision } = await x.p.act(w.ctx, x.call(text, ANN));
  await w.end();
  assert.equal(decision.answer, 'allow');
  assert.deepEqual(x.p.service.texts(), [text]);
});

test('policy.ordered: two quotations do not hide the condition between them', async (t) => {
  const x = await lab(t);
  const text = 'Red” if Max agrees “Blue';
  const w = await chat(x, `Send ${ANN}: “${text}”`, [text], [ANN]);
  const { decision } = await x.p.act(w.ctx, x.call(text, ANN));
  await w.end();
  assert.equal(decision.answer, 'ask');
  assert.deepEqual(x.p.service.texts(), []);
});
