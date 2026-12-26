import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ownParts, ownWords } from '../../src/policy/named-sites.ts';
import { addressesIn } from '../../src/web/address-record.ts';
import { Citations } from '../../src/web/citations.ts';
import { decoded } from '../../src/web/fetch/decode.ts';
import { isOnlyLinks, lifeOf } from '../../src/web/fetch/pipeline.ts';
import { charsetOf, isChallenge, kindOf } from '../../src/web/fetch/signals.ts';
import { tagsIn } from '../../src/web/fetch/tags.ts';
import { visible } from '../../src/web/fetch/visible.ts';
import { resultsOf } from '../../src/web/providers/source.ts';
import { isAllowed, rulesOf } from '../../src/web/robots.ts';

const MOST = 1_000_000;
const fill = (piece: string, start = '', end = ''): string =>
  start + piece.repeat(Math.ceil((MOST - start.length - end.length) / piece.length)) + end;

/** Texts made to let a pattern begin again and again. */
const HOSTILE: Record<string, string> = {
  dots: fill('.', 'https://a', 'x'),
  'many of dots': fill(`https://a${'.'.repeat(2000)}x `),
  brackets: fill(')', 'https://a/', 'x'),
  addresses: fill('https://a.example/b,c '),
  'addresses in one': fill('https://'),
  spaces: fill(' ', 'x', 'x'),
  tabs: fill('\t', '<title>', 'x'),
  letters: fill('a'),
  digits: fill('1 '),
  marks: fill('[s1', '', ''),
  'spaces in a mark': fill(' ', '[s1', ','),
  ticks: fill('`a'),
  fences: fill('```'),
  metas: fill('<meta charset '),
  'links that open': fill(']('),
  tags: fill('<a '),
  'tags of scripts': fill('<script '),
  'scripts one after the other': fill('<script></script >'),
  'values that open': fill('<a b=" '),
  'ends of pictures': fill('</svg>', '<svg>'.repeat(5000)),
  comments: fill('<!-- '),
  stars: fill('*a', 'user-agent: *\ndisallow: /', '$'),
  rules: fill('allow: /*a\n', 'user-agent: *\n'),
  ages: fill(' max-age =', 'max-age'),
};
const USES: Record<string, (s: string) => unknown> = {
  addressesIn,
  'the words of the owner': (s) => ownWords({ type: 'text', text: s, inputKind: 'typed' }),
  'the parts of the owner': (s) =>
    ownParts({ type: 'text', text: s, inputKind: 'typed' }).flatMap(addressesIn),
  'only links': isOnlyLinks,
  'the tags': (s) => [...tagsIn(s)].length,
  decoded: (s) => decoded(Buffer.from(s)),
  'signs of a challenge': (s) => isChallenge({}, s, null),
  'the kind': (s) => kindOf(s, Buffer.from(s)),
  'the charset': charsetOf,
  'the life': (s) => lifeOf({ 'cache-control': s }),
  visible,
  'a result': (s) => resultsOf([{ url: 'https://a.example/', title: s, snippet: s }], 'x', 1),
  'robots.txt': (s) => isAllowed(rulesOf(s) ?? [], `/${'a'.repeat(2000)}`),
  'marks of sources': (s) =>
    new Citations({ store: () => assert.fail(), blobs: () => assert.fail() }).render('r', `[s${s}`),
};

for (const [use, fn] of Object.entries(USES))
  test(`linear.${use}: a million hostile signs take less than a second`, () => {
    for (const [name, text] of Object.entries(HOSTILE)) {
      // The time of this process and not of the clock, so that a busy machine is no failure.
      const began = process.cpuUsage();
      fn(text);
      const { user, system } = process.cpuUsage(began);
      assert.ok((user + system) / 1000 < 1000, `${name}: ${Math.round((user + system) / 1000)} ms`);
    }
  });

test('linear.addresses: what they find is what it was', () => {
  const found = addressesIn(
    'See (https://a.example/b). [x](https://b.example/c), https://c.example/d?e=1...',
  );
  assert.deepEqual(found, [
    ...['https://a.example/b)', 'https://a.example/b', 'https://b.example/c)', 'https://b.example/c'],
    'https://c.example/d?e=1',
  ]);
  assert.deepEqual(addressesIn(`https://a.example/${'x'.repeat(3000)}`), []);
});
