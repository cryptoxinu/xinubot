import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readHtml } from '../../src/web/fetch/readable.ts';
import { type Answer, page, redirect } from '../support/fixture-web.ts';
import { until } from '../support/model-lab.ts';
import { LONG, noteOf, open, task } from '../support/pages.ts';
import { SPACE, type WebLab, webLab } from '../support/web-lab.ts';

const MINUTE = 60_000;
const at = (path: string, host = 'example.com'): string => `https://${host}${path}`;
const kept = (x: WebLab): number =>
  Number(x.p.read((r) => r.prepare('SELECT count(*) AS n FROM cache').get([]))?.['n']);

test('fetch.rest: a page that waits for its turn is not asked for once the site wants rest', async (t) => {
  const x = await webLab(t);
  const w = await task(x);
  // Two at one site at the same time, so the third waits, whichever it is.
  const held = [Promise.withResolvers<Answer>(), Promise.withResolvers<Answer>()];
  let n = 0;
  const paths = ['/one', '/two', '/three'];
  for (const path of paths) x.web.set(path, () => held[n++]?.promise ?? { body: page('Third', LONG) });
  const asked = open(
    x,
    w,
    paths.map((p) => at(p)),
  );
  await until('two of them are asked for', () => n === 2);
  const [first, second] = held;
  const over = new Date(x.p.clock.now() + 10 * MINUTE).toISOString();
  first?.resolve({ status: 429, headers: { 'retry-after': '600' } });
  await until('the site rests', () => kept(x) > 0);
  second?.resolve({ body: page('Second', LONG) });
  const { pages } = await asked;
  assert.equal(n, 2, 'the third left all the same');
  assert.deepEqual(pages.map((p) => p['status']).sort(), ['not_read', 'not_read', 'ok']);
  for (const p of pages) if (p['status'] === 'not_read') assert.equal(p['until'], over);
});

test('fetch.rest: a redirect leads to no site that wants rest', async (t) => {
  const x = await webLab(t);
  const w = await task(x);
  x.web.set('/busy', { status: 429, headers: { 'retry-after': '600' } });
  x.web.set('/there', { body: page('There', LONG) });
  x.web.set('/go', () => redirect(at('/there', 'example.org')));
  const over = new Date(x.p.clock.now() + 10 * MINUTE).toISOString();
  await open(x, w, at('/busy', 'example.org'));
  const [went] = (await open(x, w, at('/go'))).pages;
  assert.equal(x.web.hits('example.org/there'), 0, 'it was asked');
  assert.deepEqual([went?.['status'], went?.['reason'], went?.['until']], ['not_read', 'refused', over]);
  await x.p.clock.advance(10 * MINUTE + 1);
  assert.equal((await open(x, await task(x), at('/go'))).pages[0]?.['status'], 'ok');
});

test('fetch.cache: what was kept goes when a newer answer may not be kept', async (t) => {
  const x = await webLab(t);
  const w = await task(x);
  const never = { 'cache-control': 'no-store' };
  x.web.set('/new', (n) => (n === 1 ? { status: 404 } : { body: page(`Look ${n}`, LONG), headers: never }));
  assert.equal((await open(x, w, at('/new'))).pages[0]?.['status'], 'error');
  await x.p.clock.advance(1000);
  assert.equal((await open(x, w, at('/new'), { maxAgeSeconds: 0 })).pages[0]?.['title'], 'Look 2');
  const [third] = (await open(x, w, at('/new'))).pages;
  assert.equal(third?.['title'], 'Look 3', JSON.stringify(third));
  assert.equal(x.web.hits('/new'), 3);
});

const THIN = '<!doctype html><title>Shop</title><div id="root"></div><script src="/app.js"></script>';
const PERSON = '<!doctype html><title>Just a moment...</title><script src="/app.js"></script>';
test('fetch.cache: a page that is there again is not missing, also when it cannot be read', async (t) => {
  const x = await webLab(t);
  const w = await task(x);
  const looks = async (path: string, second: Answer): Promise<unknown[]> => {
    x.web.set(path, (n) => (n === 1 ? { status: 404 } : n === 2 ? second : { body: page('Back', LONG) }));
    await open(x, w, at(path));
    await x.p.clock.advance(1000);
    const then = (await open(x, w, at(path), { maxAgeSeconds: 0 })).pages[0];
    const now = (await open(x, w, at(path))).pages[0];
    return [then?.['reason'], now?.['title'], x.web.hits(path)];
  };
  assert.deepEqual(await looks('/shop', { body: THIN }), ['needs_script', 'Back', 3]);
  assert.deepEqual(await looks('/empty', { body: '' }), ['refused', 'Back', 3]);
  // This says nothing of the page, so what was known of it holds.
  assert.deepEqual(await looks('/guarded', { body: PERSON }), ['challenge', undefined, 2]);
});

