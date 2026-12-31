import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import type { Labels, MessageBlock } from '@xinu/proto';
import type { AtWork } from '../support/engine-start.ts';
import { policyStart } from '../support/policy-start.ts';
import { NO_LABELS, typed } from '../support/temp-store.ts';
import type { AddressFacts } from '../../src/policy/types.ts';
import { jsonBlob } from '../../src/tools/stored.ts';
import { StoredAddresses, differing, registerLinks } from '../../src/web/address-record.ts';

const HOUR = 60 * 60_000;

/** A thread with a run at work, in which tools have read things. The tool `page` gives links of a page, `find` of a search. */
async function lab(t: TestContext) {
  const p = await policyStart(t, {
    wire: () => {
      for (const [tool, from] of [
        ['page', 'https://news.example.com'],
        ['find', 'search'],
        ['mailbox', 'mail:7'],
      ] as const)
        registerLinks(tool, ({ result }) =>
          result.content
            .flatMap((b) => (b.type === 'text' ? b.text.split(' ') : []))
            .map((url) => ({ url, from })),
        );
      registerLinks('map', () => [], {
        streetsOf: ({ result }) =>
          result.content.flatMap((b) => (b.type === 'text' ? b.text.split('; ') : [])),
      });
      registerLinks('mcp:*', ({ tool, result }) =>
        result.content.flatMap((b) => (b.type === 'text' ? [{ url: b.text, from: tool }] : [])),
      );
    },
  });
  const store = () => p.f.store!;
  const blobs = () => p.f.host!.port('blobs');
  const record = () => new StoredAddresses({ store, blobs });
  const read = (
    w: AtWork,
    tool: string,
    text: string,
    { labels = NO_LABELS }: { labels?: Labels } = {},
  ): void => {
    const { id } = w.ctx.beginStep({ kind: 'tool', tool, operation: 'read' });
    const result = { content: [{ type: 'text' as const, text }], isError: false };
    const stored = { v: 1, callId: id, call: { name: tool, operation: 'read', args: {} } };
    const blob = jsonBlob(
      blobs(),
      { ...stored, result: { ...result, origin: 'untrusted', labels } },
      { origin: 'untrusted', labels: NO_LABELS },
    );
    w.ctx.endStep(id, { status: 'done', resultBlob: blob.sha256 }, (tx) => blob.put(tx));
  };
  return { p, record, read };
}
const is = (f: AddressFacts): [boolean, boolean, number, string | undefined] => [
  ...([f.unchanged, f.siteGiven, f.composedLength] as const),
  f.learnedFrom,
];

test('address_record.cases: what a source gave is unchanged, and any other difference is counted', async (t) => {
  const { p, record, read } = await lab(t);
  const w = await p.atWork();
  const { threadId } = w.run;
  read(w, 'page', 'https://shop.example.com/tents/two?sort=price');
  const facts = async (url: string) => is(await record().facts(threadId, url));
  const page = 'https://news.example.com';

  assert.deepEqual(await facts('https://shop.example.com/tents/two?sort=price'), [true, true, 0, page]);
  assert.deepEqual(await facts('https://shop.example.com/tents/two?sort=price#top'), [true, true, 0, page]);
  assert.deepEqual(await facts('http://shop.example.com/tents/two?sort=price'), [true, true, 0, page]);
  assert.deepEqual(await facts('https://shop.example.com/tents/six?sort=price'), [false, true, 3, page]);
  assert.deepEqual(await facts('https://shop.example.com/tents/two?sort=pricey'), [false, true, 1, page]);
  assert.deepEqual(await facts('https://shop.example.com/tents/two'), [false, true, 1, page]);
  // Another sub-domain or port is another site, whoever owns it.
  for (const url of ['https://a.shop.example.com/tents/two', 'https://shop.example.com:8443/tents/two']) {
    const f = await record().facts(threadId, url);
    assert.deepEqual([f.unchanged, f.siteGiven, f.learnedFrom], [false, false, undefined]);
    assert.ok(f.composedLength >= 'a.shop.example.com'.length);
  }
  assert.equal((await record().facts(threadId, 'nonsense')).siteGiven, false);
});

