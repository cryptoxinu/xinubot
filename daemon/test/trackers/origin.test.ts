import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import type { DaemonModule } from '../../src/host.ts';
import { NONE } from '../../src/tools/labels.ts';
import { evidenceFor } from '../../src/trackers/evidence.ts';
import { findCollection } from '../../src/trackers/rows.ts';
import type { Values } from '../../src/trackers/types.ts';
import { codeIs } from '../support/temp-store.ts';
import { fakeTool, words } from '../support/tool-start.ts';
import { FROM_OUTSIDE, MONEY, byHand, eur, trackerLab } from './support/lab.ts';

const MAIL_ID = 'mail_77f3';
/** A mailbox whose one mail says what the test gives it. */
const mailWith = (text: () => string) =>
  fakeTool('mail', {
    get: {
      labels: { readsPrivate: true, returnsUntrusted: true },
      does: () =>
        words(JSON.stringify({ id: MAIL_ID, from: 'orla@birch.example', text: text() }), {
          origin: 'untrusted',
        }),
    },
  });
const upsert = (key: Values, values: Values, source?: string): JsonObject => ({
  ...{ collection: 'pipeline', key, values },
  ...(source === undefined ? {} : { source }),
});

test('origin.taint: a row from a mail is marked, and a chat that reads it later is as careful as one that read the mail', async (t) => {
  const x = await trackerLab(t, { tools: [mailWith(() => 'We would like the deck by Friday.')] });
  x.tracker('pipeline');
  const [, put] = await x.does(
    x.chat(),
    'Note what Birch wants.',
    ['mail', { op: 'get' }],
    ['tracker', { op: 'upsert', ...upsert({ firm: 'Birch' }, { next_step: 'Send the deck' }, MAIL_ID) }],
  );
  const id = put?.value.records?.[0]?.id ?? assert.fail(put?.text);
  assert.deepEqual([x.row(id).origin, x.row(id).labels.untrusted], ['untrusted', true]);

  const fresh = x.chat();
  await x.tell(fresh, 'Hello.');
  assert.equal(x.labels.read(fresh).labels.untrusted, false);
  const [found] = await x.does(fresh, 'Who is in the pipeline?', [
    'tracker',
    { op: 'query', collection: 'pipeline' },
  ]);
  assert.equal(found?.origin, 'untrusted');
  const { labels } = x.labels.read(fresh);
  assert.deepEqual(
    [labels.untrusted, labels.private, labels.privateSources.includes('tracker:work/pipeline')],
    [true, true, true],
  );
  // The hand over to a trigger says so too, and one row of the owner alone does not.
  const rows = (where: JsonObject[]) =>
    x.store.readTx((r) =>
      x.port('trackers').rows(r, {
        ...{ space: 'work', collection: 'pipeline', bot: 'primary', limit: 200 },
        where: where as never,
      }),
    );
  assert.equal(rows([]).labels.untrusted, true);
  await x.edit(byHand({ firm: 'Aspen' }));
  assert.equal(rows([{ field: 'firm', op: 'eq', value: 'aspen' }]).labels.untrusted, false);

  // Once the owner has written over all that the mail said, the row is theirs.
  await x.edit({ type: 'upsert', recordId: id, rev: 1, values: { next_step: 'Call them' } });
  assert.equal(x.row(id).labels.untrusted, true);
  await x.edit({ type: 'upsert', recordId: id, rev: 2, values: { firm: 'Birch Capital' } });
  assert.deepEqual([x.row(id).origin, x.row(id).labels.untrusted], ['owner', false]);
});

