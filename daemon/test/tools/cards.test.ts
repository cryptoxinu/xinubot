import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import type { DigestCard, JsonObject, Labels, MessageBlock, QuestionCard } from '@xinu/proto';
import { jobs } from '../../src/engine/registry.ts';
import { policyModule } from '../../src/policy/module.ts';
import type { Tx } from '../../src/store/index.ts';
import { cardAnswers } from '../../src/gateway/ports.ts';
import { botCards, registerBotCard } from '../../src/tools/bot-cards.ts';
import { made as cardMade } from '../../src/tools/cards/kinds.ts';
import {
  coreToolsModule,
  registerCardKind,
  registerDigestGaps,
  registerFilePreview,
} from '../../src/tools/core-tools.ts';
import { sha256 } from '../../src/tools/files/hash.ts';
import { textAt } from '../../src/tools/files/parts.ts';
import { below, coreTools, refusedWith, said, words } from '../support/core-tools.ts';
import { rest, until } from '../support/engine-start.ts';
import { calls, loopLab, says, textOf } from '../support/loop-lab.ts';
import { ON_MAC } from '../support/sandbox-lab.ts';
import { DEVICE, NO_LABELS, typed } from '../support/temp-store.ts';

const HOUR = 60 * 60_000;

/** The owner has answered: what the gateway makes of the card. Its route is tried in `test/runtime/daemon.test.ts`. */
function answerCard(t: Tx, id: string, answer: string): void {
  const row = t.prepare('SELECT body, state FROM cards WHERE id = ?').get([id]);
  assert.equal(row?.['state'], 'open');
  const body = { ...(JSON.parse(String(row['body'])) as QuestionCard), answer };
  t.updateCard(id, { body, state: 'resolved', resolvedBy: DEVICE });
}

