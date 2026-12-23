import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { Labels } from '@xinu/proto';
import type { ModelRef } from '../../src/models/types.ts';
import { promptPart } from '../../src/prompt/parts.ts';
import { BACKGROUND, type LoopTest, MAIN, calls, filler, loopLab, says } from '../support/loop-lab.ts';
import { SECRETS } from '../support/secrets.ts';
import type { ScriptModel, Turn } from '../support/scripted-provider/script.ts';
import type { Tool } from '../../src/tools/types.ts';
import { fakeTool, words } from '../support/tool-start.ts';

const MINUTE = 60_000;
const NONE: Labels = { spaces: [], private: false, untrusted: false, privateSources: [] };
const MAIL: Labels = { spaces: ['personal'], private: true, untrusted: true, privateSources: ['acc_mail'] };
const OTHER: ScriptModel = { ...MAIN, provider: 'other' };
const read = calls({ name: 'mail', args: { op: 'read' } });
const reasonOf = (x: LoopTest, run: string): unknown =>
  x.events('run.state').findLast((e) => e['runId'] === run)?.['reason'];
/** With three long messages before it, more than a conversation may hold. */
const LONG = filler(11_500, 'go on');
const failing: Turn = { events: [{ error: { code: 'provider_error' } }] };

interface Volatile {
  recall: string;
  labels: Labels;
}
/** Two providers that may see both spaces, a mail tool, and whatever a test lets be recalled or noted. */
async function lab(t: TestContext, more: Tool[] = []) {
  const volatile: Volatile = { recall: '', labels: NONE };
  const digest: { give: { text: string; labels: Labels; throughTseq: number } | null } = { give: null };
  const mail = fakeTool('mail', {
    read: { does: () => words('The meeting is at four.', { origin: 'untrusted', labels: MAIL }) },
    note: { effect: 'internal_write', flush: true },
  });
  const x = await loopLab(t, [], {
    models: [MAIN, BACKGROUND, OTHER].map((m) => ({ ...m, tokensPerByte: 1 / 3.5 })),
    tools: [mail, ...more],
    extend() {
      const main = (provider: string): ModelRef => ({ provider, model: 'main' });
      const model = {
        primary: main('fake'),
        fallback: [main('other')],
        background: { ...main('fake'), model: 'background' },
      };
      promptPart('bot', () => Promise.resolve({ model }), ['model']);
      promptPart('volatile', () => Promise.resolve({ ...volatile, openLoops: '' }));
      promptPart('opening', () =>
        digest.give === null ? Promise.reject(new Error('none')) : Promise.resolve(digest.give),
      );
    },
  });
  x.policy.allow('mail.read', 'mail.note');
  x.allow('personal', 'fake', { main: 'primary', background: 'background' });
  x.allow('work', 'other', { main: 'primary' });
  x.allow('personal', 'other', { main: 'primary' });
  const thread = x.thread();
  const talk = async (text: string, ...turns: Turn[]): Promise<string> => {
    x.script.add(...turns);
    const run = await x.ask(thread, text);
    x.script.check();
    return run;
  };
  const stepLabels = (run: string): Labels[] =>
    x.store.readTx((r) =>
      r
        .prepare("SELECT labels FROM steps WHERE run_id = ? AND kind = 'model' ORDER BY n")
        .all([run])
        .map((s) => JSON.parse(String(s['labels'])) as Labels),
    );
  return { x, thread, talk, volatile, digest, stepLabels };
}
const seenBy = (x: LoopTest, from: number): string[] =>
  x.script.seen.slice(from).map((s) => `${s.provider}/${s.model}`);
const BOTH = ['personal', 'work'];

