import assert from 'node:assert/strict';
import { test } from 'node:test';
import { siteKey } from '../../../src/policy/named-sites.ts';
import { SITES, type SiteEntry, entryOf, searchLink, siteNamed } from '../../../src/tasks/sites/list.ts';

test('site-list: every entry says where and when it was read, and no two share a name or a site', () => {
  assert.ok(SITES.length > 0);
  for (const s of SITES) {
    const [name = ''] = s.names;
    assert.ok(name !== '', s.origin);
    for (const at of [s.origin, s.link, ...(s.official === undefined ? [] : [s.official])])
      assert.equal(URL.parse(at)?.protocol, 'https:', `${name}: ${at}`);
    assert.equal(URL.parse(s.origin)?.origin, s.origin, `${name}: an origin and nothing behind it`);
    assert.equal(URL.parse(s.link)?.origin, s.origin, `${name}: read at the site itself`);
    assert.match(s.readOn, /^\d{4}-\d\d-\d\d$/, name);
    assert.ok(!Number.isNaN(Date.parse(s.readOn)), name);
    // A second entry with the name would leave nobody knowing which one is meant.
    for (const n of s.names) assert.equal(siteNamed(SITES, n), s, n);
    assert.equal(entryOf(SITES, s.origin), s, name);
    assert.ok(searchLink(s, () => 'Lisbon').startsWith(`${s.origin}/`), name);
  }
  assert.equal(new Set(SITES.map((s) => siteKey(s.origin))).size, SITES.length);
});

test('site-list: a flight, a train, a car and a hotel site are known by the name that the owner says', () => {
  for (const [said, origin] of [
    ['skyscanner', 'https://www.skyscanner.net'],
    ['Deutsche Bahn', 'https://www.bahn.de'],
    ['the trainline', 'https://www.thetrainline.com'],
    ['SIXT', 'https://www.sixt.com'],
    ['booking.com', 'https://www.booking.com'],
  ] as const)
    assert.equal(siteNamed(SITES, said)?.origin, origin, said);
  for (const said of ['', 'Skyscaner', 'hotels']) assert.equal(siteNamed(SITES, said), null, said);
});

test("site-list: the link of a search holds the plan's values as text, and never leaves the site", () => {
  const entry: SiteEntry = {
    ...{ names: ['Harbour'], origin: 'https://harbour.example', link: 'https://harbour.example/robots.txt' },
    ...{ readOn: '2026-12-31', searchPath: '/rooms?city={place}&from={from}' },
  };
  const values: Record<string, string> = { place: 'São Paulo & more' };
  assert.equal(
    searchLink(entry, (input) => values[input] ?? null),
    'https://harbour.example/rooms?city=S%C3%A3o%20Paulo%20%26%20more&from=',
  );
  assert.equal(
    searchLink({ ...entry, searchPath: '//evil.example/{place}' }, () => 'x'),
    'https://harbour.example/',
  );
});