/** The real loop and policy, a scripted model, and the tools of this lane without the shell. */
async function loop(t: TestContext, extend: () => void = () => undefined) {
  let root = '';
  const x = await loopLab(t, [], {
    extend,
    policy(dir) {
      root = dir.root;
      return policyModule({ dir });
    },
    modules: [
      coreToolsModule({
        get folder() {
          return root;
        },
        toTrash: () => Promise.reject(new Error('there is no Trash in this test')),
        quarantined: () => Promise.resolve(false),
      }),
    ],
  });
  const question = (): { id: string; state: string; body: QuestionCard } => {
    const row = x.store.readTx((r) =>
      r.prepare("SELECT id, state, body FROM cards WHERE kind = 'question' ORDER BY id DESC").get(),
    );
    const body = JSON.parse(String(row?.['body'])) as QuestionCard;
    return { id: String(row?.['id']), state: String(row?.['state']), body };
  };
  // A result is JSON within the JSON of the request.
  const lastResult = (): string => textOf(x.script.seen.at(-1)).replace(/\\+"/g, '"');
  return { x, question, lastResult, root: () => root };
}
const ask = (args: JsonObject) => calls({ name: 'ask_owner', args: { op: 'ask', ...args } });

test('question-restart: a question waits through a restart, and its answer is what the owner said', async (t) => {
  const { x, question, lastResult } = await loop(t);
  const thread = x.thread();
  x.script.add(ask({ prompt: 'Which day?', options: ['Friday', 'Monday'] }));
  const id = await x.ask(thread, 'Book the room');
  assert.deepEqual([x.run(id).state, x.run(id).needs], ['needs_owner', 'question']);
  await x.crash();
  assert.deepEqual([question().state, x.run(id).state], ['open', 'needs_owner']);

  x.script.add(says('Booked for Friday'));
  x.tx((tx) => answerCard(tx, question().id, 'Friday'));
  await rest();
  await x.settled(id);
  assert.equal(x.run(id).state, 'succeeded');
  assert.match(lastResult(), /"status":"answered","option":"Friday"/);
  assert.equal(question().body.answer, 'Friday');
  const approvals = x.store.readTx((r) => r.prepare('SELECT 1 FROM approvals').all());
  assert.deepEqual(approvals, [], 'an answer approves nothing');
});

test('question: a message instead of an answer closes the card, and no time does', async (t) => {
  const { x, question, lastResult } = await loop(t);
  const thread = x.thread();
  x.script.add(ask({ prompt: 'Which day?' }));
  const id = await x.ask(thread, 'Book the room');
  x.script.add(says('Then not'));
  x.say(thread, 'Forget about the room');
  await rest();
  await x.settled(id);
  assert.equal(question().state, 'superseded');
  assert.match(lastResult(), /"status":"cancelled"/);

  x.script.add(ask({ prompt: 'And the car?' }));
  const second = await x.ask(thread, 'Book a car');
  for (const hours of [25, 40 * 24]) {
    await x.clock.jump(hours * HOUR);
    await rest();
    assert.deepEqual([question().state, x.run(second).state], ['open', 'needs_owner'], `${hours} hours`);
  }
  x.script.add(says('The small one'));
  x.tx((tx) => answerCard(tx, question().id, 'A small one'));
  await rest();
  await x.settled(second);
  assert.equal(x.run(second).state, 'succeeded');
  assert.match(lastResult(), /"status":"answered","text":"A small one"/);
});

test('question: what is missing is a list that an app can act on', async (t) => {
  const { x, question } = await loop(t);
  const missing = [{ kind: 'connection', name: 'the calendar' }];
  x.script.add(ask({ prompt: 'I cannot see your calendar', missing }));
  await x.ask(x.thread(), 'When am I free?');
  assert.deepEqual(question().body.missing, missing);
});

type Loop = Awaited<ReturnType<typeof loop>>;
async function attach(x: Loop['x'], name: string, mediaType: string, text: string): Promise<MessageBlock> {
  const data = Buffer.from(text);
  const { sha256: blob } = await x.h.port('blobs').put(
    // eslint-disable-next-line @typescript-eslint/require-await -- the store takes a stream
    (async function* () {
      yield data;
    })(),
    { mediaType, origin: 'owner', labels: NO_LABELS, maxBytes: 1000 },
  );
  return { type: 'attachment', blob, name, mediaType, size: data.length, inputKind: 'attached' };
}

test('attached: a file has the one name that the model was told, however long the sender made it', async (t) => {
  const { x, lastResult, root } = await loop(t);
  for (const [stem, end] of [
    ['r'.repeat(119), '.csv'],
    ['r'.repeat(251), '.csv'],
    ['ü中😀'.repeat(50), '.csv'],
    ['e\u0301'.repeat(120), '.csv'],
    ['no end '.repeat(36), ''],
  ] as const) {
    const text = `of ${stem.length} ${stem[0]}`;
    const thread = x.thread();
    x.script.add(says('Seen'));
    await x.sendBlocks(thread, [...typed('Look'), await attach(x, stem + end, 'text/csv', text)]);
    const at = /at (in\/[^\]]*?-[0-9a-f]{6}(?:\.csv)?)[\],]/.exec(textOf(x.script.seen.at(-1)))?.[1];
    assert.ok(at !== undefined && at.endsWith(end), textOf(x.script.seen.at(-1)));
    assert.ok(Buffer.byteLength(at) <= 200, at);
    // Side by side, as a model asks for them.
    x.script.add(
      calls(
        { name: 'files', args: { op: 'read', path: at } },
        { name: 'files', args: { op: 'list', path: 'in' } },
        { name: 'files', args: { op: 'read', path: at, limit: 1 } },
      ),
      says('Read'),
    );
    const run = await x.ask(thread, 'Read it');
    assert.ok(lastResult().includes(text), lastResult());
    assert.deepEqual(readdirSync(join(root(), 'workspaces', run, 'files/in')), [at.slice(3)]);
  }
});