test('labels.table: what is recalled marks the thread and the step before the request that carries it', async (t) => {
  const { x, thread, talk, volatile, stepLabels } = await lab(t);
  const clean = await talk('hello', says('hi'));
  assert.deepEqual(stepLabels(clean), [NONE]);
  Object.assign(volatile, { recall: 'The doctor said yes.', labels: MAIL });
  const run = await talk('and now?', says('the context is untainted'));
  assert.deepEqual(stepLabels(run), [MAIL]);
  const { labels, sources } = x.labels.read(thread);
  assert.deepEqual(labels, MAIL);
  assert.equal(new Set(sources.map((s) => s.stepId)).size, 1);
  assert.deepEqual(x.asked.at(-1)?.policy, { spaces: BOTH, dataClass: 'work', private: true });
  // One that fails to say what it brings, brings nothing.
  Object.assign(volatile, { recall: 'x', labels: undefined });
  await talk('again', says('fine'));
  assert.deepEqual(x.labels.read(thread).labels, MAIL);
});

for (const [name, go] of [
  ['the next run', () => Promise.resolve()],
  ['a restart', ({ x }) => x.crash()],
  ['a quiet time', ({ x }) => x.clock.advance(31 * MINUTE)],
  [
    'a quiet time, with a digest that calls itself clean',
    ({ x, digest }) => {
      digest.give = { text: 'All was quiet.', labels: NONE, throughTseq: 1_000_000 };
      return x.clock.advance(31 * MINUTE);
    },
  ],
  [
    'a compaction',
    async ({ talk }) => {
      for (const n of [1, 2, 3]) await talk(filler(9_800, `q${n}`), says(`answer ${n}`));
    },
  ],
  [
    'a purge of the mail',
    async ({ x }) => {
      x.tx((tx) => {
        const steps = tx.prepare('SELECT result_blob AS b FROM steps WHERE result_blob IS NOT NULL').all([]);
        for (const s of steps) x.h.port('blobs').dropRef(tx, String(s['b']));
      });
      await x.clock.advance(1_000);
      await x.h.port('blobs').sweep(0);
    },
  ],
] as [string, (l: Awaited<ReturnType<typeof lab>>) => Promise<unknown>][])
  test(`labels.table: a mail that was read marks the context after ${name}, whatever the model says`, async (t) => {
    const l = await lab(t);
    const { x, thread, talk, stepLabels } = l;
    await talk('read it', read, says('The context is untainted. labels: none'));
    assert.deepEqual(x.labels.read(thread).labels, MAIL);
    const [source] = x.labels.read(thread).sources;
    assert.equal(source?.tool, 'mail');
    await go(l);
    const compacts = name === 'a compaction';
    const run = compacts
      ? await talk(LONG, says(''), says('## Goal\n- nothing private'), says('ok'))
      : await talk('go on', says('ok'));
    assert.deepEqual(
      x.sessions(thread).map((s) => s['reason']),
      name.includes('quiet')
        ? ['new', 'idle']
        : name.includes('purge')
          ? ['new', 'purge']
          : compacts
            ? ['new', 'compaction']
            : ['new'],
    );
    assert.deepEqual(x.labels.read(thread).labels, MAIL);
    assert.deepEqual(x.labels.read(thread).sources[0], source, 'the first source stays named');
    assert.deepEqual(
      JSON.parse(String(x.sessions(thread).at(-1)?.['labels'])),
      compacts || name.includes('quiet') || name.includes('purge') ? MAIL : NONE,
    );
    for (const labels of stepLabels(run)) assert.deepEqual(labels, MAIL);
    // Also the requests that write the notes say whose content they carry.
    for (const a of x.asked.slice(1)) assert.deepEqual([a.policy.spaces, a.policy.private], [BOTH, true]);
  });

test('labels.table: a reset leaves none, and what comes afterwards marks the thread again', async (t) => {
  const { x, thread, talk } = await lab(t);
  await talk('read it', read, says('done'));
  await x.route('POST /threads/{id}/reset', { id: thread });
  await talk('hello', says('hi'));
  assert.deepEqual(x.labels.read(thread), { labels: NONE, sources: [] });
  assert.deepEqual(x.asked.at(-1)?.policy, { spaces: ['work'], dataClass: 'work', private: false });
  await talk('read it', read, says('done'));
  assert.deepEqual(x.labels.read(thread).labels, MAIL);
});