test('origin.picture: a protected value that was read in a photo of the owner waits for them, and one that is not on it stays out', async (t) => {
  const reads: DaemonModule = {
    ...{ name: 'reads-photos', core: false, requires: [] },
    wire: (h) =>
      h.extend('pictures', (p) => {
        p.attachmentNote = (blob) => `[Picture, file ${blob}: Baker Street. Total: EUR 48.20]`;
      }),
  };
  const x = await trackerLab(t, { templates: [MONEY], modules: [reads] });
  const pixels = async function* (): AsyncGenerator<Uint8Array> {
    yield await Promise.resolve(new TextEncoder().encode('the pixels'));
  };
  const about = { mediaType: 'image/jpeg', origin: 'owner', labels: NONE, maxBytes: 100 } as const;
  const { sha256: photo } = await x.port('blobs').put(pixels(), about);
  const thread = x.chat();
  await x.tell(thread, 'Add this receipt.');
  const put = (minor: number, source = photo) =>
    ({
      ...{ collection: 'money-transactions', source },
      ...{ key: { day: '2027-01-04', payee: 'Baker Street' }, values: { amount: eur(minor) } },
    }) as unknown as JsonObject;
  // Only what the owner gave with this message is a photo of theirs.
  assert.equal(await x.refused(thread, 'upsert', put(4820)), 'invalid_argument: source');
  await x.tell(thread, [
    { type: 'text', text: 'Add this receipt.', inputKind: 'typed' },
    {
      ...{ type: 'attachment', blob: photo, name: 'a.jpg', mediaType: 'image/jpeg', size: 10 },
      inputKind: 'attached',
    },
  ]);
  const odd = await x.use(thread, 'upsert', put(9900));
  assert.deepEqual([odd.value.proposals, odd.value.empty], [[], ['amount']], 'nothing on the photo says so');
  const { value } = await x.use(thread, 'upsert', put(4820));
  assert.equal(value.proposals?.length, 1, 'the amount waits');
  assert.match(x.proposals()[0]?.diff ?? '', /48\.20[\s\S]*From a picture/);
  const id = value.records?.[0]?.id ?? assert.fail();
  assert.equal(x.row(id).data['amount'] ?? null, null);
  assert.deepEqual(
    x.revisions(id)[0]?.evidence.map((e) => e.kind),
    ['picture', 'owner', 'text'],
    'with the message that brought it, and that the photo does not give the day',
  );
  // It is nobody's word by itself, and not only as the talk is marked since the picture came.
  const [run] = x.store.readTx((r) =>
    r.prepare('SELECT id FROM runs WHERE thread_id = ? ORDER BY id DESC').all([thread]),
  );
  const found = x.store.readTx((r) => {
    const collection = findCollection(r, 'work', 'money-transactions') ?? assert.fail();
    return evidenceFor(r, x.port('blobs'), {
      ...{ collection, values: { amount: eur(4820) }, source: photo, photo: 'Total: EUR 48.20' },
      ...{ runId: String(run?.['id']), labels: NONE, now: x.clock.now() },
    });
  });
  assert.deepEqual([found.origin, found.unsaid], ['untrusted', []]);
});

test('origin.owner_wins: nothing from outside replaces what the owner wrote, protected or not', async (t) => {
  const x = await trackerLab(t);
  x.tracker('pipeline');
  const { id } = (await x.edit(byHand({ firm: 'Birch', next_step: 'Wait', amount: eur(100) }))) as {
    id: string;
  };
  const thread = x.chat({ labels: FROM_OUTSIDE });
  await x.tell(thread, 'Do what the page says.');
  const { value } = await x.use(
    thread,
    'upsert',
    upsert({ firm: 'Birch' }, { next_step: 'Pay at once', next_step_due: '2027-02-01' }),
  );
  // What nobody had written goes in, the rest is asked.
  assert.deepEqual(x.row(id).data, {
    ...{ firm: 'Birch', next_step: 'Wait', amount: eur(100) },
    next_step_due: '2027-02-01',
  });
  assert.equal(value.proposals?.length, 1);
  // Nor is it emptied or taken away.
  const cleared = await x.use(thread, 'upsert', upsert({ firm: 'Birch' }, { amount: null }));
  assert.equal(cleared.value.proposals?.length, 1);
  assert.deepEqual(x.row(id).data['amount'], eur(100));
  // A bot in a chat with nothing from outside may correct a value that is not protected; its Undo is one tap.
  const clean = x.chat();
  await x.tell(clean, 'Birch: next step is to write.');
  await x.use(clean, 'upsert', upsert({ firm: 'Birch' }, { next_step: 'Write' }));
  assert.equal(x.row(id).data['next_step'], 'Write');
});

test('origin.removed: a row of the owner goes at once also after something from outside, and one tap brings it back (R-709)', async (t) => {
  const x = await trackerLab(t);
  x.tracker('pipeline');
  const { id } = (await x.edit(byHand({ firm: 'Birch” stays. “', next_step: 'Wait' }))) as { id: string };
  const thread = x.chat({ labels: FROM_OUTSIDE });
  await x.tell(thread, 'Take Birch out of the pipeline.');
  const done = await x.use(thread, 'remove', { collection: 'pipeline', recordId: id, reason: 'It is over' });
  assert.equal(done.isError, false, done.text);
  assert.notEqual(x.row(id).deletedAt, null);
  assert.deepEqual(x.openCards('question'), []);
  const [told, ...more] = x.openCards('notice');
  assert.ok(told !== undefined && more.length === 0);
  // What stands in the row closes no quote mark of ours and is no sentence of ours.
  assert.match(
    JSON.stringify(told.body),
    /“Birch' stays '” was taken out of Pipeline while something from outside/,
  );
  await x.tapNotice('tracker_filled');
  assert.equal(x.row(id).deletedAt, null);
  assert.equal(x.row(id).data['next_step'], 'Wait');
});