test('attached: one that the bot has renamed or put away does not come back in that run', async (t) => {
  const { x, lastResult, root } = await loop(t);
  const thread = x.thread();
  const [a, b] = [await attach(x, 'a.csv', 'text/csv', 'aa'), await attach(x, 'b.csv', 'text/csv', 'bb')];
  const names = [a, b].map((f) =>
    f.type === 'attachment' ? `in/${f.name.replace('.', `-${f.blob.slice(0, 6)}.`)}` : '',
  );
  const list = calls({ name: 'files', args: { op: 'list', path: '.', depth: 3 } });
  x.script.add(
    list,
    calls({ name: 'files_write', args: { op: 'move', from: names[0] ?? '', to: 'in/renamed.csv' } }),
    calls({ name: 'files_write', args: { op: 'move', from: names[1] ?? '', to: 'kept.csv' } }),
    list,
    says('Done'),
  );
  await x.sendBlocks(thread, [...typed('Sort them'), a, b]);
  const [first] = readdirSync(join(root(), 'workspaces'));
  const files = join(root(), 'workspaces', first ?? '', 'files');
  assert.deepEqual(
    [readdirSync(join(files, 'in')), readdirSync(files)],
    [['renamed.csv'], ['in', 'kept.csv']],
  );
  assert.match(lastResult(), /renamed\.csv/);
  // A later run has a workspace of its own, where they lie as they came.
  x.script.add(calls({ name: 'files', args: { op: 'read', path: names[0] ?? '' } }), says('Yes'));
  await x.ask(thread, 'Read the first again');
  assert.match(lastResult(), /"text":"aa"|aa/);
});

test('not-read: attachments lie where the tools find them, and the model is told what nobody has read', async (t) => {
  const { x, lastResult } = await loop(t, () =>
    registerFilePreview('.docx', () => Promise.resolve(null), 'doc'),
  );
  const notes = await attach(x, '../my notes.txt', 'text/plain', 'milk and bread');
  const files = [
    notes,
    await attach(x, 'voice.m4a', 'audio/mp4', 'sound'),
    await attach(x, 'plan.docx', 'application/zip', 'PK'),
  ];
  const digest = notes.type === 'attachment' ? notes.blob : '';
  const read = calls({ name: 'files', args: { op: 'read', path: `in/my notes-${digest.slice(0, 6)}.txt` } });
  const list = calls({ name: 'files', args: { op: 'list', path: 'in' } });
  x.script.add(list, says('Three files'));
  const thread = x.thread();
  await x.sendBlocks(thread, [...typed('Look'), ...files]);
  const first = textOf(x.script.seen[0]);
  assert.match(
    first,
    /voice\.m4a, audio\/mp4, 5 bytes, at in\/voice-\w{6}\.m4a, not read: nothing here can watch a film or listen/,
  );
  assert.match(first, /plan-\w{6}\.docx, not read; doc reads it/);
  assert.match(first, /at in\/my notes-\w{6}\.txt, file/);
  // The path from that message still leads there in a later run, which has a workspace of its own.
  x.script.add(read, says('Milk'));
  await x.ask(thread, 'And what is in it?');
  assert.match(lastResult(), /milk and bread/);
  assert.deepEqual(x.labels.read(thread).labels.privateSources, ['attachment'], 'reading adds nothing');
});

test('card-origin: a card is of the bot, in its thread, with the labels of what it has read', async (t) => {
  const x = await coreTools(t);
  const w = await x.p.atWork();
  x.taint(w, { private: true, privateSources: ['mail:box'] });
  const cards = () =>
    x.p.read((r) =>
      r.prepare('SELECT id, kind, thread_id, created_by, labels, body FROM cards ORDER BY id').all(),
    );
  const send = (args: JsonObject) => x.call(w, 'send_card', args);

  await send({ op: 'text', markdown: '# Hello\n[a link](https://x.example)' });
  const made = said(
    await send({ op: 'progress', title: 'Moving', steps: [{ label: 'Pack', state: 'doing' }] }),
  );
  await send({
    ...{ op: 'progress', title: 'Moving', cardId: textAt(made, 'cardId') },
    steps: [{ label: 'Pack', state: 'done' }],
  });
  await send({ op: 'table', columns: ['a', 'b'], rows: [['1', '2']] });
  await x.call(w, 'files_write', { op: 'write', path: 'out.txt', content: 'result' });
  await send({ op: 'file', path: 'out.txt', name: 'Result.txt' });
  const all = cards();
  assert.deepEqual(
    all.map((c) => c['kind']),
    ['text', 'progress', 'table', 'file'],
  );
  for (const c of all) {
    assert.deepEqual([c['thread_id'], c['created_by']], [w.run.threadId, 'bot']);
    const labels = JSON.parse(String(c['labels'])) as typeof NO_LABELS;
    assert.deepEqual([labels.private, labels.untrusted], [true, true], String(c['kind']));
  }
  assert.match(String(all[1]?.['body']), /"done"/);
  await w.end();

  await t.test('no field makes it another card', async () => {
    const w = await x.p.atWork();
    const other = x.p.thread();
    const tries: [JsonObject, RegExp][] = [
      [{ op: 'approval', summary: 'x' }, /op/],
      [{ op: 'text', markdown: 'x', threadId: other }, /threadId/],
      [{ op: 'text', markdown: 'x', createdBy: 'engine' }, /createdBy/],
      [{ op: 'progress', title: 'x', steps: [], kind: 'approval' }, /./],
    ];
    for (const [args, why] of tries) refusedWith(await x.call(w, 'send_card', args), 'invalid_argument', why);
    await w.end();
    const w2 = await x.p.atWork();
    // The progress card of another conversation.
    const theirs = { op: 'progress', title: 'Mine now', cardId: textAt(made, 'cardId') };
    const r = await x.call(w2, 'send_card', { ...theirs, steps: [{ label: 'x', state: 'done' }] });
    assert.equal(r.isError, true, words(r));
    refusedWith(
      await x.call(w2, 'send_card', { op: 'table', columns: ['a', 'b'], rows: [['1']] }),
      'invalid_argument',
      /row 1 has 1 cells for 2/,
    );
    const trip = await x.call(w2, 'send_card', { op: 'trip', trip: 'x' });
    refusedWith(trip, 'not_found', /no row/);
    await w2.end();
  });
  await t.test('a file is shown only from where it may be read without asking', async () => {
    const w = await x.p.atWork();
    const path = x.put('loose/letter.txt', 'dear');
    refusedWith(await x.call(w, 'send_card', { op: 'file', path }), 'policy_blocked', /no folder/);
    await w.end();
  });
});

