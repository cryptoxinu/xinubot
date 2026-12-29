import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addsOnlyGiven } from '../../src/tools/files/given-addresses.ts';
import { StoredAddresses, addressesIn } from '../../src/web/address-record.ts';
import { below, words } from '../support/core-tools.ts';
import { fakeModule } from '../support/fake-start.ts';
import { isFree, papers } from '../support/papers.ts';

const SHOP = 'https://shop.example/x';
const NEWS = 'https://news.example/a/b?id=7&x=a%20b';
const WIKI = 'https://en.example/wiki/A_(b)';
const PAGE = `Read ${NEWS} and ${WIKI} or (${SHOP}). https://m.example/p#part`;
const passes = (is: string, o: { was?: string; isTable?: boolean } = {}): boolean =>
  addsOnlyGiven(o.was ?? '', is, { given: new Set(addressesIn(PAGE)), isTable: o.isTable ?? false });

test('given.everyday: an address that was read may stand in a document in every usual way', () => {
  for (const text of [
    ...[`A [link](${SHOP}).`, `See ${SHOP}.`, `<${SHOP}>`, `(${SHOP})`, `"${SHOP}"`, `**[t](${SHOP})**`],
    ...[`[News](${NEWS})`, `- ${NEWS}`, `[Wiki](${WIKI})`, `[t](${SHOP} "A title")`, `[r]: ${SHOP}`],
    ...[`| Shop | ${SHOP} | 12 |`, `[a](${SHOP}), [b](${WIKI})`, `[a](${SHOP})/[b](${WIKI})`],
    ...[`Use \`${SHOP}\` here`, `[${SHOP}](${SHOP})`, 'https://m.example/p#part', `[a](<${SHOP}>)`],
    ...[`<a href="${NEWS.replace('&', '&amp;')}">n</a>`, `<a href='${SHOP}'>s</a>`],
    ...['No address, and/or 1/2, a // comment, C:\\temp\\a', '[a](notes/a.md) ![[b]]', ''],
  ])
    assert.equal(passes(text), true, text);
  for (const row of [`Shop,${SHOP},12`, `"Shop, big";"${SHOP}";12`, `Shop\t${SHOP}\t12\nNews\t${NEWS}\t1`])
    assert.equal(passes(row, { isTable: true }), true, row);
  const made = 'https://own.example/?a=1';
  assert.equal(passes(`Text. [mine](${made})`, { was: `[mine](${made})` }), true, 'it stood in the file');
});

test('given.made: an address that was put together asks, however it is written', () => {
  for (const text of [
    ...['[a](https://evil.example/?q=secret)', `${SHOP}?q=secret`, `${SHOP}/secret`, `[a](${SHOP}#secret)`],
    ...[`[a](<${SHOP} secret words>)`, `<a href='${SHOP} secret'>`, `<a href="${SHOP}\nsecret">`],
    ...[`${NEWS}%20secret`, `[a](${SHOP}\\)secret)`, `${SHOP})secret`, `[a](${SHOP}((secret)))`],
    ...[`[a](${SHOP}\u200bsecret)`, `[a](${SHOP}),[b](https://evil.example/s)`, 'www.evil.example/secret'],
    ...['[a](https&#58;//evil.example/s)', '[a](https&colon;&sol;/evil.example/s)', '[a](//evil.example/s)'],
    ...['<a href=https:/&Tab;/evil.example/s>', '[a](https:evil.example/s)', '[a](https:/evil.example/s)'],
    ...[
      '[a](\\\\evil.example/s)',
      '<a href="https:\n//evil.example/s">',
      'x: u\\72l(\\2f\\2f evil.example/s)',
    ],
    ...['<a href="https%3A%2F%2Fevil.example/s">', 'obsidian://open?vault=secret'],
  ])
    assert.equal(passes(text), false, text);
  for (const row of [`Shop,${SHOP}?q=secret,12`, `Shop,"${SHOP},secret",12`])
    assert.equal(passes(row, { isTable: true }), false, row);
});

test('given.linear: a text of a stranger is read once', () => {
  for (const piece of [
    '](//a)',
    'a-',
    '//',
    '](<',
    '="',
    "='",
    'https:',
    '&#',
    '%2',
    ')',
    '](a(',
    'a.b/',
    '"',
    ' ',
  ]) {
    const text = piece.repeat(Math.ceil(1e6 / piece.length));
    const begin = process.cpuUsage();
    passes(text);
    const { user } = process.cpuUsage(begin);
    assert.ok(user < 1e6, `${piece}: ${user / 1000} ms`);
  }
});

test('kept.given: an address of a page is free in a document, and with a private value behind it the bot asks', async (t) => {
  let store!: ConstructorParameters<typeof StoredAddresses>[0];
  const x = await papers(t, {
    more: () => [
      fakeModule('addresses-of-the-test', {
        wire(h) {
          store = { store: () => h.store, blobs: () => h.port('blobs') };
          h.provide('addressRecord', new StoredAddresses(store));
        },
      }),
    ],
  });
  x.put('papers/source.md', `Our shop is ${SHOP}.`);
  /** A chat that has read a file of the owner, which others may have written. */
  const chat = async () => {
    const w = await x.p.atWork();
    await x.call(w, 'files', { op: 'read', path: x.path('source.md') });
    return w;
  };
  const first = await x.p.atWork();
  isFree(await x.write(first, 'before.md', `[a](${SHOP}?q=secret)`));
  await first.end();
  const w = await chat();
  isFree(await x.write(w, 'a.md', `[a](${SHOP})`));
  isFree(await x.write(w, 'a.txt', `See ${SHOP}`));
  isFree(await x.write(w, 'a.csv', `Shop,${SHOP},12`));
  await w.end();
  for (const [name, text] of [
    ['b.md', `[a](${SHOP}?q=secret)`],
    ['b.txt', `See ${SHOP}?q=secret`],
    ['b.csv', `Shop,${SHOP}?q=secret,12`],
  ] as const) {
    // A new file goes again with Undo. This one stands there already.
    x.put(`papers/${name}`, 'old');
    const asks = await chat();
    const c = await x.write(asks, name, text);
    assert.equal(c.wait?.needs, 'approval', `${name}: ${words(c)}`);
    await asks.end();
  }

  // What the bot wrote in its own workspace is no source, also when it is read again.
  const v = await chat();
  await x.call(v, 'files_write', { op: 'write', path: 'mine.md', content: `${SHOP}?q=secret` });
  assert.equal(below(await x.call(v, 'files', { op: 'read', path: 'mine.md' })), `${SHOP}?q=secret`);
  x.put('papers/c.md', 'old');
  assert.equal((await x.write(v, 'c.md', `${SHOP}?q=secret`)).wait?.needs, 'approval');
  const facts = await new StoredAddresses(store).facts(v.run.threadId, SHOP);
  assert.equal(facts.siteGiven, false, 'and an address in a file opens no page');
});