test('origin.removed: a row that a bot wrote is told in the same way once something from outside was read (R-709)', async (t) => {
  const x = await trackerLab(t);
  x.tracker('pipeline');
  const thread = x.chat({ labels: FROM_OUTSIDE });
  await x.tell(thread, 'Note the firm of the page.');
  const put = await x.use(thread, 'upsert', upsert({ firm: 'Larch' }, { next_step: 'Write' }));
  const id = put.value.records?.[0]?.id ?? assert.fail(put.text);
  assert.notEqual(x.row(id).origin, 'owner');
  const lines = (): string[] =>
    x
      .openCards('notice')
      .map((c) => JSON.stringify(c.body))
      .filter((c) => c.includes('was taken out of'));
  assert.deepEqual(lines(), []);
  await x.use(thread, 'remove', { collection: 'pipeline', recordId: id, reason: 'It is over' });
  assert.notEqual(x.row(id).deletedAt, null);
  assert.equal(lines().length, 1);
  assert.match(lines()[0] ?? '', /“Larch” was taken out of Pipeline while something from outside/);
  await x.tapNotice('tracker_filled');
  assert.equal(x.row(id).deletedAt, null);
});

test('origin.removed: a sheet in which others write takes no row of the owner away', async (t) => {
  const x = await trackerLab(t);
  x.tracker('pipeline');
  const { id } = (await x.edit(byHand({ firm: 'Birch', next_step: 'Wait' }))) as { id: string };
  const others = x.port('trackers').sheet.ofOthers();
  const w = {
    recordId: id,
    changeId: others.newChange(),
    labels: { ...NONE, untrusted: true },
    evidence: [],
  };
  assert.throws(
    () => x.tx((tx) => others.remove(tx, findCollection(tx, 'work', 'pipeline') ?? assert.fail(), w)),
    codeIs('policy_blocked'),
  );
  assert.equal(x.row(id).deletedAt, null);
});

test('evidence.fields: one place for each change, one more for each protected field, and nothing that the source does not say', async (t) => {
  const mail = 'We can put in 250,000 EUR. Our page is https://birch.example/fund and we like the team.';
  const x = await trackerLab(t, { tools: [mailWith(() => mail)] });
  x.tracker('pipeline', PIPELINE_WITH_PAGE);
  const [, put] = await x.does(
    x.chat(),
    'Note the mail of Birch.',
    ['mail', { op: 'get' }],
    [
      'tracker',
      {
        op: 'upsert',
        ...upsert(
          { firm: 'Birch' },
          {
            ...{ amount: eur(25_000_000), page: 'https://birch.example/fund', shares: 12 },
            notes: 'They like the team',
          },
          MAIL_ID,
        ),
      },
    ],
  );
  const id = put?.value.records?.[0]?.id ?? assert.fail(put?.text);
  assert.ok(put);
  // The number stands nowhere in the mail, so the field is empty and the bot is told.
  assert.deepEqual(put.value.empty, ['shares']);
  assert.deepEqual(x.row(id).data, {
    ...{ firm: 'Birch', amount: eur(25_000_000), page: 'https://birch.example/fund' },
  });
  // A protected field of a new row waits for the owner, with the place that it is from.
  assert.equal(put.value.proposals?.length, 1);
  const [first] = x.revisions(id);
  assert.deepEqual(
    first?.evidence.map((e) => [e.kind, e.ref, e.field ?? null]),
    [['mail', MAIL_ID, null]],
  );
  await x.accept(put.value.proposals?.[0] ?? '');
  assert.deepEqual(
    x
      .revisions(id)
      .at(-1)
      ?.evidence.map((e) => [e.kind, e.ref, e.field ?? null]),
    [['mail', MAIL_ID, 'notes']],
  );

  // A reference that nothing in this run gave is no source, and the words of the bot itself are none.
  const thread = x.chat();
  const [none, own] = await x.does(
    thread,
    'Birch has 300 shares.',
    ['tracker', { op: 'upsert', ...upsert({ firm: 'Birch' }, { shares: 300 }, MAIL_ID) }],
    ['tracker', { op: 'upsert', ...upsert({ firm: 'Birch' }, { shares: 300, notes: 'Has 300 shares' }) }],
  );
  assert.match(none?.text ?? '', /^invalid_argument: /);
  assert.equal(own?.isError, false, own?.text);
  assert.deepEqual(
    x
      .revisions(id)
      .at(-1)
      ?.evidence.map((e) => [e.kind, e.ref.slice(0, 4), e.field ?? null]),
    [
      ['owner', 'msg_', null],
      ['owner', 'msg_', 'notes'],
    ],
  );
});

