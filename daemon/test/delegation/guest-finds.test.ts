import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { documentsModule } from '../../src/documents/module.ts';
import { indexSource } from '../../src/find/index-source.ts';
import { dataDir } from '../../src/store/datadir.ts';
import { noteFiles } from '../../src/store/file-records.ts';
import { heldFile } from '../../src/tools/files/attachments.ts';
import { PlainRunner } from '../documents/support/runner.ts';
import { calls } from '../documents/support/talk.ts';
import { makePdf } from '../fixtures/workbooks/docs.ts';
import { Eyes, page } from '../pictures/support/eyes.ts';
import { FakeClock } from '../support/fake-clock.ts';
import { type Sent, active, kitchen, latest, shows, slowly, stored } from '../support/kitchen.ts';
import { until } from '../support/model-lab.ts';
import { ON_MAC } from '../support/sandbox-lab.ts';
import type { Seen, Turn } from '../support/scripted-provider/script.ts';
import { says } from '../support/strangers.ts';
import { NO_LABELS } from '../support/temp-store.ts';
import type { WholeDaemon } from '../support/whole-daemon.ts';

// A guest opens and finds no file but its own and those that it was given (1203, 1223), through the whole daemon.

const PRICE = 'canary-5512';
const LIST: Sent = {
  bytes: makePdf([[[50, 800, `The saffron costs ${PRICE} a gram.`]]]),
  ...{ name: 'Purchases.pdf', mediaType: 'application/pdf' },
};
const uses = (name: string, args: JsonObject): Turn => ({
  events: [{ tool_call: { name, args } }, { stop: 'tool_calls' }],
});
const REMEMBERS = uses('memory', { op: 'search', query: 'saffron' });
const FINDS = uses('find_file', { op: 'search', query: { words: ['saffron'] } });
const READS = calls('doc', { op: 'read', source: { path: sha256Hex(LIST.bytes) }, part: 'text' });
const last = (s: Seen | undefined): string => JSON.stringify(s?.blocks.at(-1)).replaceAll('\\', '');

/** The cook's kitchen, in which a document that comes with a message is read for the search. */
const lab = async (t: TestContext, o: Parameters<typeof kitchen>[1]) => {
  const x = await kitchen(t, {
    ...o,
    swap: (m, folder) =>
      m.name === 'documents'
        ? documentsModule({ folder, ...(ON_MAC.skip ? { sandbox: new PlainRunner() } : {}) })
        : m,
  });
  assert.equal(await x.d.host.need('documents'), 'ready', latest(x.d));
  return {
    ...x,
    isIndexed: () =>
      until('the words of the document', () => {
        return x.d.rows('SELECT 1 FROM doc_files WHERE indexed_tag IS NOT NULL').length === 1;
      }),
  };
};

test('guest.file_found: a guest finds nothing of a file that it was not given, neither its words nor its name nor that there is one', async (t) => {
  const x = await lab(t, {
    host: [says('I keep it.')],
    chef: [
      ...[REMEMBERS, FINDS, says('I do not know.')],
      ...[REMEMBERS, says('It is dear.')],
      ...[REMEMBERS, says('I do not know any more.')],
    ],
  });
  const { d } = x;
  await x.callsWith('Keep this.', LIST);
  await x.isIndexed();

  // It lies in the talk from before, and nobody has given it to the guest.
  await x.calls('@Chef, what do you know of saffron?');
  const [, remembered, found] = x.chefs().map(last);
  assert.equal(x.chefs().length, 3, latest(d));
  assert.match(remembered ?? '', /"items":\[\]/);
  assert.match(found ?? '', /"found":false/);
  assert.match(found ?? '', /"place":"Your chats","state":"searched","found":0/);
  for (const s of x.chefs().map((c) => JSON.stringify(c.blocks)))
    assert.doesNotMatch(s, /canary-5512|Purchases|dfl_/);

  // Nor does a digest that it has from elsewhere lead there.
  const [run] = d.rows("SELECT id, thread_id FROM runs WHERE bot = 'chef' ORDER BY created_at");
  const [runId, threadId] = [String(run?.['id']), String(run?.['thread_id'])];
  const source = indexSource(
    {
      ...{ clock: d.host.clock, store: () => d.store, retriever: () => d.host.port('retriever') },
      ...{ contextOf: (id) => d.host.port('spaceContext').of(id), nameOf: (bot) => bot },
    },
    { runId, threadId, bot: 'chef', space: 'personal', askedBy: 'primary' },
  );
  const { signal } = new AbortController();
  assert.equal(await source.check(`blob:${sha256Hex(LIST.bytes)}`, signal), 'not_allowed');

  // With the file it finds what is in it, for that one call, as it reads it.
  await x.callsWith('@Chef, is it dear?', LIST, true);
  assert.match(last(x.chefs()[4]), /canary-5512/);
  await x.calls('@Chef, and what was the price?');
  assert.match(last(x.chefs()[6]), /"items":\[\]/);
});

