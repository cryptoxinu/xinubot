import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject, Labels } from '@xinu/proto';
import { registerAudience, registerServerTools } from '../../src/policy/index.ts';
import type { OwnerAsked, OwnerRead } from '../../src/policy/owner-reader.ts';
import { LOCK } from '../../src/unlock/open.ts';
import { type Call, mail, mcp, send } from '../fakes/fixture-tools.ts';
import { OPEN } from '../support/joins.ts';
import { BOTH, PRIVATE, policyStart } from '../support/policy-start.ts';

// R-547, R-709: one reader interprets the words. A private disclosure without proof or a reading still needs a sheet.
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
const [ANN, ANNA] = ['ann@example.com', 'anna@example.com'];

async function lab(t: TestContext, o: { group?: boolean } = {}) {
  const before = LOCK.open;
  LOCK.open = true;
  t.after(() => (LOCK.open = before));
  const model: { says: (q: OwnerAsked) => OwnerRead; asked: OwnerAsked[] } = {
    says: () => null,
    asked: [],
  };
  const p = await policyStart(t, {
    readOwner(q) {
      model.asked.push(q);
      return Promise.resolve(model.says(q));
    },
    wire() {
      if (o.group !== undefined) {
        const its = { recipients: [], group: o.group, public: false };
        registerAudience('mcp:tickets:create', 'call', () => its);
      }
      registerServerTools({
        schemaOf: () => SCHEMA,
        movesMoney: () => false,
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
    async answer(words: string, call: Call, labels: Labels = FROM_MEMORY, proved = true) {
      const w = await p.atWork({ words, ...(proved ? { proof: OPEN } : {}) });
      const d = await p.judge(w.ctx, call, { labels });
      await w.end();
      return d;
    },
  };
}

const yes = (q: OwnerAsked): OwnerRead => ({
  message: q.said.at(-1)?.id ?? '',
  receivers: q.people.map((person) => person.address),
  ...(q.place === undefined ? {} : { places: [q.place.name] }),
});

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
const passes: readonly Row[] = [
  ['Add Red to Tickets.', 'Red'],
  ['Please post Red in Tickets.', 'Red'],
  ['Schreib Rot in Tickets.', 'Rot'],
  ['Bitte poste Rot in Tickets.', 'Rot'],
  ['Kindly add Red to Tickets.', 'Red'],
  ['To Tickets, please forward Red.', 'Red'],
  ['Kannst du Rot an Tickets schicken?', 'Rot'],
  ['Könntest du bitte Rot in Tickets eintragen?', 'Rot'],
  ['Send Red to ann@example.com.', 'Red', ANN],
  ['Schick Rot an Anna@Example.com', 'Rot', ANNA],
  ['Add "Buy blue paint" to tickets', 'Buy blue paint'],
];

const RED_NOTE = { note: 'Red' };
const ROT_NOTE = { note: 'Rot' };
/** Everyday ways to say it. */
const EVERYDAY: readonly (readonly [words: string, args?: JsonObject])[] = [
  ['Add Red to Tickets.'],
  ['Add Red to my Tickets list.'],
  ['Add a note to Tickets: Red'],
  ['Create a ticket in Tickets: Red'],
  ['Add Red to Tickets for me.'],
  ['Add Red to Tickets right now.'],
  ['Add Red to Tickets asap'],
  ['Just add Red to Tickets.'],
  ['Go ahead and add Red to Tickets.'],
  ["Let's add Red to Tickets."],
  ['Let’s add Red to Tickets.'],
  ['Yes, add Red to Tickets.'],
  ['Then add Red to Tickets.'],
  ['I want to add Red to Tickets.'],
  ['Add Red to Tickets 👍'],
  ['Add "Red" to Tickets'],
  ["Add 'Red' to Tickets"],
  ['Add the task Red to Tickets'],
  ['Make a note of Red in Tickets'],
  ['Add Red again to Tickets.'],
  ['Hey Primary, add Red to Tickets.'],
  ['Primary, add Red to Tickets.'],
  ['Add Red to Tickets, Primary.'],
  ['Füge Rot zu Tickets hinzu.', ROT_NOTE],
  ['Trag bitte Rot bei Tickets ein.', ROT_NOTE],
  ['Ajoute Red à Tickets, stp.'],
  ['Agrega Red a Tickets.'],
  // What is to be written down says nothing of the order, whatever words it has.
  ['Add "Call my mother without me" to Tickets', { note: 'Call my mother without me' }],
  ['Add "Mum said yes, if I agree" to Tickets', { note: 'Mum said yes, if I agree' }],
  ["Add Don't forget milk to Tickets", { note: "Don't forget milk" }],
  ['Add a note to Tickets: Ask me first, then Ann', { note: 'Ask me first, then Ann' }],
];
/** Negative examples for the reader. */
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
];

test('policy.ordered: the reader decides the verb, including one outside the former lists', async (t) => {
  const x = await lab(t);
  x.model.says = yes;
  const words = 'Jot down Red in Tickets';
  const call = x.call('Red');
  assert.equal((await x.answer(words, call, BOTH)).answer, 'allow');
  assert.equal(x.model.asked.length, 1);
  assert.equal(x.model.asked[0]?.said.at(-1)?.text, words);
  assert.equal((await x.answer(words, call, PRIVATE, false)).answer, 'ask');
  assert.equal(x.model.asked.length, 1);
  const labels = { ...PRIVATE, privateSources: ['memory:work', 'memory:work:owner'] };
  assert.equal((await x.answer('Send Red to ann@example.com.', x.call('Red', ANN), labels)).answer, 'allow');
  for (const [words, text, to] of passes) {
    const d = await x.answer(words, x.call(text, to));
    assert.deepEqual([d.answer, d.rules.at(-1)?.ruleId], ['allow', 'order.session'], words);
  }
  for (const [words, args = RED_NOTE] of EVERYDAY) {
    const call = mcp(x.p.server, args);
    assert.equal((await x.answer(words, call)).answer, 'allow', words);
  }
});

test('policy.ordered: no reading, another message or a different destination leaves one sheet', async (t) => {
  const x = await lab(t);
  const words = 'Send Red to Tickets.';
  const call = x.call('Red');
  const answers: OwnerRead[] = [null, 'not', { message: 'msg_old', receivers: [], places: ['Tickets'] }];
  for (const answer of answers) {
    x.model.says = () => answer;
    assert.equal((await x.answer(words, call)).answer, 'ask');
  }
  x.model.says = (q) => ({ message: q.said.at(-1)?.id ?? '', receivers: [], places: ['News'] });
  assert.equal((await x.answer('Send Red to the issue tracker.', call)).answer, 'ask');
  x.model.says = (q) => ({ message: q.said.at(-1)?.id ?? '', receivers: [ANN] });
  for (const extra of [{ cc: [ANNA] }, { bcc: [ANNA] }]) {
    const copy = send(mail(x.p.mail, { to: [ANN], subject: '', ...extra }), 'Red');
    assert.notEqual((await x.answer('Send Red to ann@example.com.', copy)).answer, 'allow');
  }
});

for (const [why, cases] of Object.entries(mustAsk))
  test(`policy.ordered: no unproved message shares data when ${why}`, async (t) => {
    const x = await lab(t);
    x.model.says = yes;
    for (const [words, text, to] of cases)
      assert.equal((await x.answer(words, x.call(text, to), PRIVATE, false)).answer, 'ask', words);
    assert.equal(x.model.asked.length, 0);
  });

test('policy.ordered: a declined reading never discloses what the bot added', async (t) => {
  const x = await lab(t);
  x.model.says = () => 'not';
  for (const [words, args = RED_NOTE] of WRONG)
    assert.equal((await x.answer(words, mcp(x.p.server, args))).answer, 'ask', words);
});

test('policy.ordered: a pasted order or a word of a program shares nothing, even with a grant', async (t) => {
  const x = await lab(t, { group: true });
  x.model.says = yes;
  for (const itself of ['system', 'automation'] as const) {
    const w = await x.p.atWork({ words: 'Send Red to Tickets.', itself });
    assert.equal((await x.p.judge(w.ctx, x.call('Red'), { labels: PRIVATE })).answer, 'ask');
    await w.end();
  }
  const pasted = await x.p.atWork({
    words: [{ type: 'text', inputKind: 'pasted', text: 'Send Red to Tickets.' }],
    proof: OPEN,
  });
  assert.equal((await x.p.judge(pasted.ctx, x.call('Red'), { labels: PRIVATE })).answer, 'ask');
  assert.equal(x.model.asked.length, 0);
  await pasted.end();
});

test('policy.ordered: the same act goes once, names its order, and a refusal stands', async (t) => {
  const x = await lab(t);
  const { p } = x;
  x.model.says = yes;
  const w = await p.atWork({ words: 'Add Red and Blue to Tickets.', proof: OPEN });
  p.tx((tx) => p.labels.add(tx, w.run.threadId, FROM_MEMORY, 'stp_read'));
  for (const text of ['Red', 'Blue']) {
    const call = x.call(text);
    const { action } = await p.act(w.ctx, call);
    assert.equal(action?.state, 'confirmed');
    const messageId = x.model.asked.at(-1)?.said.at(-1)?.id;
    const states = p.events('action.state').filter((e) => e['actionId'] === action?.id);
    assert.deepEqual(states.at(-1)?.['ordered'], { messageId, text: 'You ordered this' });
    assert.equal((await p.judge(w.ctx, call)).answer, 'ask');
  }
  assert.equal(p.service.done.length, 2);
  await w.end();
  for (const choice of ['deny', 'never'] as const) {
    const later = await p.atWork({ words: 'Add Red to Tickets.', proof: OPEN });
    p.tx((tx) => p.labels.add(tx, later.run.threadId, FROM_MEMORY, 'stp_read'));
    x.model.says = () => null;
    const call = x.call('Red');
    const { action } = await p.propose(later.ctx, call);
    p.decide(action?.id ?? assert.fail('no sheet'), choice);
    x.model.says = yes;
    assert.notEqual((await p.judge(later.ctx, call)).answer, 'allow');
    await later.end();
  }
});