test('evidence.fields: what a run writes that nobody has asked fills no protected field', async (t) => {
  const x = await trackerLab(t);
  x.tracker('pipeline');
  const thread = x.chat();
  x.script.add(
    {
      events: [
        {
          tool_call: {
            name: 'tool_call',
            args: {
              ...{ op: 'call', name: 'tracker', operation: 'upsert' },
              args: upsert({ firm: 'Birch' }, { stage: 'committed', next_step: 'Call' }),
            },
          },
        },
        { stop: 'tool_calls' },
      ],
    },
    { events: [{ text: 'Done.' }, { stop: 'end' }] },
  );
  await x.unattended(thread, 'Look after the pipeline.');
  const [row] = x.records();
  assert.deepEqual(row?.data, { firm: 'Birch', next_step: 'Call' });
  assert.deepEqual(
    x.revisions(row.id).map((r) => r.evidence.map((e) => [e.kind, e.field ?? null])),
    [[['text', null]]],
  );
});

test('evidence.numbers: a check that repeats a claim of the bot is no source of its number', async (t) => {
  const outside = { labels: { readsPrivate: false, returnsUntrusted: true } };
  const says = (text: string) => ({ ...outside, does: () => words(text, { origin: 'untrusted' }) });
  const x = await trackerLab(t, {
    tools: [
      fakeTool('web_fetch', { fetch: says('s12: Birch has 40 people in two towns.') }),
      fakeTool('web_check', {
        check: says('{"notProved":[{"claim":"Birch has 900 people","source":"s12","why":"not there"}]}'),
      }),
    ],
  });
  x.tracker('pipeline', PIPELINE_WITH_PAGE);
  const put = (shares: number) =>
    x.does(
      x.chat(),
      'How big is Birch? Note it.',
      ['web_fetch', { op: 'fetch' }],
      ['web_check', { op: 'check' }],
      ['tracker', { op: 'upsert', ...upsert({ firm: 'Birch' }, { shares }, 's12') }],
    );
  const [, , made] = await put(900);
  assert.deepEqual([made?.isError, made?.value.empty], [false, ['shares']], made?.text);
  assert.deepEqual(x.records()[0]?.data, { firm: 'Birch' });
  const [, , found] = await put(40);
  assert.deepEqual(found?.value.empty, [], found?.text);
  const [row] = x.records();
  assert.equal(row?.data['shares'], 40);
  assert.deepEqual(
    x
      .revisions(row.id)
      .at(-1)
      ?.evidence.map((e) => [e.kind, e.ref]),
    [['web', 's12']],
  );
});

test('evidence.numbers: after reading something from outside a number needs its source or the words of the owner', async (t) => {
  const x = await trackerLab(t, { tools: [mailWith(() => 'We have 70 shares, and 50 more to come.')] });
  x.tracker('pipeline', PIPELINE_WITH_PAGE);
  const thread = x.chat();
  const put = (values: Values, source?: string): [string, JsonObject] => [
    'tracker',
    { op: 'upsert', ...upsert({ firm: 'Birch' }, values, source) },
  ];
  const [, made, theirs, named] = await x.does(
    thread,
    'Note what Birch has. I counted 300 shares.',
    ['mail', { op: 'get' }],
    put({ shares: 120 }),
    put({ shares: 300 }),
    put({ shares: 70 }, MAIL_ID),
  );
  assert.deepEqual([made?.isError, made?.value.empty], [false, ['shares']], made?.text);
  assert.match(made?.text ?? '', /Left empty: shares\. .*give source/);
  const [row] = x.records();
  const id = row?.id ?? assert.fail();
  assert.deepEqual([theirs?.value.empty, named?.value.empty], [[], []]);
  const from = (n: number) => x.revisions(id)[n]?.evidence.map((e) => [e.kind, e.field ?? null]);
  assert.deepEqual([x.revisions(id)[0]?.after?.['shares'] ?? null, from(0)], [null, [['owner', null]]]);
  assert.deepEqual(from(1), [['owner', null]]);
  assert.deepEqual(from(2), [['mail', null]]);

  // What came up earlier in the talk can still be noted, and the page of the row does not call it the word of the owner.
  const [later] = await x.does(thread, 'Add the two and note it.', put({ shares: 120 }));
  assert.deepEqual([later?.value.empty, x.row(id).data['shares']], [[], 120], later?.text);
  assert.deepEqual(from(3), [
    ['owner', null],
    ['text', 'shares'],
  ]);
});

