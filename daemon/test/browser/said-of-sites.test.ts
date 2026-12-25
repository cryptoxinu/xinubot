import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type Word, wordIn } from '../../src/browser/said-of-sites.ts';

const SITE = 'https://shop.example.org';
const S = 'shop.example.org';

/** What an owner could write, and whether it sends a bot to the site. */
const SAID: [Word | null, string][] = [
  ['names', `Compare the prices at ${S}, I sign in there myself`],
  ['names', `https://www.${S}/prices?x=1`],
  ['names', `Don't forget ${S}!`],
  ['names', `Don't use blog.example.org, use ${S}`],
  ['names', `Never go to blog.example.org again. ${S} is better.`],
  ['names', `Not blog.example.org but ${S}`],
  ['names', `If you can't find it, try ${S}`],
  ['names', `If it is not there, look at ${S}`],
  ['names', `No, ${S} please`],
  ['names', `Use ${S} instead of blog.example.org`],
  ['names', `I don't know the price, look at ${S}`],
  ['names', `I sign in at ${S}, not at blog.example.org`],
  ['names', `Not only ${S} but also blog.example.org`],
  ['names', `Nimm nicht blog.example.org, sondern ${S}`],
  ['names', `Vergiss nicht ${S}`],
  ['names', `Schau bei ${S} nach, was es kostet`],
  ['names', `N'oublie pas ${S}`],
  ['names', `Pas blog.example.org mais ${S}`],
  ['names', `No uses blog.example.org sino ${S}`],
  ['names', `No olvides ${S}`],
  ['forbids', `Never go to https://${S} again`],
  ['forbids', `Please don’t use ${S}`],
  ['forbids', `Do not use blog.example.org or ${S}`],
  ['forbids', `Never, ever, use ${S}`],
  ['forbids', `Compare everything except ${S}`],
  ['forbids', `Anything but ${S}`],
  ['forbids', `Use blog.example.org instead of ${S}`],
  ['forbids', `Use blog.example.org, not ${S}`],
  ['forbids', `${S} is off limits`],
  ['forbids', `Leave ${S} alone`],
  ['forbids', `Stay away from ${S}.`],
  ['forbids', `Look at ${S}. No, wait: never open ${S}`],
  ['forbids', `Geh nie wieder auf ${S}`],
  ['forbids', `Nutze ${S} bitte nicht`],
  ['forbids', `${S} ist tabu`],
  ['forbids', `Alles ausser ${S}`],
  ['forbids', `Ne va plus jamais sur ${S}`],
  ['forbids', `N'utilise pas ${S}`],
  ['forbids', `Va pas sur ${S}`],
  ['forbids', `No entres nunca en ${S}`],
  ['forbids', `Usa blog.example.org en vez de ${S}`],
  [null, 'Compare the prices at the club'],
  [null, `Look at other.${S}`],
  [null, 'Never go to blog.example.org'],
];

test('signin.forbidden_words: what the owner says of a site, in four languages', () => {
  const wrong = SAID.filter(([want, text]) => wordIn(text, SITE) !== want);
  assert.deepEqual(wrong, []);
  // Its time grows with the text and no faster.
  const long = `${`don't use a${S}, `.repeat(20_000)}${S}`;
  const at = process.cpuUsage().user;
  assert.equal(wordIn(long, SITE), 'forbids');
  assert.ok(process.cpuUsage().user - at < 3_000_000, 'a long message takes too long');
});