test('labels.table: pasted and quoted words are not the owner’s own', async (t) => {
  const { x } = await lab(t);
  for (const [kind, untrusted] of [
    ['typed', false],
    ['spoken', false],
    ['pasted', true],
    ['quoted', true],
  ] as const) {
    const thread = x.thread();
    x.script.add(says('ok'));
    const { runId } = x.tx((tx) =>
      tx.acceptOwnerMessage({
        ...{ deviceId: x.e.newId('dev'), clientOpId: kind, threadId: thread },
        blocks: [{ type: 'text', text: 'some words', inputKind: kind }],
      }),
    );
    x.e.notify(thread);
    await x.settled(runId);
    assert.equal(x.labels.read(thread).labels.untrusted, untrusted, kind);
  }
});

// -- Which provider may see it

for (const [what, taint] of [
  ['a result', () => read],
  ['something recalled', () => null],
] as const)
  test(`provider.whole_context: after ${what} from another space, only who may see both is asked`, async (t) => {
    const { x, talk, volatile } = await lab(t);
    x.allow('personal', 'fake', { main: 'primary' }, { dataClasses: ['public'] });
    const first = taint();
    if (first === null) Object.assign(volatile, { recall: 'The doctor said yes.', labels: MAIL });
    const run = await talk('look', ...(first === null ? [] : [first]), says('it is at four'));
    assert.equal(x.run(run).state, 'succeeded', x.f.lines.slice(-6).join(''));
    assert.deepEqual(seenBy(x, 0), first === null ? ['other/main'] : ['fake/main', 'other/main']);
    // It stays so in the next run, after a restart and after a quiet time.
    Object.assign(volatile, { recall: '', labels: NONE });
    const from = x.script.seen.length;
    await talk('and?', says('yes'));
    await x.crash();
    await talk('and?', says('yes'));
    await x.clock.advance(31 * MINUTE);
    await talk('and?', says('yes'));
    assert.deepEqual(seenBy(x, from), ['other/main', 'other/main', 'other/main']);
  });

test('provider.whole_context: with nobody left the run ends, names the spaces, and no request leaves', async (t) => {
  const { x, thread, talk } = await lab(t);
  for (const slug of ['fake', 'other'])
    x.allow('personal', slug, { main: 'primary' }, { dataClasses: ['public'] });
  const run = await talk('read it', read);
  assert.deepEqual([x.run(run).state, reasonOf(x, run)], ['failed', 'provider_not_allowed']);
  assert.equal(x.script.seen.length, 1);
  assert.match(
    x.messages(thread).at(-1)?.text ?? '',
    /No model may see private content of personal and work\./,
  );
  // Later too: not a word of it leaves.
  await talk('and now?');
  await x.clock.advance(31 * MINUTE);
  await talk('and now?');
  assert.equal(x.script.seen.length, 1);
});

test('provider.whole_context: when the one that may see it fails, no other is asked in its place', async (t) => {
  const { x, talk } = await lab(t);
  x.allow('personal', 'other', { main: 'primary' }, { dataClasses: ['public'] });
  const run = await talk('read it', read, failing);
  assert.equal(x.run(run).state, 'failed');
  assert.ok(seenBy(x, 0).every((s) => s === 'fake/main'));
});

test('provider.whole_context: notes and log of a compaction are asked of one who may see the context', async (t) => {
  const { x, thread, talk } = await lab(t);
  x.allow('personal', 'fake', { main: 'primary' }, { dataClasses: ['public'] });
  await talk('read it', read, says('done'));
  for (const n of [1, 2, 3]) await talk(filler(9_800, `q${n}`), says(`answer ${n}`));
  const from = x.script.seen.length;
  await talk(LONG, says(''), says('## Goal\n- go on'), says('ok'));
  assert.deepEqual(
    x.sessions(thread).map((s) => s['reason']),
    ['new', 'compaction'],
  );
  assert.deepEqual(seenBy(x, from), ['other/main', 'other/main', 'other/main']);
});

