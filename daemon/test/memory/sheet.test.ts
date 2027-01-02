import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject, OwnerBody } from '@xinu/proto';
import { registerKnownLines } from '../../src/memory/known-lines.ts';
import { isOver, item, row as named } from '../support/capture-lab.ts';
import { FakeLedger } from '../support/fake-ledger.ts';
import { type MemoryTest, memoryStart } from '../support/memory-start.ts';
import { DEVICE, codeIs } from '../support/temp-store.ts';

const textOf = (v: unknown): string => (typeof v === 'string' ? v : '');
let op = 0;
const post = (
  x: MemoryTest,
  route: 'forget' | 'audience' | 'facts' | 'purge',
  body: JsonObject,
  signed?: OwnerBody,
) =>
  x.route(
    `POST /memory/${route}`,
    {},
    { clientOpId: `op-${++op}`, ...body },
    signed === undefined ? {} : { signed },
  );
const look = async (x: MemoryTest, query: JsonObject) =>
  (await x.route('GET /memory/search', {}, {}, { query: { space: 'work', ...query } })) as Record<
    'items' | 'known' | 'said' | 'lines' | 'places' | 'clearOnly' | 'notSearched',
    JsonObject[]
  > & { next?: string };
const values = (rows: JsonObject[]): unknown[] => rows.map((r) => r['value']);

/** Two bots, and what the owner told the first one. */
async function lab(t: TestContext): Promise<{ x: MemoryTest; thread: string }> {
  const ledger = new FakeLedger();
  const x = await memoryStart(t, { extend: ledger.extend });
  x.bot('ada');
  x.writer = (said) => [
    ...(said.includes('potter') ? [item({ subject: 'Orla Quist', predicate: 'role', value: 'potter' })] : []),
    ...(said.includes('baker')
      ? [item({ subject: 'Orla Quist', predicate: 'role', value: 'baker', updates: named('potter') })]
      : []),
    ...(said.includes('peanuts')
      ? [item({ predicate: 'allergic_to', value: 'peanuts', sensitive: true })]
      : []),
  ];
  x.settles = (_, words) => isOver(words);
  const thread = x.chat();
  await x.tell(thread, 'Orla Quist is a potter. I am allergic to peanuts.');
  return { x, thread };
}

test('sheet.search: the owner sees all that is known, by whom, what is over and what was forgotten', async (t) => {
  const { x, thread } = await lab(t);
  await x.tell(x.chat({ space: 'personal' }), 'I hate peanuts at home, and Pim is a baker.');
  const all = await look(x, {});
  assert.deepEqual(values(all.items), ['peanuts', 'potter']);
  assert.deepEqual([all.items[0]?.['knownTo'], all.items[1]?.['knownTo']], [['primary'], null]);
  assert.match(textOf(all.items[1]?.['source']), /^msg_/);
  assert.equal(all.next, undefined);
  // Ada knows less.
  assert.deepEqual(values((await look(x, { bot: 'ada' })).items), ['potter']);

  await x.tell(thread, 'Orla Quist is a baker now.');
  const found = await look(x, { q: 'Orla' });
  assert.deepEqual(
    found.known.map((r) => [r['value'], r['closed'] ?? false]),
    [
      ['baker', false],
      ['potter', true],
    ],
  );
  assert.deepEqual(
    found.said.map((r) => r['threadId']),
    [thread, thread],
  );
  assert.deepEqual((await look(x, { q: 'Orla', bot: 'ada' })).said, []);
  assert.deepEqual(await look(x, { q: 'the of' }), { known: [], said: [] });
});

test('sheet.search: a sentence that was read later is shown as over, and nothing stands between it and what took its place', async (t) => {
  const { x, thread } = await lab(t);
  x.writer = () => new Error('gone');
  await x.tell(thread, 'My vet is Dr Moss.');
  x.writer = () => [item({ predicate: 'vet', value: 'Dr Moss' })];
  await x.wait(16 * 60_000);
  const { items } = await look(x, {});
  assert.deepEqual(
    items.filter((r) => /Moss|none/.test(textOf(r['value']))).map((r) => [r['value'], r['closed'] === true]),
    [
      ['Dr Moss', false],
      [items.find((r) => textOf(r['value']).startsWith('My vet'))?.['value'], true],
    ],
  );
});