/** The newest run of a bot, and where it works. */
const runOf = (d: WholeDaemon, bot: string): { runId: string; threadId: string } => {
  const run = d.rows('SELECT id, thread_id FROM runs WHERE bot = ? ORDER BY rowid DESC', bot)[0];
  return { runId: String(run?.['id']), threadId: String(run?.['thread_id']) };
};
const talkWith = async (d: WholeDaemon, bot: string): Promise<string> => {
  const { thread } = await d.phone.change('POST', '/threads', { bot, space: 'personal' });
  return (thread as { id: string }).id;
};

test('guest.file_shown: a guest neither opens nor finds a file that was only shown on a card of the talk', async (t) => {
  const x = await lab(t, {
    host: [READS, says('It is dear.')],
    chef: [READS, REMEMBERS, FINDS, says('I do not know.'), REMEMBERS, says('It is dear.')],
  });
  const { d, thread } = x;
  await shows(d, thread, LIST);
  assert.equal(await d.ask(thread, 'What does it say?'), 'succeeded', latest(d));
  assert.match(last(x.hosts()[1]), /canary-5512/, 'the bot of the talk opens it');
  await x.isIndexed();
  assert.deepEqual(d.rows('SELECT 1 FROM file_refs'), [], 'it is in no message');

  await x.calls('@Chef, what do you know of saffron?');
  const [, opened, remembered, found] = x.chefs().map(last);
  assert.equal(x.chefs().length, 4, latest(d));
  assert.match(opened ?? '', /no such file in this conversation/);
  assert.match(remembered ?? '', /"items":\[\]/);
  assert.match(found ?? '', /"place":"Your chats","state":"searched","found":0/);
  for (const s of x.chefs().map((c) => JSON.stringify(c.blocks)))
    assert.doesNotMatch(s, /canary-5512|Purchases|dfl_/);

  // The owner sends it along: then it is there for that call.
  await x.callsWith('@Chef, is it dear?', LIST, true);
  assert.match(last(x.chefs()[5]), /canary-5512/);
});

test('guest.picture_found: a guest finds nothing of what stands in a picture that it was not given', async (t) => {
  const eyes = new Eyes();
  const x = await lab(t, {
    host: [says('I keep it.'), REMEMBERS, says('It is dear.')],
    chef: [REMEMBERS, FINDS, says('I do not know.'), REMEMBERS, says('It is dear.')],
    ...{ sees: true, fixtures: eyes.fixtures },
  });
  const { d } = x;
  eyes.folder = dataDir(d.root).blobs;
  const { bytes } = eyes.picture({ text: page(`The saffron costs ${PRICE} a gram.`), coverage: 60 });
  const photo: Sent = { bytes, name: 'IMG_0007.png', mediaType: 'image/png' };
  await x.callsWith('Keep this.', photo);
  await until('the words of the picture', () => {
    return d.rows("SELECT 1 FROM chunks WHERE kind = 'document' AND path GLOB 'pic_*'").length > 0;
  });
  assert.equal(await d.ask(await d.thread(), 'What did the saffron cost?'), 'succeeded', latest(d));
  assert.match(last(x.hosts()[2]), /canary-5512/, 'the bot of the talk finds it');

  await x.calls('@Chef, what do you know of saffron?');
  assert.equal(x.chefs().length, 3, latest(d));
  assert.match(last(x.chefs()[1]), /"items":\[\]/);
  for (const s of x.chefs().map((c) => JSON.stringify(c.blocks))) assert.doesNotMatch(s, /canary-5512|pic_/);

  await x.callsWith('@Chef, is it dear?', photo, true);
  assert.match(last(x.chefs()[4]), /canary-5512/);
});