test('progress: a step has six states, a short note and one button of our own', async (t) => {
  const x = await coreTools(t);
  const w = await x.p.atWork();
  const show = (step: JsonObject) =>
    x.call(w, 'send_card', { op: 'progress', title: 'Cars', steps: [{ label: 'Rondo', ...step }] });
  const steps = () => x.p.cards('progress').at(-1)?.body['steps'];

  for (const step of [
    { state: 'waiting', note: '2nd in line' },
    { state: 'skipped', note: 'x'.repeat(80) },
    { state: 'failed', action: { kind: 'sign_in' } },
    { state: 'doing', action: { kind: 'open_computer' } },
  ]) {
    const r = await show(step);
    assert.equal(r.isError, false, words(r));
    assert.deepEqual(steps(), [{ label: 'Rondo', ...step }]);
  }
  // Where it really leads is what is stored, and so what the app shows.
  await show({ state: 'done', action: { kind: 'open_link', url: 'https://bücher.example/a b' } });
  assert.deepEqual(steps(), [
    {
      ...{ label: 'Rondo', state: 'done' },
      action: { kind: 'open_link', url: 'https://xn--bcher-kva.example/a%20b' },
    },
  ]);
  await w.end();
  const before = x.p.cards('progress').length;
  for (const [step, why] of [
    [{ state: 'todo', note: 'x'.repeat(81) }, /note/],
    [{ state: 'asleep' }, /state/],
    [{ state: 'todo', action: { kind: 'approve' } }, /action/],
    [{ state: 'todo', action: { kind: 'sign_in', url: 'https://x.example' } }, /takes no url/],
    [{ state: 'todo', action: { kind: 'open_link' } }, /whole web address/],
    [{ state: 'todo', action: { kind: 'open_link', url: 'shortcuts://run?name=x' } }, /whole web address/],
    [{ state: 'todo', action: { kind: 'open_link', url: 'https://bank.example@evil.example' } }, /password/],
    [{ state: 'todo', action: { kind: 'open_link', url: '/a' } }, /whole web address/],
  ] as const) {
    const w = await x.p.atWork();
    const args = { op: 'progress', title: 'Cars', steps: [{ label: 'Rondo', ...step }] };
    refusedWith(await x.call(w, 'send_card', args), 'invalid_argument', why);
    await w.end();
  }
  assert.equal(x.p.cards('progress').length, before);
});

