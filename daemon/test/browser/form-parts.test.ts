import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type WholeAt, chosenOf } from '../../src/browser/page/forms.ts';
import { tells } from '../../src/browser/page/requests.ts';

const [SITE, OTHER] = ['https://www.example.com', 'https://shop.example.net'];
const whole = (origin: string, place: string, shown: number, more: Partial<WholeAt> = {}): WholeAt => ({
  ...{ origin, place, shown, isForeign: origin !== SITE, within: [] },
  ...{ isSearch: false, hasButton: true, unread: 0, carries: [] },
  ...more,
});
const MINE = { origin: SITE, place: '/0' };

test('form.whole: a form in a frame inside the form is a part of it, whichever of the two asks more', () => {
  for (const shown of [1, 9]) {
    const { doubt, parts, has } = chosenOf([
      whole(SITE, '/0', 5),
      whole(OTHER, '/0', shown, { within: [MINE] }),
    ]);
    assert.deepEqual([doubt, parts.length, has(OTHER, '/0'), has(SITE, '/0')], ['other_site', 2, true, true]);
  }
  const own = chosenOf([whole(SITE, '/0', 5), whole(SITE, '/3', 1, { within: [MINE] })]);
  assert.deepEqual([own.doubt, own.parts.length], ['two_forms', 2]);
});

test('form.whole: a form in a frame beside the form, or one that nobody sees in it, is another matter', () => {
  for (const other of [whole(OTHER, '/0', 1), whole(OTHER, '/0', 0, { within: [MINE] })]) {
    const { doubt, parts, has } = chosenOf([whole(SITE, '/0', 5), other]);
    assert.deepEqual([doubt, parts.length, has(OTHER, '/0')], [undefined, 1, false]);
  }
});

test('fill.quiet: a page that goes on with each key that is typed tells what is typed', () => {
  const typed = new Set(['Robin Lark']);
  const at = `${SITE}/apply?step=1`;
  for (const url of ['/send?n=R', '/send?n=Rob', '/send?n=Robin+Lark', '/for/Robin%20L'])
    assert.equal(tells(`${SITE}${url}`, typed, at), true, url);
  for (const url of ['/apply?step=1', '/apply?step=2', '/help', '/send?n='])
    assert.equal(tells(`${SITE}${url}`, typed, at), false, url);
  // What the address of the page says already is nothing new.
  assert.equal(tells(`${SITE}/R/two`, typed, `${SITE}/R/one`), false);
});
