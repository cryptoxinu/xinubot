import assert from 'node:assert/strict';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { FixtureWeb } from '../support/fixture-web.ts';
import { PackageWeb } from '../support/package-web.ts';
import type { WholeDaemon } from '../support/whole-daemon.ts';
import { answers, builds, logOf, signed, systemDay, tries } from './day.ts';
import { type Sample, byHand } from './samples.ts';

const SUM = "module.exports = { sum: (all) => all.reduce((a, b) => a + b, 0), who: 'tiny-sum' };\n";
/** `sum`: what its own test expects of the package. */
const adds = ({ version = '1.0.0', sum = 6 } = {}): Sample => {
  const s = byHand(
    "import tiny from 'tiny-sum';\ngives({ result: 'report', text: 'Sum ' + tiny.sum([1, 2, 3]) });",
    { runtime: { language: 'js', packages: [`tiny-sum@${version}`] } },
  );
  const text = `import assert from 'node:assert/strict';
import { test } from 'node:test';
import tiny from 'tiny-sum';
test('sum', () => assert.equal(tiny.sum([1, 2, 3]), ${sum}));
`;
  return { ...s, files: { ...s.files, 'tests/one.test.mjs': text } };
};
const sites = (web: FixtureWeb, now: () => number): void =>
  new PackageWeb(web, now).npm('tiny-sum', {
    '1.0.0': { files: { 'index.js': SUM }, says: { dependencies: { 'tiny-dep': '^2.0.0' } } },
    '1.1.0': { files: { 'index.js': SUM }, days: 2 },
  });
const both = (web: FixtureWeb, now: () => number): void => {
  sites(web, now);
  new PackageWeb(web, now).npm('tiny-dep', { '2.0.0': {} });
};
const fetched = (web: FixtureWeb): string[] =>
  web.asked.filter((a) => a.path.endsWith('.tgz')).map((a) => a.path);
const env = (d: WholeDaemon): string => join(d.root, 'toolchains/env');

test('packages.journey: named on one sheet with all that comes along, and none of it runs before the signature', async (t) => {
  const y = await systemDay(t, [tries(adds({ version: '1.1.0' })), ...builds(adds())], { sites: both });
  const { d, web } = y;
  assert.equal(await d.ask(await d.thread(), 'Add these up for me.'), 'needs_owner', y.back());
  const [young = '', kept = ''] = answers(y, 1);
  assert.match(young, /less than 7 days ago.*tiny-sum/);
  assert.match(kept, /None of it has run yet/);
  assert.deepEqual([fetched(web), existsSync(env(d)), y.cards()], [[], false, []], 'nothing of it is here');
  const [card] = d.rows("SELECT body FROM cards WHERE kind = 'approval'");
  assert.match(String(card?.['body']), /code of others.*tiny-dep 2\.0\.0, tiny-sum 1\.0\.0/);
  assert.equal(await d.settled(await d.approve(), 'needs_owner'), 'succeeded', logOf(d));
  assert.equal(y.stored('counter')?.['state'], 'on', y.back());
  assert.equal(fetched(web).length, 2);

  await y.start('counter', 'count');
  await y.kept(1);
  assert.deepEqual([y.runs()[0]?.['result'], fetched(web).length], ['report', 2], y.failed());
  assert.match(y.cards().at(-1) ?? '', /Sum 6/);
  assert.equal(readdirSync(env(d)).length, 1);
  d.script.check();
});

test('packages.repair: tests that fall after the signature start nothing, and the repair asks for no other one', async (t) => {
  const y = await systemDay(t, [...builds(adds({ sum: 7 })), ...builds(adds())], { sites: both });
  const { d, web } = y;
  const thread = await d.thread();
  await signed(y, thread, 'Add these up for me.');
  assert.match(answers(y, 1)[1] ?? '', /signed, and is not asked again/);
  assert.equal(y.stored('counter'), undefined, 'it is not in force');
  assert.deepEqual(d.rows("SELECT 1 FROM automations WHERE slug GLOB 'sys-*'"), []);
  assert.equal(await d.ask(thread, 'Repair it.'), 'succeeded', y.back());
  assert.deepEqual([y.asked(), y.stored('counter')?.['state'], fetched(web).length], [1, 'on', 2], y.back());
  assert.match(y.cards()[0] ?? '', /Sum 6/, 'now its trial runs before it begins');
});

test('packages.closed: a package that was not named cannot be used, and neither can what it would reach', async (t) => {
  const reaches =
    "import dep from 'tiny-dep';\nimport 'tiny-sum';\ngives({ result: 'report', text: String(dep) });";
  const s = adds();
  const code = s.files['src/count.mjs'] ?? assert.fail();
  const y = await systemDay(
    t,
    builds({ ...s, files: { ...s.files, 'src/count.mjs': code.replace(/import tiny[\s\S]*$/, reaches) } }),
    { sites: both },
  );
  const { d } = y;
  await signed(y, await d.thread(), 'Add these up for me.');
  await y.start('counter', 'count');
  await y.kept(1);
  const [run] = y.runs();
  assert.deepEqual(
    [run?.['reason'], /cannot use tiny-dep/.test(String(run?.['log']))],
    ['exit', true],
    y.failed(),
  );
});