test('sheet.pages: fifty rows at a time, the newest first, with the lines of other parts on the first', async (t) => {
  const x = await memoryStart(t, {
    extend: () =>
      registerKnownLines('test', (_, { space }) => [
        { id: 'line_1', text: `Learnt in ${space}`, at: 1, undo: { route: 'POST /x', body: { id: 1 } } },
      ]),
  });
  const about = { kind: 'fact', scope: 'space:work', space: 'work', subject: 'Orla Quist' } as const;
  for (let n = 1; n <= 60; n++)
    await x.port('memoryService').write({
      ...{ ...about, predicate: `shelf_${n}`, value: `box ${n}`, validFrom: n, origin: 'owner' },
      ...{ labels: { spaces: [], private: false, untrusted: false, privateSources: [] }, sensitive: false },
      ...{ knownTo: null, knownBy: 'rule', unsure: false, source: 'msg_x' },
    });
  const first = await look(x, {});
  assert.deepEqual([first.items.length, first.items[0]?.['value']], [50, 'box 60']);
  assert.deepEqual(
    first.lines.map((l) => [l['from'], l['text']]),
    [['test', 'Learnt in work']],
  );
  const rest = await look(x, { before: first.next ?? '' });
  assert.deepEqual([rest.items.length, rest.items.at(-1)?.['value'], rest.next], [10, 'box 1', undefined]);
  assert.equal(rest.lines, undefined);
});

test('forget by the sheet: gone at once, shown there with its undo, and back again', async (t) => {
  const { x, thread } = await lab(t);
  const row = x.rows().find((r) => r.value === 'potter');
  const { tombstoneId } = await post(x, 'forget', { refs: [row?.id ?? ''], reason: 'old' });
  await x.tell(thread, 'What does Orla Quist do?');
  assert.ok(!x.recalled().includes('potter'));
  const [there] = (await look(x, { q: 'Orla' })).known;
  assert.deepEqual(
    [there?.['value'], there?.['forgotten'], there?.['tombstoneId']],
    ['potter', true, tombstoneId],
  );
  await post(x, 'forget', { undo: tombstoneId ?? '' });
  assert.equal((await look(x, { q: 'Orla' })).known[0]?.['forgotten'], undefined);
  await x.tell(thread, 'What does Orla Quist do?');
  assert.match(x.recalled(), /potter/);
  for (const body of [{}, { refs: ['fct_1'], undo: 'tmb_1' }])
    await assert.rejects(post(x, 'forget', body), codeIs('invalid_argument'));
  await assert.rejects(post(x, 'forget', { refs: ['fct_none'] }), codeIs('not_found'));
});

test('forget by a message: what was kept from it goes too, and its thread says so with the undo', async (t) => {
  const { x, thread } = await lab(t);
  const potter = x.store.readTx((r) =>
    r.prepare("SELECT source_msg FROM facts WHERE value = 'potter'").get([]),
  );
  const message = String(potter?.['source_msg']);
  await post(x, 'forget', { refs: [message] });
  const gone = (await look(x, {})).items.map((r) => [r['value'], r['forgotten']]);
  assert.deepEqual(gone, [
    ['peanuts', true],
    ['potter', true],
  ]);
  assert.deepEqual((await look(x, { q: 'Orla' })).said, []);
  const card = x.openCards('notice').find((c) => c.body['code'] === 'memory_forgotten');
  assert.match(textOf(card?.body['text']), /still stand in this thread/);
  assert.equal(
    x.count('SELECT count(*) AS n FROM cards WHERE id = ? AND thread_id = ?', card?.id ?? '', thread),
    1,
  );
  await x.tapNotice('memory_forgotten');
  assert.ok((await look(x, {})).items.every((r) => r['forgotten'] === undefined));

  // A chat that is private to another device is not there for this one.
  const secret = x.chat({ privateTo: 'dev_phone' });
  await x.tell(secret, 'The gate is blue.');
  const hidden = x.store.readTx((r) =>
    r.prepare('SELECT id FROM messages WHERE thread_id = ? LIMIT 1').get([secret]),
  );
  await assert.rejects(post(x, 'forget', { refs: [String(hidden?.['id'])] }), codeIs('not_found'));
});

test('audience.moves: the sheet says who knows a thing, and takes that back', async (t) => {
  const { x } = await lab(t);
  const id = x.rows().find((r) => r.value === 'peanuts')?.id ?? '';
  const known = () => x.rows().find((r) => r.id === id)?.known;
  const { auditId } = await post(x, 'audience', { refs: [id], to: 'all' });
  assert.equal(known(), null);
  await post(x, 'audience', { undo: auditId ?? '' });
  assert.deepEqual(known(), ['primary']);
  await post(x, 'audience', { refs: [id], to: 'bot', bot: 'ada' });
  assert.deepEqual(known(), ['ada']);
  for (const body of [
    { refs: [id], to: 'bot', bot: 'nobody' },
    { refs: [id], to: 'bot' },
    { refs: [id] },
    {},
  ])
    await assert.rejects(post(x, 'audience', body), codeIs('invalid_argument'));
});

