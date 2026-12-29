import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject, MessageBlock } from '@xinu/proto';
import type { WriteRequest } from '../../src/trackers/types.ts';
import { DEVICE, NO_LABELS, codeIs, typed } from '../support/temp-store.ts';
import {
  FROM_OUTSIDE,
  MONEY,
  PIPELINE,
  TRIPS,
  type TrackerLab,
  byHand,
  eur,
  trackerLab,
} from './support/lab.ts';

const LEAD = { collection: 'pipeline', key: { firm: 'Birch' }, values: { stage: 'lead' } };

test('rights.table: who may write is what the file says, and a tracker of another space is not there', async (t) => {
  const x = await trackerLab(t);
  x.tracker('pipeline');
  x.tracker(
    'plants',
    'fields: [{ name: plant, type: text }]\nkey: [plant]\nwriters: [primary]\n',
    'personal',
  );
  x.bot('ada');
  const chat = async (bot: string): Promise<string> => {
    const thread = x.chat({ bot });
    await x.tell(thread, 'Birch is a lead.');
    return thread;
  };
  const [writer, reader] = [await chat('primary'), await chat('ada')];
  const { value } = await x.use(writer, 'upsert', LEAD);
  const id = value.records?.[0]?.id ?? '';

  assert.equal((await x.use(reader, 'query', { collection: 'pipeline' })).value['total'], 1);
  const remove = { collection: 'pipeline', recordId: id, reason: 'Gone' };
  assert.equal(await x.refused(reader, 'upsert', LEAD), 'policy_blocked: not_a_writer');
  assert.equal(await x.refused(reader, 'remove', remove), 'policy_blocked: not_a_writer');
  // The space is the one of the run, and none can be named.
  assert.equal(await x.refused(writer, 'query', { collection: 'plants' }), 'not_found: ');
  assert.equal(await x.refused(writer, 'upsert', { ...LEAD, collection: 'plants' }), 'not_found: ');
  // The id of a row of another tracker leads to nothing.
  x.tracker('other', 'fields: [{ name: a, type: text }]\nkey: [a]\nwriters: [primary]\n');
  assert.equal(await x.refused(writer, 'remove', { ...remove, collection: 'other' }), 'not_found: ');

  x.mode('primary', 'read_only');
  assert.equal(await x.refused(writer, 'upsert', LEAD), 'policy_blocked: read_only');
  assert.equal(await x.refused(writer, 'remove', remove), 'policy_blocked: read_only');
  assert.equal((await x.use(writer, 'query', { collection: 'pipeline' })).value['total'], 1);
  assert.equal(x.revisions(id).length, 1);
});