test('progress: a card keeps its id, and an update puts each step in the place of the one before', async (t) => {
  const x = await coreTools(t);
  const w = await x.p.atWork();
  const show = async (steps: JsonObject[], more: JsonObject = {}): Promise<string> =>
    textAt(said(await x.call(w, 'send_card', { op: 'progress', title: 'Cars', steps, ...more })), 'cardId');
  const step = (label: string, state: string): JsonObject => ({ label, state });
  const cardId = await show([step('a', 'doing'), step('b', 'todo'), step('c', 'todo')]);
  for (const steps of [
    [step('a', 'done'), step('b', 'doing'), step('c', 'todo')],
    [step('a', 'done'), step('other words', 'done')],
  ]) {
    assert.equal(await show(steps, { cardId }), cardId);
    assert.deepEqual(
      x.p.cards('progress').map((c) => [c.id, c.body['steps']]),
      [[cardId, steps]],
    );
  }
});

test('card-kinds: another module adds one, and rule 27 holds for it', async (t) => {
  const schema = {
    ...{ type: 'object', properties: { words: { type: 'string', maxLength: 20 } } },
    ...{ required: ['words'], additionalProperties: false },
  };
  // The module of the views is not in this daemon, so the kind has no maker.
  const view = 'view';
  const x = await coreTools(t, {
    wire() {
      registerCardKind<{ words: string }>('view', {
        schema,
        run: ({ words }, ctx) => Promise.resolve(cardMade(ctx.cards.create('text', { markdown: words }))),
        card: {
          kind: view,
          check: (body) => typeof (body as JsonObject)['words'] === 'string',
          answered: () => 'final',
        },
      });
      for (const kind of ['approval', 'draft', 'notice', 'text'] as const)
        assert.throws(() => registerBotCard(kind, () => true), /has its maker already/);
      registerCardKind('help', { schema, effect: 'read', run: () => Promise.resolve(cardMade('none')) });
      for (const field of ['kind', 'threadId', 'createdBy', 'labels'])
        assert.throws(
          () =>
            registerCardKind('bad', {
              schema: { ...schema, properties: { [field]: { type: 'string' } } },
              run: () => Promise.reject(new Error('never')),
            }),
          /no bot says/,
        );
      assert.throws(
        () =>
          registerCardKind('bad', {
            schema: { type: 'object' },
            run: () => Promise.reject(new Error('never')),
          }),
        /must refuse/,
      );
    },
  });
  const tool = (await x.tools.find('send_card', {} as never)) ?? assert.fail();
  assert.deepEqual(Object.keys(tool.operations).toSorted(), [
    ...['digest', 'file', 'help', 'progress', 'table', 'text', 'trip', 'view'],
  ]);
  assert.equal(tool.operations['help']?.effect, 'read');
  assert.equal(cardAnswers.get(view)?.({} as never, {} as never, {}, {} as never), 'final');
  const put: unknown[] = [];
  const cards = botCards({
    ...{ runId: 'r', threadId: 't', labels: () => ({ private: true }) as Labels },
    commit: (fn) => fn({ putCard: (card: unknown) => String(put.push(card)) } as never),
  });
  assert.equal(cards.create(view, { words: 'hello', threadId: 'other', createdBy: 'engine' }), '1');
  assert.partialDeepStrictEqual(put, [
    { kind: view, threadId: 't', createdBy: 'bot', labels: { private: true } },
  ]);
  assert.throws(() => cards.create(view, { words: 1 }), /not the body of a view card/);
  assert.throws(() => cards.create('approval', {}), /no card of this kind/);
  const w = await x.p.atWork();
  x.taint(w, { private: true, privateSources: ['mail:box'] });
  await x.call(w, 'send_card', { op: 'view', words: 'hello' });
  const [card] = x.p.read((r) => r.prepare('SELECT thread_id, created_by, labels FROM cards').all());
  assert.deepEqual([card?.['thread_id'], card?.['created_by']], [w.run.threadId, 'bot']);
  assert.match(String(card?.['labels']), /"private":true/);
  refusedWith(
    await x.call(w, 'send_card', { op: 'view', words: 'x'.repeat(21) }),
    'invalid_argument',
    /words/,
  );
});