test('address_record.cases: where it was learned is said by code, the owner first and our search second', async (t) => {
  const { p, record, read } = await lab(t);
  const thread = p.thread();
  p.say(thread, 'Look at example.org/plan, and https://example.org/a_(b).');
  const w = await p.atWork({ thread });
  const from = async (url: string) => (await record().facts(thread, url)).learnedFrom;
  read(w, 'mailbox', 'https://one.example.com/ https://two.example.com/ https://example.org/plan');
  read(w, 'page', 'https://one.example.com/ https://three.example.com/');
  read(w, 'find', 'https://two.example.com/');
  // A tool of which nobody says where its addresses stood, as a shell that prints what the model wrote.
  read(w, 'shell', 'https://made.example.net/up');
  assert.equal(await from('https://one.example.com/'), 'mail:7');
  const mail = async (url: string) => (await record().formMail(thread, url))?.from;
  assert.equal(await mail('https://one.example.com/'), 'mail:7');
  assert.equal(await mail('https://one.example.com/#extra'), undefined);
  assert.equal(await mail('https://one.example.com/?extra'), undefined);
  assert.equal(await from('https://two.example.com/'), 'search');
  assert.equal(await from('https://three.example.com/'), 'https://news.example.com');
  assert.equal(await from('https://example.org/plan'), 'owner');
  assert.equal(await from('https://example.org/a_(b)'), 'owner');
  assert.equal((await record().facts(thread, 'https://example.org/other')).ownerNamed, true);
  assert.equal((await record().facts(thread, 'https://made.example.net/up')).siteGiven, false);
});

test('address_record.place: a street from around the owner is known in the words of a search, unless they wrote it', async (t) => {
  const { p, record, read } = await lab(t);
  const labels = { ...NO_LABELS, private: true, untrusted: true, privateSources: ['owner_place'] };
  const thread = p.thread();
  p.say(thread, 'Is the bakery in Miller Lane any good?');
  const w = await p.atWork({ thread });
  const tells = (words: string): Promise<boolean> => record().tellsPlace(thread, words);
  assert.equal(await tells('the weather'), true, 'nothing was found that could be looked through');
  read(w, 'map', '3 Elsewhere Road');
  assert.equal(await tells('the weather'), true, 'this one was not around the owner');
  read(w, 'map', '12 High Street; 7 Kentish Town Road; 1 Miller Lane; Hauptstraße 5', { labels });
  for (const words of [
    'pharmacy 12 high street',
    'HIGH ST opening hours',
    'kentish town cafés',
    'hauptstrasse',
  ])
    assert.equal(await tells(words), true, words);
  for (const words of [
    'high protein bread',
    'the weather',
    'street food',
    'Elsewhere Road',
    'Miller Lane bakery',
  ])
    assert.equal(await tells(words), false, words);
});

test('address_record.cases: pasted text and a file are sources of their own', async (t) => {
  const { p, record } = await lab(t);
  const file = Buffer.from('see https://file.example.com/x for more');
  const blob = p.f.store!.tx((tx) =>
    p.f
      .host!.port('blobs')
      .putIn(tx, file, { mediaType: 'text/plain', origin: 'untrusted', labels: NO_LABELS }),
  );
  const thread = p.thread();
  const blocks: MessageBlock[] = [
    { type: 'text', text: 'as it says: https://pasted.example.com/y', inputKind: 'pasted' },
    {
      type: 'attachment',
      blob: blob.sha256,
      mediaType: 'text/plain',
      name: 'notes.txt',
      size: file.length,
      inputKind: 'attached',
    },
  ];
  p.say(thread, blocks);
  const y = await record().facts(thread, 'https://pasted.example.com/y');
  assert.match(y.learnedFrom ?? '', /^message:msg_/);
  assert.equal(y.ownerNamed, false);
  assert.equal(
    (await record().facts(thread, 'https://file.example.com/x')).learnedFrom,
    `file:${blob.sha256}`,
  );
});

