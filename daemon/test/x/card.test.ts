import assert from 'node:assert/strict';
import { test } from 'node:test';
import { hasLink, isLong, looksOf, namesOthers, wouldRefuse } from '../../src/connectors/x/text.ts';
import { partsIn } from '../../src/outbound/series.ts';
import { isPosting, standing, xDesk } from '../support/x-desk.ts';

const length = (text: string): number => looksOf(text).length;

test('x.card: a post is as long as X counts it', () => {
  assert.equal(length('Hello garden'), 12);
  assert.equal(length('Grüße an alle'), 13);
  // Letters of Japanese count twice, and so does one emoji, however many signs it is made of.
  assert.equal(length('庭園'), 4);
  assert.equal(length('🌱'), 2);
  assert.equal(length('👩‍👩‍👧‍👦'), 2);
  assert.equal(length('🇨🇭'), 2);
  // Every address is 23, long or short, with "https" or without.
  assert.equal(length('See garden.example.com'), 4 + 23);
  assert.equal(length('See https://garden.org/a/very/long/way/to/the/garden/of/roses?and=more'), 4 + 23);
  assert.equal(length('See garden.org.'), 4 + 23 + 1);
  // One letter, written in two ways.
  assert.equal(length('Cafe\u0301'), 4);
});

test('x.card: addresses, names and cashtags are found as X finds them', () => {
  const p = looksOf('With @garden_club at garden.org/sunday, not mail@garden.example.org: $SEED and $5');
  assert.deepEqual(
    p.links.map((l) => l.host),
    ['garden.org'],
  );
  assert.deepEqual([p.names, p.cashtags], [['@garden_club'], ['$SEED']]);
  assert.equal(hasLink('version 1.2 of file.txt'), false);
  assert.equal(hasLink('https://garden.org'), true);
  assert.match(wouldRefuse(looksOf('$SEED and $SOIL'), 0) ?? '', /one cashtag/);
  assert.equal(isLong(looksOf('x'.repeat(280))), null);
  assert.match(
    isLong(looksOf('x'.repeat(281))) ?? '',
    /has 281 signs, and X takes more than 280 only from acc/,
  );
  assert.equal(namesOthers(looksOf('For @Alex'), ['alex']), null);
  assert.match(namesOthers(looksOf('For @kim'), ['alex']) ?? '', /it names @kim, who is not in the conver/);
});

test('x.card: only a line of dashes parts one post from the next', () => {
  assert.deepEqual(partsIn('One\n---\nTwo\n\n-----\n\nThree'), ['One', 'Two', 'Three']);
  assert.deepEqual(partsIn('One - two -- three\n\nFour'), ['One - two -- three\n\nFour']);
  assert.deepEqual(partsIn('---\nOne\n---\n'), ['One']);
  assert.deepEqual(partsIn('One\r\n---\r\n---\r\nTwo'), ['One', 'Two']);
  assert.deepEqual(partsIn('One\n---x\nTwo'), ['One\n---x\nTwo']);
});

test('x.card: a long text stands whole on its card, which says so, and X decides whether it takes it', async (t) => {
  const x = await xDesk(t);
  const long = `${'A garden needs time. '.repeat(15)}The end.`;
  const s = await x.draft(long);
  assert.ok(s.text.includes('The end.'));
  const [post, ...more] = s.x?.posts ?? [];
  assert.deepEqual([more, post?.limit, (post?.length ?? 0) > 280], [[], 280, true]);
  const pays = /only from accounts that pay\. A line of three dashes parts it into a thread/;
  assert.match(s.x?.says.join(' ') ?? '', pays);
  x.x.troubles.push({ on: isPosting, does: { status: 403 } });
  await x.tap(s, long);
  await x.out();
  assert.deepEqual([x.card(s).state, standing(x)], ['open', []]);
  assert.match(x.card(s).notSent ?? '', /X refused this with 403\. This has \d+ signs/);
  assert.match(x.card(s).notSent ?? '', pays);
  // The account pays by now.
  await x.tap(x.card(s), long);
  await x.out();
  assert.deepEqual(standing(x), [s.text]);
});

test('x.review: an adjacent bracketed address has its own 23 signs', () => {
  const first = 'https://garden.org/sun';
  const second = 'https://example.com/rain';
  for (const text of [`(${first})(${second})`, `[${first}][${second}]`, `<${first}><${second}>`]) {
    const p = looksOf(text);
    assert.deepEqual(
      p.links.map((l) => l.text),
      [first, second],
    );
    assert.equal(p.length, 50);
  }
});

test('x.review: balanced parentheses stay inside an address', () => {
  const url = 'https://example.com/wiki/Soil_(garden)';
  const p = looksOf(`(${url}).`);
  assert.equal(p.links[0]?.text, url);
  assert.equal(p.length, 26);
});

test('x.review: a comma between two addresses counts once and each address counts separately', () => {
  const first = 'https://garden.org/a';
  for (const second of ['https://example.com/b', 'http://example.com/b', 'example.com/b']) {
    const p = looksOf(`${first},${second}`);
    assert.deepEqual(p.links, [
      { text: first, host: 'garden.org' },
      { text: second, host: 'example.com' },
    ]);
    assert.equal(p.length, 47);
  }
  const path = 'https://garden.org/rose,red?tags=a,b';
  assert.deepEqual(looksOf(path).links, [{ text: path, host: 'garden.org' }]);
});

test('x.review: the edited card and the prepared post show the charge for the same words', async (t) => {
  const x = await xDesk(t);
  const s = await x.draft('At nine.');
  assert.equal(s.x?.priceMicro, undefined);
  const text = 'At https://garden.org/a';
  await x.d.phone.answer(s.cardId, { action: 'edit', rev: s.rev, text });
  const edited = x.card(s);
  assert.equal(edited.x?.priceMicro, 200_000);
  await x.prepare(edited);
  assert.equal(x.card(s).x?.priceMicro, 200_000);
  assert.deepEqual(x.x.writes(), []);
});