test('guest.file_ways: whichever way a file came to others, a guest has only its own', async (t) => {
  const x = await lab(t, { chef: [REMEMBERS, says('Soup.')] });
  const { d, thread } = x;
  await x.calls('@Chef, what do I cook?');
  const guest = runOf(d, 'chef');
  const [step] = d.rows('SELECT id FROM steps WHERE run_id = ?', guest.runId);
  const [bakers, chefs] = [await talkWith(d, 'baker'), await talkWith(d, 'chef')];
  let n = 0;
  const file = (): Sent => ({
    ...{ bytes: Buffer.from(`file ${++n}`), name: `file-${n}.txt`, mediaType: 'text/plain' },
  });
  const onCard = async (threadId: string, f = file()): Promise<string> => {
    await shows(d, threadId, f);
    return sha256Hex(f.bytes);
  };
  const byStep = async (threadId: string, f = file(), holder = `step ${n}`): Promise<string> => {
    const sha256 = await stored(d, f);
    d.store.tx((tx) => {
      noteFiles(tx, { holder, threadId, files: [sha256], origin: 'agent', labels: NO_LABELS });
    });
    return sha256;
  };
  const isOpen = (sha256: string, at: { runId?: string; threadId: string } = guest): boolean =>
    d.store.readTx((r) => heldFile(r, sha256, at)) !== null;

  // The talk that it was called into, and one of a bot that has nothing to do with it.
  for (const there of [thread, bakers])
    for (const way of [onCard, byStep]) {
      const sha256 = await way(there);
      assert.equal(isOpen(sha256), false, `${way.name} of ${there === thread ? 'the talk' : 'another'}`);
      assert.equal(isOpen(sha256, { threadId: there }), true, 'whoever has it there opens it');
    }
  // Its own talk, and what its own steps have brought up here.
  for (const own of [await onCard(chefs), await byStep(chefs), await byStep(guest.threadId)])
    assert.equal(isOpen(own), true);

  // A step of its own has read what the talk has: that was lent to it, for that run.
  const lent = file();
  await onCard(thread, lent);
  const sha256 = await byStep(guest.threadId, lent, String(step?.['id']));
  assert.equal(isOpen(sha256), true);
  assert.equal(isOpen(sha256, { threadId: guest.threadId }), false);
});

test('guest.file_beside: the bot of a talk is no guest in it when it is asked beside its work', async (t) => {
  const clock = new FakeClock();
  const x = await lab(t, {
    host: [slowly(1_000, 'The plan is ready.'), REMEMBERS, says('It is dear.')],
    chef: [REMEMBERS, says('I do not know.')],
    baker: [READS, says('It is dear.')],
    modelClock: clock,
  });
  const { d, thread } = x;
  // Another bot has read it for itself.
  const bakers = await talkWith(d, 'baker');
  await shows(d, bakers, LIST);
  assert.equal(await d.ask(bakers, 'What does it say?'), 'succeeded', latest(d));
  await x.isIndexed();
  await x.calls('@Chef, what do you know of saffron?');
  assert.match(last(x.chefs()[1]), /"items":\[\]/);

  await d.phone.send(thread, 'Plan the dinner.');
  await until('the bot is at work', () => x.hosts().length === 1);
  const side = await d.phone.send(thread, 'What did the saffron cost?', { beside: true });
  assert.equal(await d.settled(side['runId'] as string), 'succeeded', latest(d));
  assert.match(last(x.hosts()[2]), /canary-5512/, 'it finds there what it finds in every talk of its own');
  await clock.advance(1_000);
  await until('all is over', () => active(d).length === 0);
});

test('find.words: the bot of the talk finds the file by what stands in it, in every chat of its own', async (t) => {
  const x = await lab(t, {
    host: [says('I keep it.'), REMEMBERS, FINDS, says('It is your list of purchases.')],
    chef: [],
  });
  const { d } = x;
  await x.callsWith('Keep this.', LIST);
  await x.isIndexed();
  assert.equal(await d.ask(await d.thread(), 'What did the saffron cost?'), 'succeeded', latest(d));
  const [, , remembered, found] = x.hosts().map(last);
  assert.match(remembered ?? '', /canary-5512/);
  assert.match(found ?? '', /"found":true/);
  assert.match(found ?? '', /"name":"Purchases\.pdf"/);
  assert.match(found ?? '', /"why":\["content"/);
  assert.doesNotMatch(found ?? '', /canary-5512/, 'the search tells where it stands and not what');
});