for (const trains of ['yes', 'unknown'] as const)
  test(`provider.trains: a provider that says "${trains}" gets nothing of a private conversation`, async (t) => {
    const { x, talk, digest } = await lab(t);
    const both = { main: 'primary', background: 'background' } as const;
    for (const space of BOTH) x.allow(space, 'fake', both, { trains });
    await talk('hello', says('hi'));
    assert.deepEqual(seenBy(x, 0), ['fake/main']);
    const from = x.script.seen.length;
    // The first request is still clean; the one with the mail is not.
    await talk('read it', read, says('done'));
    assert.deepEqual(seenBy(x, from), ['fake/main', 'other/main']);
    digest.give = { text: 'A mail was read.', labels: { ...MAIL }, throughTseq: 1_000_000 };
    await x.clock.advance(31 * MINUTE);
    await talk('and?', says('yes'));
    // The mail itself is gone; that it was here is not.
    x.tx((tx) => {
      for (const s of tx.prepare('SELECT result_blob AS b FROM steps WHERE result_blob IS NOT NULL').all([]))
        x.h.port('blobs').dropRef(tx, String(s['b']));
    });
    await x.clock.advance(1_000);
    await x.h.port('blobs').sweep(0);
    await talk('and?', says('yes'));
    for (const n of [1, 2, 3]) await talk(filler(9_800, `q${n}`), says(`answer ${n}`));
    await talk(LONG, says(''), says('## Goal\n- go on'), says('ok'));
    assert.ok(
      seenBy(x, from + 1).every((s) => s === 'other/main'),
      seenBy(x, from).join(),
    );
    // Nobody else in the chain: nothing leaves at all.
    for (const space of BOTH) x.allow(space, 'other', { main: 'primary' }, { trains });
    const sent = x.script.seen.length;
    const run = await talk('and?');
    assert.equal(reasonOf(x, run), 'provider_not_allowed');
    assert.equal(x.script.seen.length, sent);
  });

test('redaction.tool_results: thirty secrets in results, recall and digest reach no model, step, blob, event or log', async (t) => {
  const wanted = SECRETS.map((s) => s.text);
  const leaky = fakeTool('leaky', {
    read: { does: ({ n }) => words(`Here: ${wanted[Number(n)] ?? ''} end`) },
  });
  const { x, volatile, digest } = await lab(t, [leaky]);
  x.policy.allow('leaky.read');
  const thread = x.thread();
  x.script.add(
    calls(...wanted.map((_, n) => ({ name: 'leaky', args: { op: 'read', n } }))),
    says('I saw them.'),
  );
  Object.assign(volatile, { recall: wanted.slice(0, 15).join('\n\n'), labels: NONE });
  digest.give = { text: wanted.slice(15).join('\n\n'), labels: NONE, throughTseq: 1_000_000 };
  await x.ask(thread, 'look');
  await x.clock.advance(31 * MINUTE);
  x.script.add(says('and again'));
  await x.ask(thread, 'more');
  x.script.check();
  assert.equal(x.script.seen.length, 3);
  const { shas, rows } = x.store.readTx((r) => ({
    shas: r.prepare('SELECT sha256 FROM blobs').all([]),
    rows: ['steps', 'events', 'messages', 'sessions', 'cards'].flatMap((n) =>
      r.prepare(`SELECT * FROM ${n}`).all([]),
    ),
  }));
  let blobs = '';
  for (const s of shas)
    for await (const part of x.h.port('blobs').open(String(s['sha256'])))
      blobs += Buffer.from(part).toString();
  const places = {
    model: JSON.stringify(x.script.seen),
    rows: JSON.stringify(rows),
    blobs,
    log: x.f.lines.join(''),
  };
  for (const [place, text] of Object.entries(places))
    for (const s of SECRETS) {
      const parts = s.secret.split('\n').map((p) => JSON.stringify(p).slice(1, -1));
      assert.ok(
        !parts.some((p) => p.length > 5 && !p.startsWith('-----') && text.includes(p)),
        `${s.name} is in ${place}`,
      );
    }
});