test('fetch.reader: a request that was stopped does not count as the one that finds out whether its rest is over', async (t) => {
  const x = await webLab(t);
  x.list('jina', { kind: 'reader' });
  const fetchPage = x.p.port('fetchPage');
  const reader = (path: string): string => `r.jina.ai/https://example.com${path}`;
  for (const path of ['/a', '/b', '/c']) x.web.set(path, { body: THIN });
  x.web.set(reader('/a'), { status: 429 });
  x.web.set(reader('/b'), { stall: 'start' });
  x.web.set(reader('/c'), {
    ...{ type: 'application/json', body: JSON.stringify({ data: { title: 'The shop', content: LONG } }) },
  });
  await fetchPage(SPACE, at('/a'), 'owner');
  assert.equal(x.web.hits(reader('/a')), 1);
  await x.p.clock.advance(15 * MINUTE + 1);
  const stop = new AbortController();
  const stopped = assert.rejects(fetchPage(SPACE, at('/b'), 'owner', stop.signal));
  await until('the reader is asked again', () => x.web.hits(reader('/b')) === 1);
  stop.abort(new Error('the owner stopped it'));
  await stopped;
  const c = await fetchPage(SPACE, at('/c'), 'owner');
  assert.equal(x.web.hits(reader('/c')), 1, 'the reader is never asked again');
  assert.ok(c.status === 'ok' && c.via === 'reader:jina', JSON.stringify(c));
});

const MOST = 2_000_000;
test('fetch.text: a page that is longer than what is kept says so', async (t) => {
  const x = await webLab(t);
  const w = await task(x);
  const plain = (length: number) => ({ type: 'text/plain', body: 'a'.repeat(length) });
  x.web.set('/long', plain(MOST + 100));
  x.web.set('/whole', plain(MOST - 1000));
  const html = (length: number): string =>
    page('Tents', ...Array.from({ length: Math.ceil(length / 5000) }, () => 'word '.repeat(1000)));
  // The program that reads pages cuts them before we see them.
  x.web.set('/long-page', { body: html(MOST + 50_000) });
  x.web.set('/whole-page', { body: html(MOST / 2) });
  const cut = /only the first 2,000,000 characters are kept/;
  for (const [path, isCut] of [
    ['/long', true],
    ['/whole', false],
    ['/long-page', true],
    ['/whole-page', false],
  ] as const) {
    const [p] = (await open(x, w, at(path))).pages;
    assert.equal(p?.['status'], 'ok', JSON.stringify(p));
    assert.equal(cut.test(noteOf(p)), isCut, `${path}: ${noteOf(p)}`);
  }
  const past = noteOf((await open(x, w, at('/long'), { offset: MOST + 10 })).pages[0]);
  assert.match(past, cut, 'the page goes on, and only what is kept of it has ended');
  assert.match(past, /the page ends before this offset/);
});

test('readable.text: each cell of a wide table stands once, also at the edge of what has a column', () => {
  const cells = (n: number): string[] => Array.from({ length: n }, (_, i) => `c${i + 1}`);
  const row = (all: string[], more = ''): string =>
    `<tr>${all.map((c) => `<td>${c}</td>`).join('')}${more}</tr>`;
  const rowsOf = (...rows: string[]): string[][] =>
    readHtml(
      `<!doctype html><html><body><article><h1>Tents</h1><p>${LONG}</p><table>${rows.join('')}</table></article></body></html>`,
      at('/table'),
    )
      .text.split('\n')
      .filter((line) => line.startsWith('| c1 '))
      .map((line) => line.slice(2, -2).split(' | '));
  for (const n of [49, 50, 51]) assert.deepEqual(rowsOf(row(cells(n))), [cells(n)], `${n} cells`);
  const [head, body] = rowsOf(row(cells(48), '<td colspan="2">both</td>'), row(cells(50)));
  assert.deepEqual([head?.length, body?.length], [50, 50]);
});

test('fetch.places: a watch gets the places that it asks for, and all of a long text', async (t) => {
  const x = await webLab(t);
  const fetchPage = x.p.port('fetchPage');
  const items =
    '<li class="offer">Blue <b>12 €</b></li><li class="offer" hidden>Red 1 €</li><li class="offer">Green 9 €</li>';
  x.web.set('/shop', {
    body: `<!doctype html><title>Shop</title><script src="/a.js"></script><ul>${items}</ul>`,
  });
  const places = async (path: string, select: string) =>
    fetchPage(SPACE, at(path), 'owner', undefined, 60_000, { whole: true, select });
  const found = await places('/shop', 'li.offer');
  assert.ok(found.status === 'ok', JSON.stringify(found));
  assert.deepEqual(
    found.parts?.map((p) => p.replaceAll('*', '')),
    ['Blue 12 €', 'Green 9 €'],
  );
  const wrong = await places('/shop', 'li[[');
  assert.ok(wrong.status === 'error' && /this selector cannot be read/.test(wrong.error.message));
  x.web.set('/long', { type: 'application/json', body: JSON.stringify(['a'.repeat(100_000)]) });
  const cut = await fetchPage(SPACE, at('/long'), 'owner');
  const all = await fetchPage(SPACE, at('/long'), 'owner', undefined, 60_000, { whole: true });
  assert.ok(cut.status === 'ok' && all.status === 'ok');
  assert.deepEqual(
    [cut.text.length < 50_000, (JSON.parse(all.text) as string[])[0]?.length],
    [true, 100_000],
  );
});