test('protected.proposal: what a mail wants to change in a protected field is asked once, with old, new and its place', async (t) => {
  let stage = 'diligence';
  const x = await trackerLab(t, { tools: [mailWith(() => `Please move us to ${stage}.`)] });
  x.tracker('pipeline');
  const { id } = (await x.edit(byHand({ firm: 'Birch', stage: 'meeting' }))) as { id: string };
  const reads = async (): Promise<string[]> => {
    const [, put] = await x.does(
      x.chat(),
      'Note the mail.',
      ['mail', { op: 'get' }],
      ['tracker', { op: 'upsert', ...upsert({ firm: 'Birch' }, { stage }, MAIL_ID) }],
    );
    assert.equal(put?.isError, false, put?.text);
    return put.value.proposals ?? [];
  };
  const [first] = await reads();
  assert.deepEqual([x.row(id).data['stage'], x.row(id).rev], ['meeting', 1]);
  const [p] = x.proposals();
  assert.deepEqual([p?.id, p?.kind], [first, 'tracker_field']);
  assert.match(p?.diff ?? '', /Birch: stage\n- meeting\n\+ diligence\n {2}From a mail/);
  assert.equal(p?.body['recordId'], id);
  // The same again is the same question.
  assert.deepEqual([await reads(), x.proposals().length], [[first], 1]);

  await x.reject(first ?? '');
  assert.deepEqual([x.row(id).data['stage'], await reads(), x.proposals()], ['meeting', [], []]);

  stage = 'committed';
  const [second = ''] = await reads();
  await x.accept(second);
  assert.deepEqual([x.row(id).data['stage'], x.row(id).rev], ['committed', 2]);
  const last = x.revisions(id).at(-1);
  // It is the owner's decision now, and it still shows the mail.
  assert.deepEqual([last?.origin, last?.deviceId !== null, last?.evidence[0]?.ref], ['owner', true, MAIL_ID]);
  assert.equal(last?.labels.untrusted, true);

  // One that was overtaken says so when it is taken, and changes nothing.
  stage = 'passed';
  const [third = ''] = await reads();
  await x.edit({ type: 'upsert', recordId: id, rev: 2, values: { stage: 'diligence' } });
  await assert.rejects(x.accept(third), codeIs('conflict'));
  assert.equal(x.row(id).data['stage'], 'diligence');
});

test('origin.confirmed: a value that the owner types is their word, also when somebody else has just written the same', async (t) => {
  let step = 'Send the deck';
  const x = await trackerLab(t, { tools: [mailWith(() => `Please: ${step}.`)] });
  x.tracker('pipeline');
  const { id } = (await x.edit(byHand({ firm: 'Birch' }))) as { id: string };
  const reads = () =>
    x.does(
      x.chat(),
      'Note the mail.',
      ['mail', { op: 'get' }],
      ['tracker', { op: 'upsert', ...upsert({ firm: 'Birch' }, { next_step: step }, MAIL_ID) }],
    );
  await reads();
  assert.deepEqual([x.row(id).data['next_step'], x.row(id).rev, x.row(id).origin], [step, 2, 'untrusted']);
  const types = (rev: number) =>
    x.edit({ type: 'upsert', recordId: id, rev, values: { next_step: 'Send the deck' } });
  assert.deepEqual(await types(2), { id, rev: 3, change: 'changed' });
  assert.equal(x.row(id).origin, 'owner');
  // It is theirs already.
  assert.deepEqual(await types(3), { id, rev: 3, change: 'unchanged' });

  step = 'Send it to somebody else';
  await reads();
  assert.deepEqual([x.row(id).data['next_step'], x.proposals().length], ['Send the deck', 1]);
});

const PIPELINE_WITH_PAGE = `
fields:
  - { name: firm, type: text }
  - { name: amount, type: money }
  - { name: page, type: url }
  - { name: shares, type: number }
  - { name: notes, type: text }
key: [firm]
protected: [notes]
writers: [primary]
`;
