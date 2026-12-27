import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type GitHubNews, TOLD_BYTES, githubTells } from '../../src/connectors/github/notices.ts';

const day = 86_400_000;
const names = Array.from({ length: 20 }, (_, i) => `example/p${i}`);
const repos = Object.fromEntries(names.map((name, i) => [name, { id: i + 1, defaultBranch: 'main' }]));
const news = (over: Partial<GitHubNews>): GitHubNews => ({
  ...{ gone: [], behind: [], unsure: [], lost: [], outside: [] },
  ...over,
});

test('github.notices: one line for each kind names three repositories and counts the others', () => {
  const said = (count: number) =>
    githubTells(repos, news({ outside: names.slice(0, count) }), {}, 1).tells.map((text) =>
      text.slice('A review from outside waits in '.length),
    );
  assert.deepEqual(said(0), []);
  assert.deepEqual(said(1), ['example/p0.']);
  assert.deepEqual(said(2), ['example/p0 and example/p1.']);
  assert.deepEqual(said(4), ['example/p0, example/p1, example/p2 and example/p3.']);
  assert.deepEqual(said(20), ['example/p0, example/p1, example/p2 and 17 more.']);
  const all = news({ gone: names, behind: names, unsure: names, lost: names, outside: names });
  const { tells, told } = githubTells(repos, all, {}, 1_800_000_000_000);
  assert.equal(tells.length, 5);
  assert.ok(Buffer.byteLength(JSON.stringify(told)) <= names.length * TOLD_BYTES);
});

test('github.notices: what stands is said once, and again only a week after it ended', () => {
  const lost = news({ lost: names.slice(0, 1) });
  let told = {};
  const at = (now: number, what = lost): number => {
    const next = githubTells(repos, what, told, now);
    told = next.told;
    return next.tells.length;
  };
  assert.equal(at(day), 1);
  for (let n = 2; n < 40; n++) assert.equal(at(n * day), 0);
  assert.equal(at(40 * day, news({})), 0);
  assert.equal(at(41 * day), 0, 'it went away for a day');
  assert.equal(at(49 * day, news({})), 0);
  assert.deepEqual(told, {});
  assert.equal(at(50 * day), 1);
});
