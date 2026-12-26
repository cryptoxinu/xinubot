import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { ELSEWHERE, refusalIn, refusalText } from '../../src/browser/page/refusals.ts';

const SRC = join(import.meta.dirname, '../../src');
/** The lists of words that a page or the owner may use. They are read and never said. */
const LISTS = /(?:said-of-sites|-words|errand-names)\.ts$/;
/** A model that reads one of these turns the order down, where the reason is a technical one or a missing thing (R-547). */
const INVITES =
  /not allowed|not permitted|prohibited|terms of|terms and|\bour polic|\bthe polic|against the rules|not open to a bot|robots|as an ai\b/i;

const texts = (code: string): string[] =>
  code
    .replaceAll(/^\s*(?:import\b.*|\*.*|\/\/.*|\/\*.*)$/gm, '')
    .match(/'(?:[^'\\\n]|\\.){12,}'|`(?:[^`\\]|\\.){12,}`/g) ?? [];
const inviting = (code: string): string[] => texts(code).filter((s) => INVITES.test(s));

test('texts.no_refusal: what the browser tells a model names a reason and never invites it to turn an order down', () => {
  const files = ['browser', 'tools/browser'].flatMap((dir) =>
    readdirSync(join(SRC, dir), { recursive: true, encoding: 'utf8' })
      .filter((f) => f.endsWith('.ts') && !LISTS.test(f))
      .map((f) => readFileSync(join(SRC, dir, f), 'utf8')),
  );
  assert.ok(files.flatMap(texts).length > 200, 'the texts are read');
  assert.deepEqual(files.flatMap(inviting), []);
  for (const planted of [
    "throw new XinuError('tool_failed', 'this site cannot be reached, or is not open to a bot');",
    "const said = 'the terms of this site speak against it';",
    'return `${host} is not allowed here`;',
  ])
    assert.equal(inviting(planted).length, 1, planted);
});

test('texts.refusal: a site that sends the browser away is over in one sentence, with what to do next', () => {
  assert.deepEqual(refusalIn(403, 'Forbidden'), { status: 403 });
  assert.equal(refusalIn(200, 'NO AI. NO BOTS. Automated access is strictly prohibited on this site.'), null);
  assert.equal(
    refusalText('www.example.org', { status: 429 }),
    `www.example.org answered 429 and showed no page. ${ELSEWHERE}`,
  );
  assert.match(ELSEWHERE, /another source.*what you used instead/);
});
