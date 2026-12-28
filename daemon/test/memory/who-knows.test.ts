import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { parse } from 'yaml';
import { isAskedOfOwner } from '../../src/memory/retrieve/whose.ts';
import { item, row } from '../support/capture-lab.ts';
import { memoryStart } from '../support/memory-start.ts';
import { DEVICE } from '../support/temp-store.ts';

const PEANUTS = { predicate: 'allergic_to', value: 'peanuts', sensitive: true };

test('audience.need: the owner asks another bot for the very thing, which then knows it, with one line and an undo', async (t) => {
  const x = await memoryStart(t);
  x.bot('ada');
  x.writer = (said) => (said.startsWith('I am') ? [item(PEANUTS)] : []);
  await x.tell(x.chat(), 'I am allergic to peanuts.');
  const known = () => x.rows().map((r) => r.known);
  assert.deepEqual(known(), [['primary']]);

  const thread = x.chat({ bot: 'ada' });
  await x.tell(thread, 'Plan a dinner for me.');
  assert.equal(x.recalled(), '');
  // A run that nobody watches is no act of the owner.
  x.script.add({ events: [{ text: 'Done.' }, { stop: 'end' }] });
  await x.unattended(x.chat({ bot: 'ada' }), 'What is the owner allergic to?');
  assert.deepEqual(known(), [['primary']]);

  await x.tell(thread, 'What am I allergic to?');
  assert.match(x.recalled(), /"peanuts"/);
  assert.deepEqual(known(), [['primary', 'ada']]);
  const [note] = x.openCards('notice');
  assert.deepEqual([note?.body['code'], note?.body['text']], ['memory_told', 'Ada now knows this too.']);
  await x.tapNotice('memory_told');
  assert.deepEqual(known(), [['primary']]);

  // After text from outside: which bot holds it, and nothing of what it is.
  const read = x.chat({ bot: 'ada', labels: { untrusted: true } });
  const request = await x.tell(read, 'What am I allergic to?');
  assert.match(request, /held by Chief of staff/);
  assert.ok(!request.includes('peanuts'));
  assert.deepEqual(known(), [['primary']]);
});

test('audience.whose: who asks for a thing of somebody else does not share the same thing of their own', async (t) => {
  const x = await memoryStart(t);
  x.bot('ada');
  const pay = { predicate: 'salary', sensitive: true };
  x.writer = (said) => [
    ...(said.startsWith('I earn') ? [item({ ...pay, value: '5200 a month' })] : []),
    ...(said.startsWith('Mara earns') ? [item({ ...pay, subject: 'Mara', value: '4100 a month' })] : []),
  ];
  await x.tell(x.chat(), 'I earn 5200 a month.');
  await x.tell(x.chat(), 'Mara earns 4100 a month.');
  const known = (): unknown[] => x.rows().map((r) => [r.subject, r.known]);
  assert.deepEqual(known(), [
    ['owner', ['primary']],
    ['Mara', ['primary']],
  ]);
  for (const asks of ['Tell me the salary of Mara', 'What does Mara earn? I need it by Friday.']) {
    const request = await x.tell(x.chat({ bot: 'ada' }), asks);
    assert.match(x.recalled(), /4100 a month/, asks);
    assert.ok(!request.includes('5200'), asks);
    assert.deepEqual(known()[0], ['owner', ['primary']], asks);
  }
  await x.tell(x.chat({ bot: 'ada' }), "What's my salary?");
  assert.match(x.recalled(), /5200 a month/);
  assert.deepEqual(known(), [
    ['owner', ['primary', 'ada']],
    ['Mara', ['primary', 'ada']],
  ]);
});

test('audience.whose_words: whose thing it is that a message asks for', () => {
  const asks = (text: string): boolean =>
    isAskedOfOwner(
      text,
      ['Mara', 'Harbour Bank'].filter((name) => text.includes(name)),
      (part) => /salary|earn|pay|allergic|medicine/.test(part),
    );
  for (const text of [
    'What is my salary?',
    'Tell me my salary',
    'What medicine did the doctor give me?',
    'What am I allergic to, and what is Mara allergic to?',
    'My salary and that of Mara, please',
    'Do I earn more than Mara?',
    'What are Mara and I allergic to?',
    "Show me Mara's salary and mine",
    'What is my salary at Harbour Bank?',
  ])
    assert.equal(asks(text), true, text);
  for (const text of [
    'Tell me the salary of Mara',
    'Could you show me the salary of the gardener?',
    'Give me the salary',
    'What does Mara earn? I need it today.',
    "I need Mara's salary for my tax return",
    "What is my sister Mara's salary?",
    "What is my wife's salary?",
    'What does my sister, Mara, earn?',
    "My train leaves at six. What is Mara's salary?",
  ])
    assert.equal(asks(text), false, text);
});

