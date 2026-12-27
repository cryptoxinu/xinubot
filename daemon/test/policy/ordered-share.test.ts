import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject, Labels } from '@xinu/proto';
import { registerServerTools } from '../../src/policy/index.ts';
import { type OrderAsked, orderIn } from '../../src/policy/order-reader.ts';
import type { OrderRead } from '../../src/policy/types.ts';
import { type Call, mail, mcp, send } from '../fakes/fixture-tools.ts';
import { BOTH, PRIVATE, policyStart } from '../support/policy-start.ts';

// The owner's own order is the yes for exactly what it says (R-023, R-547). A model says which words those are. Here it
// tells the truth, or says yes to everything in every way that it could: what is proven is the check of the code.

const DIGEST = 'a'.repeat(64);
const FROM_MEMORY: Labels = { ...PRIVATE, privateSources: ['memory:personal'] };
type Quoted = Pick<OrderRead, 'act' | 'receivers' | 'content'>;
const [ANN, ANNA] = ['ann@example.com', 'anna@example.com'];

async function lab(t: TestContext) {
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
    wire: () =>
      registerServerTools({
        settingOf: () => 'allow',
        digestOf: () => DIGEST,
        sourceOf: () => null,
        wordsOf: () => ({ label: 'Tickets', host: 'tickets.example' }),
        loosens: () => true,
      }),
  });
  const subject = { kind: 'account', account: p.server } as const;
  p.grant({ tool: 'mcp:tickets:create', operation: 'call', subject, toolDigest: DIGEST });
  const people = [ANN, ANNA];
  p.known(p.mail, ...people);
  for (const handle of people)
    p.grant({
      tool: 'fixture_send',
      operation: 'send',
      subject: { kind: 'contact', account: p.mail, handle },
    });
  return {
    ...{ p, model },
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

/** Every yes that could be said of this message: each word as the act, and each quotation as it is, longer and with company. */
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
  return [...new Set(all)].flatMap((act) =>
    ways(q.out.receivers).flatMap((receivers) =>
      ways(q.out.values).map((content) => ({ message: id, act, receivers, content, time: 'now' as const })),
    ),
  );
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