test('file.no_outward_refs: what a stranger could have written loads nothing when it is stored or shown', async (t) => {
  const x = await coreTools(t);
  const w = await x.p.atWork();
  x.taint(w);
  const page = '<h1>Sum</h1><img src="https://t.example/p.gif"><script src="//t.example/a.js"></script>';
  const wrote = said(await x.call(w, 'files_write', { op: 'write', path: 'sum.html', content: page }));
  assert.ok(Number(wrote['removed']) >= 2, JSON.stringify(wrote));
  assert.doesNotMatch(readFileSync(x.ws(w, 'sum.html'), 'utf8'), /t\.example\/(?:p|a)[^)]*["']/);
  await t.test(
    'what the owner asked for runs in a page of the bot, and not in one of a stranger',
    async () => {
      const chart = '<h1>Costs</h1><script>draw()</script><button onclick="draw()">Again</button>';
      const made = said(await x.call(w, 'files_write', { op: 'write', path: 'chart.html', content: chart }));
      assert.equal(made['removed'], undefined, JSON.stringify(made));
      const stands = readFileSync(x.ws(w, 'chart.html'), 'utf8');
      assert.ok(stands.endsWith(chart) && stands.includes("default-src 'none'"), stands);
      await x.placed(w, 'got.html', chart);
      const args = { op: 'edit', path: 'got.html', edits: [{ find: 'Costs', replace: 'Sums' }] };
      const expectedSha256 = sha256(Buffer.from(chart));
      const edited = said(await x.call(w, 'files_write', { ...args, expectedSha256 }));
      assert.equal(edited['removed'], 2, JSON.stringify(edited));
    },
  );
  await t.test('a page of the owner stays as it was beside the change', async () => {
    await x.addFolder(join(x.put('site/index.html', `${page}Shp`), '..'), 'write');
    const path = join(x.owner, 'site/index.html');
    const args = { op: 'edit', path, edits: [{ find: 'Shp', replace: 'Shop' }] };
    const c = await x.call(w, 'files_write', { ...args, expectedSha256: sha256(readFileSync(path)) });
    const done = c.wait === undefined ? c : await x.answer(w, c);
    assert.equal(said(done)['removed'], undefined, words(done));
    assert.equal(readFileSync(path, 'utf8'), `${page}Shop`);
  });
  // One that came past `files_write` is cleaned when it is shown.
  await x.placed(w, 'other.svg', '<svg><image href="https://t.example/p.png"/><text>Hi</text></svg>');
  const blob = textAt(said(await x.call(w, 'send_card', { op: 'file', path: 'other.svg' })), 'blob');
  let shown = '';
  for await (const part of x.p.port('blobs').open(blob)) shown += Buffer.from(part).toString();
  assert.ok(shown.includes('Hi') && !/href="https/.test(shown), shown);
  await w.end();
  const clean = await x.p.atWork();
  await x.call(clean, 'files_write', { op: 'write', path: 'own.html', content: page });
  assert.equal(readFileSync(x.ws(clean, 'own.html'), 'utf8'), page, 'its own page is left alone');
});

test('digest: an item names what a tool has returned, and a gap is said by code', async (t) => {
  let gap: { from: number; to: number } | null = null;
  const x = await coreTools(t, {
    wire: () =>
      registerDigestGaps((_run, from, to) =>
        gap === null || gap.to <= from || gap.from >= to ? [] : [{ source: 'mail', ...gap }],
      ),
  });
  const w = await x.p.atWork();
  await x.placed(w, 'inbox.txt', 'msg_77 from Sam: lunch?\nmsg_78 from Ann');
  await x.call(w, 'files', { op: 'read', path: 'inbox.txt' });
  // What the bot wrote itself is no source.
  await x.call(w, 'files_write', { op: 'write', path: 'mine.txt', content: 'msg_99' });
  await x.call(w, 'files', { op: 'read', path: 'mine.txt' });
  const item = (ref: string): JsonObject => ({
    ...{ title: 'Sam asks', summary: 'Complete. Lunch?', source: { kind: 'mail', ref } },
    ...{ asksOwner: true, actions: ['open', 'draft_reply'] },
  });
  const digest = (ref: string, range = { from: 100, to: 200 }) =>
    x.call(w, 'send_card', { op: 'digest', title: 'Today', range, leftOut: 0, items: [item(ref)] });
  const lastCard = (): DigestCard => x.p.cards('digest').at(-1)?.body as unknown as DigestCard;

  const good = said(await digest('msg_77'));
  assert.deepEqual([lastCard().range.gaps, good['gaps']], [[], undefined]);
  assert.deepEqual(good['itemIds'], [lastCard().items[0]?.id]);
  assert.deepEqual(
    lastCard().items[0]?.actions,
    ['open', 'dismiss'],
    'it names no conversation that can be answered',
  );
  for (const ref of ['msg_99', 'msg_7', 'invented'])
    refusedWith(await digest(ref), 'invalid_argument', /no tool of this run/);
  gap = { from: 50, to: 120 };
  const partly = said(await digest('msg_78'));
  assert.deepEqual(lastCard().range.gaps, [{ from: 100, to: 120 }]);
  assert.match(textAt(partly, 'note'), /Do not call it complete/);
  refusedWith(await digest('msg_77', { from: 200, to: 100 }), 'invalid_argument', /before/);
});

test('module-off: a canary that hangs takes only commands away', ON_MAC, async (t) => {
  let tries = 0;
  let late: ((worked: string[]) => void) | null = null;
  const x = await coreTools(t, {
    canary: () =>
      new Promise((resolve) => {
        tries += 1;
        late ??= resolve;
      }),
  });
  const w = await x.p.atWork();
  const called = x.call(w, 'shell', { op: 'run', command: 'ls' });
  await until('the canary is tried', () => tries > 0);
  await x.p.clock.advance(11_000);
  const off = await called;
  assert.equal(off.code, 'tool_failed', words(off));
  assert.match(words(off), /core-shell is off/);

  await x.call(w, 'files_write', { op: 'write', path: 'a.txt', content: 'works' });
  assert.equal(below(await x.call(w, 'files', { op: 'read', path: 'a.txt' })), 'works');
  const asked = await x.call(w, 'ask_owner', { op: 'ask', prompt: 'Go on?' });
  assert.equal(asked.wait?.needs, 'question');
  x.p.tx((tx) => answerCard(tx, x.p.cards('question')[0]?.id ?? '', 'yes'));
  const [ended] = await x.executor.resume({
    ...w.ctx,
    resumed: { ref: x.p.cards('question')[0]?.id ?? '', by: 'answer' },
  });
  assert.match(words(ended?.result ?? { content: [] }), /"status":"answered","text":"yes"/);

  // The first try ends when nobody waits for it any more.
  (late as ((worked: string[]) => void) | null)?.([]);
  await rest();
  assert.equal(await x.p.port('sandbox').available(), false);
});

test('module-off: where there is no sandbox nothing is started, and the rest works', async (t) => {
  const { platform } = process;
  t.after(() => Object.defineProperty(process, 'platform', { value: platform }));
  Object.defineProperty(process, 'platform', { value: 'linux' });
  const x = await coreTools(t);
  const w = await x.p.atWork();
  for (const command of ['ls', 'touch ran'])
    refusedWith(await x.call(w, 'shell', { op: 'run', command }), 'sandbox_unavailable', /Nothing was run/);
  assert.equal(existsSync(x.ws(w, 'ran')), false);
  await x.call(w, 'files_write', { op: 'write', path: 'a.txt', content: 'works' });
  assert.equal(below(await x.call(w, 'files', { op: 'read', path: 'a.txt' })), 'works');
});

test('workspace-sweep: old runs go, and one that may still go on keeps its files', async (t) => {
  const x = await coreTools(t);
  const [old, waits] = [await x.p.atWork(), await x.p.atWork()];
  for (const w of [old, waits]) await x.call(w, 'files_write', { op: 'write', path: 'a.txt', content: 'a' });
  await old.end();
  await waits.end({ state: 'needs_owner', needs: 'question', ref: 'crd_none', until: null });
  const left = join(x.p.f.dir.root, 'workspaces', 'run_00000000000000000000000000');
  await x.p.port('workspace').open('run_00000000000000000000000000');
  writeFileSync(join(left, 'files/x'), '');
  const sweep = jobs.get('workspace-sweep');
  assert.ok(sweep !== undefined);
  await sweep.fn();
  assert.deepEqual([existsSync(x.ws(old)), existsSync(x.ws(waits)), existsSync(left)], [true, true, false]);
  await x.p.clock.jump(8 * 24 * HOUR);
  await sweep.fn();
  assert.deepEqual([existsSync(x.ws(old)), existsSync(x.ws(waits))], [false, true]);
  assert.equal(sha256(readFileSync(x.ws(waits, 'a.txt'))), sha256(Buffer.from('a')));
});