test('audience.pass: the reading of a chat is shown no row that its bot may not know', async (t) => {
  const x = await memoryStart(t);
  x.bot('ada');
  x.writer = (said) => (said.startsWith('I am') ? [item(PEANUTS)] : []);
  await x.tell(x.chat(), 'I am allergic to peanuts.');
  const [fact] = x.rows();
  /** What the pass is asked of the next words in a chat. */
  const next = async (thread: string): Promise<string> => {
    const n = x.passes.length;
    await x.tell(thread, 'Book a table for the crew at the harbour.');
    assert.ok(x.passes.length > n);
    return x.passes.slice(n).join('\n');
  };

  await t.test('after text from outside, where it is said only who holds it', async () => {
    const read = x.chat({ bot: 'ada', labels: { untrusted: true } });
    const n = x.passes.length;
    await x.tell(read, 'What am I allergic to?');
    await next(read);
    assert.ok(x.passes.length > n);
    assert.ok(x.passes.slice(n).every((p) => !p.includes('peanuts')));
  });
  const thread = x.chat({ bot: 'ada' });
  await t.test('once the owner has taken it back', async () => {
    await x.tell(thread, 'What am I allergic to?');
    assert.match(await next(thread), /peanuts/);
    await x.tell(thread, 'What am I allergic to?');
    await x.tapNotice('memory_told');
    assert.deepEqual(x.rows()[0]?.known, ['primary']);
    assert.ok(!(await next(thread)).includes('peanuts'));
  });
  await t.test('once it is forgotten', async () => {
    const own = x.chat();
    await x.tell(own, 'What am I allergic to?');
    assert.match(await next(own), /peanuts/);
    await x.tell(own, 'What am I allergic to?');
    await x.route(
      'POST /memory/forget',
      {},
      { clientOpId: 'op-forget', refs: [fact?.id ?? ''], reason: '' },
      {},
    );
    assert.ok(!(await next(own)).includes('peanuts'));
  });
});

test('audience.teaches: three words of the owner about one kind become a rule that is asked for once', async (t) => {
  const x = await memoryStart(t);
  x.bot('ada');
  const things = ['peanuts', 'shellfish', 'strawberries', 'celery'];
  x.writer = (said) =>
    things
      .filter((v) => said.includes(v))
      .map((value) => item({ ...PEANUTS, value, who: said.includes('everyone') ? 'everyone' : null }));
  const thread = x.chat();
  for (const v of things.slice(0, 3)) await x.tell(thread, `I am allergic to ${v}. Tell everyone.`);
  assert.deepEqual(
    x.rows().map((r) => r.known),
    [null, null, null],
  );
  const asked = () =>
    x.store.readTx((r) => r.prepare('SELECT id, kind, target, state FROM proposals ORDER BY id').all());
  const [p, ...others] = asked();
  assert.deepEqual([p?.['kind'], p?.['target'], others.length], ['home_edit', 'spaces/work/sharing.yaml', 0]);
  x.tx((tx) => {
    const text = String(tx.prepare('SELECT change FROM proposals').get([])?.['change']);
    const { files } = JSON.parse(text) as { files: { path: string; text: string }[] };
    x.port('homeRepo').commitIn(tx, {
      ...{ verb: 'edit', files, origin: 'owner', actor: { kind: 'system', job: 'test' } },
    });
  });
  assert.equal(
    (parse(x.file('spaces/work/sharing.yaml')) as { kinds: { health: string } }).kinds.health,
    'all',
  );
  await x.tell(thread, 'I am allergic to celery.');
  assert.equal(x.rows().at(-1)?.known, null);
  assert.equal(asked().length, 1);
});