test('facts.by_hand: what the owner writes in the sheet is read as their own words, and kept in every case', async (t) => {
  const { x } = await lab(t);
  const add = (text: string, more: JsonObject = {}) =>
    post(x, 'facts', { space: 'work', bot: 'primary', text, ...more });
  assert.equal((await add('Orla Quist is a baker.'))['status'], 'applied');
  assert.deepEqual(
    x.rows("predicate = 'role'").map((r) => [r.value, r.over, r.origin]),
    [
      ['potter', true, 'owner'],
      ['baker', false, 'owner'],
    ],
  );
  assert.equal((await add('Orla Quist is a baker.'))['status'], 'duplicate');
  // Nothing is found in it, so it stands as it was written; and with a word on who knows it.
  const kept = await add('The boathouse key hangs in quokkatown.', { to: 'bot' });
  const row = x.rows().find((r) => r.id === kept['id']);
  assert.match(row?.value ?? '', /boathouse key hangs in quokkatown/);
  assert.deepEqual(row?.known, ['primary']);
  // A bot that was never asked has no run: code reads it alone.
  const before = x.passes.length;
  const own = await post(x, 'facts', { space: 'work', bot: 'ada', text: 'The spare oar is in the loft.' });
  assert.equal(own['status'], 'applied');
  assert.equal(x.passes.length, before);
  // Also there the owner's words say who knows it, and the choice beside them goes first.
  const aside = 'Just between us, the winter sail is in the shed.';
  for (const [text, to, known] of [
    [aside, undefined, ['ada']],
    [aside.replace('winter', 'summer'), 'all', null],
  ] as const) {
    const { id } = await post(x, 'facts', { space: 'work', bot: 'ada', text, ...(to && { to }) });
    assert.deepEqual(x.rows().find((r) => r.id === id)?.known, known, text);
  }
  assert.equal(x.passes.length, before);
  await assert.rejects(add('The password is hunter2hunter2Xy9'), codeIs('invalid_argument'));
  await assert.rejects(
    post(x, 'facts', { space: 'personal', bot: 'ada', text: 'x is y' }),
    codeIs('invalid_argument'),
  );
});

test('facts.correct: what is right takes the place of a row as the owner wrote it, and the old value is history', async (t) => {
  const { x, thread } = await lab(t);
  const idOf = (value: string) => x.rows().find((r) => r.value === value && !r.over)?.id ?? '';
  const correct = (instead: string, text: string) =>
    post(x, 'facts', { space: 'work', bot: 'primary', text, instead });
  const before = x.passes.length;
  assert.equal((await correct(idOf('potter'), 'glass blower'))['status'], 'applied');
  assert.equal(x.passes.length, before, 'no model is asked');
  // Each allergy has a key of its own: the wrong one still ends.
  await correct(idOf('peanuts'), 'cashews');
  assert.deepEqual(
    x.rows().map((r) => [r.value, r.over, r.known]),
    [
      ['potter', true, null],
      ['peanuts', true, ['primary']],
      ['glass blower', false, null],
      ['cashews', false, ['primary']],
    ],
  );
  const [there] = (await look(x, { q: 'glass blower' })).known;
  assert.equal(there?.['value'], 'glass blower');
  assert.equal((await look(x, { q: 'potter' })).known.at(-1)?.['threadId'], thread);
  await x.tell(thread, 'What does Orla Quist do?');
  assert.match(x.recalled(), /glass blower/);
  await assert.rejects(correct(idOf('nothing'), 'x'), codeIs('not_found'));
});

test('purge.card by route: the card first, then only with the signature of the owner over the same ids', async (t) => {
  const { x } = await lab(t);
  const id = x.rows().find((r) => r.value === 'potter')?.id ?? '';
  const card = await look(x, { places: 1, refs: id });
  assert.ok(card.items.length > 0);
  assert.ok(card.clearOnly.length > 0 && card.notSearched.length > 0);
  assert.deepEqual(Object.keys(card).sort(), [
    'clearOnly',
    'items',
    'mayHold',
    'notOpened',
    'notSearched',
    'places',
  ]);
  const signed = (refs: string[], kind = 'purge') =>
    ({
      v: 1,
      kind,
      refs,
      expiresAt: x.clock.now() + 60_000,
      epoch: 1,
      deviceId: DEVICE,
      nonce: 'n',
    }) as unknown as OwnerBody;
  const go = (refs: string[], by?: OwnerBody) => post(x, 'purge', { refs }, by);
  for (const [by, code] of [
    [undefined, 'needs_approval'],
    [signed(['fct_other']), 'approval_mismatch'],
    [signed([id], 'resume'), 'approval_mismatch'],
  ] as const)
    await assert.rejects(go([id], by), codeIs(code));
  assert.equal(x.rows().length, 2);
  assert.match(textOf((await go([id], signed([id])))['tombstoneId']), /^tmb_/);
  await x.port('purger').idle();
  assert.deepEqual(
    x.rows().map((r) => r.value),
    ['peanuts'],
  );
});