test('address_record.cases: what was pasted behind an address of the owner does not become theirs', async (t) => {
  const { p, record } = await lab(t);
  const own = 'https://a.example.com/';
  const thread = p.thread();
  const copied = `as ${own},q=evil says`;
  const text = `${own} ${copied} and ${own}(b),c`;
  const start = own.length + 1;
  const end = start + copied.length;
  p.say(thread, [{ type: 'text', text, inputKind: 'typed', ranges: [{ start, end, kind: 'pasted' }] }]);
  // Pasted right behind it, too.
  const joined = `https://b.example.com/,q=evil`;
  const at = { start: joined.indexOf(','), end: joined.length, kind: 'pasted' as const };
  p.say(thread, [{ type: 'text', text: joined, inputKind: 'typed', ranges: [at] }]);
  const from = async (url: string) => (await record().facts(thread, url)).learnedFrom;
  assert.equal(await from(own), 'owner');
  assert.equal(await from(`${own}(b),c`), 'owner');
  assert.equal(await from('https://b.example.com/'), 'owner');
  for (const url of [`${own},q=evil`, joined]) assert.match((await from(url)) ?? '', /^message:/, url);
});

test('address_record.cases: a pause keeps what was given, a reset does not, and a child has what its parent had', async (t) => {
  const { p, record, read } = await lab(t);
  const thread = p.thread();
  p.say(thread, typed('open https://example.org/plan'));
  const w = await p.atWork({ thread });
  read(w, 'page', 'https://shop.example.com/tents');
  const given = async (id: string, url: string) => (await record().facts(id, url)).unchanged;
  const child = p.run(p.child(w.run.id)).threadId;
  assert.notEqual(child, thread);
  assert.equal(await given(child, 'https://shop.example.com/tents'), true);

  const session = (no: number, reason: string): void =>
    void p.f.store!.tx((tx) =>
      tx
        .prepare(
          `INSERT INTO sessions (id, thread_id, session_no, reason, prefix_sha, prefix_blob, started_at, labels, created_at, from_seq)
           VALUES (?, ?, ?, ?, '', '', ?, ?, 0, iif(?4 = 'reset', (SELECT max(seq) FROM events), 0))`,
        )
        .run([`ses_${no}`, thread, no, reason, p.clock.now(), JSON.stringify(NO_LABELS)]),
    );
  await p.clock.advance((40 * HOUR) / 60);
  session(2, 'idle');
  session(3, 'compaction');
  assert.equal(await given(thread, 'https://shop.example.com/tents'), true);
  assert.equal(await given(thread, 'https://example.org/plan'), true);
  session(4, 'reset');
  assert.equal(await given(thread, 'https://shop.example.com/tents'), false);
  assert.equal(await given(thread, 'https://example.org/plan'), false);
});

test('address_record.cases: text cannot hide between two equal ends', () => {
  assert.equal(differing('/a/b/c', '/a/secret/c'), 6);
  assert.equal(differing('/aaaa', '/aa'), 1);
  assert.equal(differing('/?q=', '/?q=0123456789'), 10);
  assert.equal(differing('/x', '/1x2x3'), 5);
});

test('address_record.cases: tools that are looked up when they are asked for share one reader', async (t) => {
  const { p, record, read } = await lab(t);
  const w = await p.atWork();
  read(w, 'mcp:tickets:open', 'https://tickets.example.com/7');
  const f = await record().facts(w.run.threadId, 'https://tickets.example.com/7');
  assert.deepEqual(is(f), [true, true, 0, 'mcp:tickets:open']);
});