test('share.scope: what only a bot that goes knew, the bots of that space know, and what is sensitive nobody', async (t) => {
  const x = await memoryStart(t);
  x.bot('ada', ['work', 'personal']);
  x.writer = (said) => [
    item({ subject: 'Orla Quist', predicate: 'role', value: said.includes('potter') ? 'potter' : 'baker' }),
    ...(said.includes('peanuts') ? [item(PEANUTS)] : []),
  ];
  await x.tell(
    x.chat({ bot: 'ada' }),
    'Orla Quist is a baker. Only you should know. I am allergic to peanuts.',
  );
  await x.tell(x.chat({ bot: 'ada', space: 'personal' }), 'Orla Quist is a potter. Only you should know.');
  assert.deepEqual(
    x.rows().map((r) => r.known),
    [['ada'], ['ada'], ['ada']],
  );
  const service = x.port('memoryService');
  assert.deepEqual(await service.share('ada', 'work'), { shared: 1, proposed: 0 });
  assert.deepEqual(
    x.rows().map((r) => [r.value, r.known]),
    [
      ['baker', null],
      ['peanuts', []],
      ['potter', ['ada']],
    ],
  );
  assert.deepEqual(await service.share('ada', 'work'), { shared: 0, proposed: 0 });
  const thread = x.chat();
  await x.tell(thread, 'What does Orla Quist do, and what am I allergic to?');
  assert.match(x.recalled(), /"baker"/);
  assert.doesNotMatch(x.recalled(), /potter|peanuts/);
});

test('sheet.where: a preference of one space is offered for that space first, and the card says who reads the other page', async (t) => {
  const x = await memoryStart(t);
  x.bot('ada', ['work', 'personal']);
  const profile = x.file('owner/PROFILE.md');
  const page = (bot: string, space: string): string => x.file(`bots/${bot}/memory/${space}/MEMORY.md`);
  const wants = async (value: string): Promise<{ id: string; body: JsonObject }> => {
    x.writer = (said) =>
      said.includes(value) ? [item({ kind: 'preference', predicate: 'prefers', value })] : [];
    await x.tell(x.chat({ space: 'personal' }), `I prefer ${value}.`);
    const id = x.rows(`value = '${value}'`)[0]?.id ?? '';
    // Five sessions of two bots had it before them.
    for (let i = 0; i < 6; i++) {
      const chat = x.chat({ space: 'personal', bot: i % 2 === 0 ? 'ada' : 'primary' });
      await x.tell(chat, `Do I prefer ${value}?`);
      assert.match(x.recalled(), new RegExp(value));
    }
    assert.notEqual(id, '');
    await x.away(8 * 86_400_000);
    const [card, ...others] = x.openCards('question');
    assert.deepEqual([others.length, x.openCards('proposal').length], [0, 0]);
    return card ?? { id: '', body: {} };
  };
  const tap = async (card: { id: string; body: JsonObject }, answer: string): Promise<void> => {
    x.tx((tx) =>
      tx.updateCard(card.id, {
        ...{ state: 'resolved', resolvedBy: DEVICE },
        body: { ...card.body, answer } as never,
      }),
    );
    await x.wait(1);
  };
  const quiet = await wants('window seats');
  assert.deepEqual(quiet.body['options'], ['Only in Personal', 'In every space', 'Leave it as it is']);
  assert.match(
    quiet.body['prompt'] as string,
    /which you said in Personal: "window seats".*read in every space/,
  );
  await tap(quiet, 'Only in Personal');
  assert.match(page('ada', 'personal'), /- window seats\n$/);
  assert.match(page('primary', 'personal'), /- window seats\n$/);
  assert.deepEqual([x.file('owner/PROFILE.md'), page('ada', 'work')], [profile, '']);
  await tap(await wants('oat biscuits'), 'In every space');
  assert.match(x.file('owner/PROFILE.md'), /- oat biscuits\n$/);
  assert.doesNotMatch(page('ada', 'personal'), /oat biscuits/);
});

test('sheet.doubt: a frequently recalled preference is not offered while unsettled', async (t) => {
  const x = await memoryStart(t);
  x.bot('ada', ['work', 'personal']);
  const seat = (value: string, more: JsonObject = {}) =>
    item({ kind: 'preference', predicate: 'seat', value, ...more });
  x.writer = () => [seat('window seats')];
  await x.tell(x.chat(), 'I prefer window seats.');
  x.writer = () => [];
  for (let i = 0; i < 6; i++) {
    const chat = x.chat({ bot: i % 2 === 0 ? 'ada' : 'primary' });
    await x.tell(chat, 'Do I prefer window seats?');
    assert.match(x.recalled(), /window seats/);
  }
  x.writer = () => [seat('aisle seats', { updates: row('window seats') })];
  await x.tell(x.chat(), 'I prefer aisle seats.');
  x.writer = () => [];
  await x.tell(x.chat(), 'Which seats do I prefer?');
  assert.match(x.recalled(), /not settled/);
  await x.away(8 * 86_400_000);
  assert.deepEqual([...x.openCards('question'), ...x.openCards('proposal')], []);
});
