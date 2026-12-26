import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isAllowed, rulesOf } from '../../src/web/robots.ts';
import { redirect } from '../support/fixture-web.ts';
import { webLab } from '../support/web-lab.ts';

test('robots.rules: for every program, the longest rule that fits', () => {
  const rules = rulesOf(
    [
      ...[
        'User-agent: other',
        'Disallow: /',
        '',
        'User-Agent: named',
        'User-agent: *',
        'Disallow: /shop # not here',
      ],
      ...['Allow: /shop/open', 'Disallow: /*.pdf$', 'Disallow: /a%2Db', 'Disallow:', 'Crawl-delay: 5'],
      ...['User-agent: third', 'Disallow: /third', 'User-agent: *', 'Disallow: /later'],
    ].join('\r\n'),
  );
  assert.ok(rules !== null);
  for (const [path, allowed] of [
    ['/', true],
    ['/shop', false],
    ['/shop/cart', false],
    ['/shop/open/today', true],
    ['/x/y.pdf', false],
    ['/x/y.pdf?z', true],
    ['/a-b', false],
    ['/third', true],
    ['/later', false],
    ['/robots.txt', true],
  ] as const)
    assert.equal(isAllowed(rules, path), allowed, path);
  assert.equal(rulesOf('<!doctype html><p>Not found</p>'), null);
  // Many stars take no longer.
  const stars = rulesOf(`User-agent: *\nDisallow: /${'*a'.repeat(5000)}$`) ?? [];
  assert.equal(isAllowed(stars, `/${'a'.repeat(4000)}`), true);
});

test('robots.reader: once a day for a site, by the guarded way', async (t) => {
  const x = await webLab(t);
  const robots = x.p.port('robots');
  const file = { type: 'text/plain', body: 'User-agent: *\nDisallow: /no' };
  x.web.set('example.com/robots.txt', file);
  assert.equal(await robots('https://example.com', '/no/1'), 'disallowed');
  assert.equal(await robots('https://example.com', '/yes'), 'allowed');
  assert.equal(x.web.hits('example.com/robots.txt'), 1);
  await x.p.clock.advance(24 * 60 * 60_000);
  await Promise.all([1, 2].map(() => robots('https://example.com', '/')));
  assert.equal(x.web.hits('example.com/robots.txt'), 2);

  assert.equal(await robots('https://example.org', '/'), 'none');
  x.web.set('www.example.org/robots.txt', redirect('https://example.org/moved'));
  x.web.set('example.org/moved', file);
  assert.equal(await robots('https://www.example.org', '/no'), 'disallowed');
  for (const [host, answer] of [
    ['a', { status: 403 }],
    ['b', { status: 500 }],
    ['c', { type: 'text/plain', body: 'x'.repeat(500_001) }],
    ['news', redirect('https://example.com/robots.txt')],
    ['shop', redirect('https://127.0.0.1/robots.txt')],
  ] as const) {
    x.web.set(`${host}.example.net/robots.txt`, answer);
    assert.equal(await robots(`https://${host}.example.net`, '/'), 'unreachable', host);
  }
  assert.equal(await robots('https://127.0.0.1', '/'), 'unreachable');
  assert.equal(await robots('file:///etc', '/'), 'unreachable');
});
