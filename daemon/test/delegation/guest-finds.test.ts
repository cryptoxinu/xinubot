import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { documentsModule } from '../../src/documents/module.ts';
import { indexSource } from '../../src/find/index-source.ts';
import { PlainRunner } from '../documents/support/runner.ts';
import { makePdf } from '../fixtures/workbooks/docs.ts';
import { type Sent, kitchen, latest } from '../support/kitchen.ts';
import { until } from '../support/model-lab.ts';
import { ON_MAC } from '../support/sandbox-lab.ts';
import type { Seen, Turn } from '../support/scripted-provider/script.ts';
import { says } from '../support/strangers.ts';

// A search shows a guest no more of a file than it may read (1203), through the whole daemon.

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
const last = (s: Seen | undefined): string => JSON.stringify(s?.blocks.at(-1)).replaceAll('\\', '');

/** The cook's kitchen, in which a document that comes with a message is read for the search. */
const lab = async (t: TestContext, o: { host: Turn[]; chef: Turn[] }) => {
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