test('rights.table: a permitted write asks nobody, and what a bot defines gives nobody a right without the owner', async (t) => {
  const x = await trackerLab(t);
  x.bot('ada');
  const thread = x.chat({ bot: 'ada' });
  const fields = [
    { name: 'plant', type: 'text' },
    { name: 'water', type: 'number' },
  ];
  const plants = { collection: 'plants', fields, key: ['plant'], protected: ['water'] };
  const [made, wrote] = await x.does(
    thread,
    'Keep a list of my plants. The fern needs water every 3 days.',
    ['tracker', { op: 'define', ...plants }],
    ['tracker', { op: 'upsert', collection: 'plants', key: { plant: 'Fern' }, values: { water: 3 } }],
  );
  assert.deepEqual(made?.value, { state: 'in_force' });
  assert.equal(wrote?.isError, false, wrote?.text);
  assert.deepEqual(x.openCards('approval'), []);
  const path = 'spaces/work/trackers/plants.yaml';
  assert.match(x.file(path), /writers: \[ ?ada ?\]|writers:\n +- ada/);
  // Another bot does not write there, the first one neither.
  const main = x.chat();
  await x.tell(main, 'Hello.');
  assert.equal(await x.refused(main, 'define', plants), 'policy_blocked: not_a_writer');

  // More fields and views hold at once.
  const more = [...fields, { name: 'place', type: 'select', options: ['window', 'hall'] }];
  const define = async (d: JsonObject): Promise<JsonObject> =>
    (await x.use(thread, 'define', { ...plants, ...d })).value;
  assert.deepEqual(await define({ fields: more, views: [{ name: 'all', columns: ['plant', 'place'] }] }), {
    state: 'in_force',
  });
  const now = x.file(path);
  // Whatever takes something away waits, and the file is as it was.
  const less: JsonObject[] = [
    { fields: more.slice(0, 2) },
    { fields: [fields[0] ?? {}, { name: 'water', type: 'text' }, more[2] ?? {}] },
    { fields: [...fields, { name: 'place', type: 'select', options: ['window'] }] },
    { fields: more, key: ['plant', 'place'] },
    { fields: more, protected: [] },
  ];
  for (const d of less) assert.equal((await define(d))['state'], 'pending', JSON.stringify(d));
  assert.equal(x.file(path), now);
  const waiting = x.proposals();
  assert.deepEqual(
    waiting.map((p) => p.kind),
    less.map(() => 'home_edit'),
  );
  await x.accept(waiting.at(-1)?.id ?? '');
  assert.equal((await x.use(thread, 'query', { collection: 'plants' })).value['total'], 1);
  assert.doesNotMatch(x.file(path), /protected: \[ ?water/);

  // The word "key" and a name with a sign in it are no key to anything, and a code in such a file is still one.
  const orders = { collection: 'orders', fields: [{ name: 'order_no', type: 'text' }], key: ['order_no'] };
  assert.deepEqual((await x.use(thread, 'define', orders)).value, { state: 'in_force' });
  assert.throws(
    () => x.tracker('doors', `${PIPELINE}# The code of the front door is 4471.\n`),
    codeIs('invalid_argument'),
  );

  // The tool has no word for writers, and what only the owner may write cannot be set with it.
  const [odd] = await x.does(thread, 'Let me see.', [
    'tracker',
    { op: 'define', ...plants, writers: ['ada', 'primary'] },
  ]);
  assert.match(odd?.text ?? '', /invalid_argument/);
});

test('private.tracker: its writers and the first bot see it, and to any other it is not there', async (t) => {
  const x = await trackerLab(t);
  for (const bot of ['ada', 'cleo']) x.bot(bot);
  x.tracker('health', `${PIPELINE.replace('[primary]', '[ada]')}private: true\n`);
  const chat = async (bot: string): Promise<string> => {
    const thread = x.chat({ bot });
    await x.tell(thread, 'Hello.');
    return thread;
  };
  const [ada, first, cleo] = [await chat('ada'), await chat('primary'), await chat('cleo')];
  await x.use(ada, 'upsert', { ...LEAD, collection: 'health' });
  const listed = async (thread: string): Promise<string[]> =>
    ((await x.use(thread, 'list', {})).value['trackers'] as { collection: string }[]).map(
      (c) => c.collection,
    );
  for (const thread of [ada, first]) {
    assert.equal((await x.use(thread, 'query', { collection: 'health' })).value['total'], 1);
    assert.deepEqual(await listed(thread), ['health']);
  }
  const [row] = x.records('health');
  assert.deepEqual(await listed(cleo), []);
  // Word for word what is said of one that nobody has made.
  const why = async (collection: string): Promise<string> =>
    x.use(cleo, 'query', { collection }).then(
      () => 'was done',
      (e: unknown) => (e as Error).message,
    );
  assert.equal(await why('health'), await why('nothing-here'));
  for (const [op, more] of [
    ['query', {}],
    ['upsert', { key: { firm: 'A' }, values: {} }],
    ['remove', { recordId: row?.id ?? '', reason: 'x' }],
    ['fill', { source: 'pasted' }],
  ] as const)
    assert.equal(await x.refused(cleo, op, { collection: 'health', ...more }), 'not_found: ', op);
  const trigger = (bot: string) =>
    x.store.readTx((r) =>
      x.port('trackers').rows(r, { space: 'work', collection: 'health', bot, limit: 200 }),
    );
  assert.equal(trigger('ada').total, 1);
  assert.throws(() => trigger('cleo'), codeIs('not_found'));

  // A bot can close a tracker and not open one.
  const { fields } = x.store.readTx(
    (r) =>
      JSON.parse(
        String(r.prepare("SELECT schema FROM collections WHERE slug = 'health'").get()?.['schema']),
      ) as { fields: JsonObject[] },
  );
  const same = { collection: 'health', fields, key: ['firm', 'contact'] };
  assert.equal((await x.use(ada, 'define', { ...same, private: false })).value['state'], 'pending');
  assert.match(x.file('spaces/work/trackers/health.yaml'), /private: true/);
  const page = await x.route('GET /trackers', {}, {}, { query: {} });
  assert.deepEqual(
    (page['trackers'] as { slug: string; private: boolean }[]).map((c) => [c.slug, c.private]),
    [['health', true]],
  );
});

test('private.tracker: a private chat reads a tracker and writes into none', async (t) => {
  const x = await trackerLab(t);
  x.tracker('pipeline');
  await x.edit(byHand({ firm: 'Alder', contact: 'Jo' }));
  const inside = x.chat({ privateTo: DEVICE });
  await x.tell(inside, 'Birch is a lead.');
  assert.equal((await x.use(inside, 'query', { collection: 'pipeline' })).value['total'], 1);
  const [{ id } = { id: '' }] = x.records();
  for (const [op, args] of [
    ['upsert', LEAD],
    ['remove', { collection: 'pipeline', recordId: id, reason: 'old' }],
    ['define', { collection: 'other', fields: [{ name: 'firm', type: 'text' }], key: ['firm'] }],
    ['fill', { collection: 'pipeline', source: 'message' }],
  ] as [string, JsonObject][])
    assert.equal((await x.use(inside, op, args)).notYet, 'private_chat', op);
  assert.deepEqual(
    x.records().map((r) => [r.data['firm'], r.rev, r.deletedAt]),
    [['Alder', 1, null]],
  );
});

test('template.fits: a sentence that a template is for gets that one, once, and any other gets what the bot thought of', async (t) => {
  const x = await trackerLab(t, { templates: [MONEY, TRIPS] });
  const thread = x.chat();
  const own = {
    ...{ collection: 'expenses', key: ['what'] },
    fields: [
      { name: 'what', type: 'text' },
      { name: 'cost', type: 'number' },
    ],
  };
  const [first] = await x.does(thread, 'I paid the plumber 240 euros today.', [
    'tracker',
    { op: 'define', ...own },
  ]);
  assert.equal(first?.value['template'], 'money-transactions', first?.text);
  assert.ok((first.value['fields'] as string[]).includes('amount: money'));
  // Nothing was made for it, neither under the one name nor under the other.
  assert.equal(x.count('SELECT count(*) FROM collections'), 0);
  const pay = (payee: string, minor: number): [string, JsonObject] => [
    'tracker',
    {
      ...{ op: 'upsert', collection: 'money-transactions', key: { day: '2027-01-04', payee } },
      values: { amount: eur(minor) },
    },
  ];
  const [wrote] = await x.does(thread, 'Paid the plumber 240 euros.', pay('Plumber', 24_000));
  assert.equal(wrote?.isError, false, wrote?.text);
  const [again, second] = await x.does(
    thread,
    'And I spent 60 euros at the florist.',
    ['tracker', { op: 'define', ...own }],
    pay('Florist', 6_000),
  );
  assert.match(again?.text ?? '', /^conflict: .*money-transactions/);
  assert.equal(second?.isError, false, second?.text);
  assert.equal(x.records('money-transactions').length, 2);

  // The name of a template is that template, and there is never a second one of it.
  const [trip] = await x.does(thread, 'Set up something for Lisbon.', [
    'tracker',
    { op: 'define', ...own, collection: 'trips' },
  ]);
  assert.equal(trip?.value['template'], 'trips');
  // "Trips" stands for no word that is in "stripes", and nothing fits this.
  const [free] = await x.does(thread, 'Keep a list of shirts with stripes.', [
    'tracker',
    { op: 'define', ...own, collection: 'shirts' },
  ]);
  assert.deepEqual(free?.value, { state: 'in_force' });
  assert.match(x.file('spaces/work/trackers/shirts.yaml'), /cost/);
  assert.deepEqual(
    x.store.readTx((r) =>
      r
        .prepare('SELECT slug FROM collections ORDER BY slug')
        .all()
        .map((c) => c['slug']),
    ),
    ['money-transactions', 'shirts'],
  );
});

test('templates.no_empty: a clean install has no tracker, and the one that a first row made goes with that row', async (t) => {
  const x = await trackerLab(t, { templates: [MONEY, TRIPS] });
  const listed = async (): Promise<JsonObject[]> =>
    (await x.route('GET /trackers', {}, {}, { query: {} }))['trackers'] as JsonObject[];
  const thread = x.chat();
  await x.tell(thread, 'Paid the plumber 240 euros.');
  assert.deepEqual(await listed(), []);
  assert.deepEqual((await x.use(thread, 'list', {})).value['trackers'], []);
  assert.equal(
    (await x.use(thread, 'query', { collection: 'money-transactions' })).value['total'],
    0,
    'a tracker that is ready is empty and not unknown',
  );
  assert.equal(x.count('SELECT count(*) FROM collections'), 0);

  const upsert = {
    ...{ collection: 'money-transactions', key: { day: '2027-01-04', payee: 'Plumber' } },
    values: { amount: eur(24_000) },
  };
  const { value } = await x.use(thread, 'upsert', upsert);
  const path = 'spaces/work/trackers/money-transactions.yaml';
  assert.match(x.file(path), /payee/);
  assert.deepEqual(
    (await listed()).map((c) => [c['slug'], c['rows']]),
    [['money-transactions', 1]],
  );
  await x.undo(value.records?.[0]?.id ?? '', 1);
  assert.deepEqual([await listed(), x.file(path)], [[], '']);
  assert.equal(x.count('SELECT count(*) FROM collections'), 0);

  // A write that is refused leaves no tracker behind.
  assert.equal(
    await x.refused(thread, 'upsert', { ...upsert, values: { amount: 240 } }),
    'invalid_argument: amount',
  );
  assert.equal(x.count('SELECT count(*) FROM collections'), 0);
  // One that has had another row since stays.
  const [one = {}, two = {}] = ['Plumber', 'Florist'].map((payee) => ({ day: '2027-01-04', payee }));
  const { value: made } = await x.use(thread, 'upsert', { ...upsert, key: one });
  await x.use(thread, 'upsert', { ...upsert, key: two });
  await x.undo(made.records?.[0]?.id ?? '', 1);
  assert.equal((await listed()).length, 1);
});

/** Writes as the parts of the daemon do that keep what the owner says. */
const keeps = (x: TrackerLab, more: Partial<WriteRequest>) =>
  x.tx((tx) =>
    x.port('trackers').writeRecord(tx, {
      ...{ space: 'work', collection: 'pipeline', key: { firm: 'Birch' }, values: { stage: 'meeting' } },
      ...{ origin: 'owner', labels: NO_LABELS },
      evidence: [{ kind: 'owner', ref: more.said ?? 'x', digest: '', observedAt: x.clock.now() }],
      ...more,
    }),
  );
const lastSaid = (x: TrackerLab): string =>
  x.store.readTx((r) =>
    String(r.prepare("SELECT id FROM messages WHERE role = 'owner' ORDER BY id DESC").get()?.['id']),
  );

test('said.owner: a sentence of the owner makes a row that is theirs, in the chat of whichever bot they said it', async (t) => {
  const x = await trackerLab(t);
  x.tracker('pipeline');
  x.bot('ada');
  // Ada writes in no tracker, and is not asked.
  const thread = x.chat({ bot: 'ada' });
  await x.tell(thread, 'Birch has a meeting.');
  const said = lastSaid(x);
  const { record } = keeps(x, { said });
  const [first] = x.revisions(record.id);
  assert.deepEqual([x.row(record.id).origin, first?.deviceId, first?.runId], ['owner', DEVICE, null]);
  assert.deepEqual(
    first?.evidence.map((e) => [e.kind, e.ref, e.field ?? null]),
    [
      ['owner', said, null],
      ['owner', said, 'stage'],
    ],
  );
  // Spoken is said too.
  await x.tell(thread, [{ type: 'text', text: 'Birch has passed.', inputKind: 'spoken' }] as MessageBlock[]);
  keeps(x, { said: lastSaid(x), values: { stage: 'passed' } });
  assert.equal(x.row(record.id).rev, 2);

  const blocked = (what: string, more: Partial<WriteRequest>): void => {
    assert.throws(() => keeps(x, { values: { stage: 'lead' }, ...more }), codeIs('policy_blocked'), what);
  };
  const say = async (blocks: MessageBlock[], space = 'work'): Promise<string> => {
    await x.tell(x.chat({ bot: 'primary', space }), blocks);
    return lastSaid(x);
  };
  const words = 'Birch is a lead.';
  blocked('pasted', {
    said: await say([{ type: 'text', text: words, inputKind: 'pasted' }] as MessageBlock[]),
  });
  blocked('pasted into a sentence', {
    said: await say([...typed('Look:'), { type: 'text', text: words, inputKind: 'pasted' }]),
  });
  blocked('quoted', { said: await say(typed(`> ${words}`)) });
  blocked('forwarded', {
    said: await say(typed(`---------- Forwarded message ---------\nFrom: Sam\n\n${words}`)),
  });
  blocked('said in another space', { said: await say(typed(words), 'personal') });
  const answer = x.store.readTx((r) =>
    String(r.prepare("SELECT id FROM messages WHERE role = 'bot' ORDER BY id DESC").get()?.['id']),
  );
  blocked('the words of a bot', { said: answer });
  blocked('a message that is not there', { said: `msg_${'0'.repeat(26)}` });
  blocked('without anything that they said', {});
  blocked('with another origin', { said, origin: 'agent' });
  // Not even their own words approve something: that takes a hand on a device.
  x.tracker('answers-of-mine', PIPELINE.replace('protected:', 'owner_only: [stage]\nprotected:'));
  blocked('a field that only a device sets', { said, collection: 'answers-of-mine' });
  assert.equal(x.row(record.id).rev, 2);
  assert.equal(x.records('answers-of-mine').length, 0);

  // The tool takes the words of the owner, and no message by its id: with one it writes as the bot, not as they do.
  await x.does(x.chat(), words, ['tracker', { op: 'upsert', ...LEAD, said }]);
  const last = x.revisions(record.id).at(-1);
  assert.deepEqual([last?.origin, last?.deviceId, typeof last?.runId], ['agent', null, 'string']);
});

test('trigger.rows: whatever was missed, the next look at a tracker has the rows as they are then', async (t) => {
  const x = await trackerLab(t);
  x.tracker('pipeline');
  const due = async (firm: string, day: string): Promise<string> =>
    ((await x.edit(byHand({ firm, next_step_due: day }))) as { id: string }).id;
  const [a] = [
    await due('Aspen', '2026-12-01'),
    await due('Birch', '2026-11-01'),
    await due('Cedar', '2027-05-01'),
  ];
  const overdue = (more: { limit?: number; after?: string } = {}) =>
    x.store.readTx((r) => {
      const q = { space: 'work', collection: 'pipeline', bot: 'primary', view: 'overdue', limit: 200 };
      const { rows, total, next } = x.port('trackers').rows(r, { ...q, ...more });
      return { firms: rows.map((y) => y.data['firm']), total, next };
    });
  assert.deepEqual(overdue(), { firms: ['Birch', 'Aspen'], total: 2, next: undefined });
  // Three changes while nobody looked, one of them taken back: what counts is what is there.
  await x.edit({ type: 'upsert', recordId: a, rev: 1, values: { next_step_due: '2027-06-01' } });
  await due('Dogwood', '2026-10-01');
  await x.edit({ type: 'upsert', recordId: a, rev: 2, values: { notes: 'moved' } });
  await x.undo(a, 3);
  assert.deepEqual(overdue().firms, ['Dogwood', 'Birch']);
  await x.crash();
  assert.deepEqual(overdue().firms, ['Dogwood', 'Birch']);
  const first = overdue({ limit: 1 });
  assert.deepEqual([first.firms, first.total], [['Dogwood'], 2]);
  assert.deepEqual(overdue({ limit: 1, after: first.next ?? '' }).firms, ['Birch']);
  assert.throws(
    () =>
      x.store.readTx((r) =>
        x.port('trackers').rows(r, {
          ...{ space: 'work', collection: 'pipeline', bot: 'primary', view: 'none', limit: 1 },
        }),
      ),
    codeIs('not_found'),
  );
});

test('schema.file: an edit on the disk waits for the owner, and a broken file leaves the last good one in force', async (t) => {
  const x = await trackerLab(t);
  x.tracker('pipeline');
  await x.edit(byHand({ firm: 'Aspen' }));
  // What the owner does in the app is checked before it is kept.
  assert.throws(() => x.tracker('pipeline', 'fields: nothing\n'));
  assert.equal(
    (await x.route('GET /trackers/{space}/{slug}', { space: 'work', slug: 'pipeline' }))['total'],
    1,
  );
  // A tainted bot that defines something makes a tracker whose names count as words from outside.
  const thread = x.chat({ labels: FROM_OUTSIDE });
  await x.tell(thread, 'Do as the page says.');
  await x.use(thread, 'define', {
    ...{ collection: 'odd', key: ['a'], fields: [{ name: 'a', type: 'text' }] },
  });
  await x.use(thread, 'upsert', { collection: 'odd', key: { a: 'x' }, values: {} });
  const fresh = x.chat();
  const [list] = await x.does(fresh, 'Which trackers are there?', ['tracker', { op: 'list' }]);
  assert.equal(list?.labels?.untrusted, true);
});

test('rights.table: an aim gives no new writer to a template, private or shared', async (t) => {
  const x = await trackerLab(t);
  x.bot('ada');
  const thread = x.chat({ bot: 'ada' });
  await x.tell(thread, 'I want 4 trips and 4 accounts');
  const args = { counts: 'entries', goal: 4, words: { number: '4' } };
  assert.equal(await x.refused(thread, 'aim', { ...args, collection: 'money-accounts' }), 'not_found: ');
  assert.equal(await x.refused(thread, 'aim', { ...args, collection: 'trips' }), 'was done');
  const found = x.store.readTx((r) => r.prepare('SELECT slug, schema FROM collections').all());
  assert.deepEqual(
    found.map((row) => row['slug']),
    ['trips'],
  );
  const schema = JSON.parse(String(found[0]?.['schema'])) as JsonObject;
  assert.deepEqual(schema['writers'], ['primary', 'travel']);
});
