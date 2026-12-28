import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { ROOT } from '../../src/lib.ts';
import { GitHubRemote, type Wanted, secretsNeeded } from '../../src/release/remote.ts';

const AT = 'repos/someone/thebot';

/** `gh api`, with these answers by path. Any other path is not there. */
function remote(answers: Record<string, unknown>): { it: GitHubRemote; sent: string[] } {
  const sent: string[] = [];
  const it = new GitHubRemote((args, input) => {
    const path = args.find((a) => a.startsWith(AT)) ?? '';
    if (input !== undefined) sent.push(`${args[2] ?? ''} ${path.slice(AT.length + 1)} ${input}`);
    const answer = answers[(input === undefined ? '' : `${args[2] ?? ''} `) + path.slice(AT.length + 1)];
    if (answer === undefined)
      throw Object.assign(new Error('failed'), { stderr: 'gh: Not Found (HTTP 404)' });
    if (answer instanceof Error) throw answer;
    return JSON.stringify(answer);
  }, 'someone/thebot');
  return { it, sent };
}
const seen = (status: string, conclusion: string | null, title = 'x') => ({
  ...{ id: 7, status, conclusion, html_url: 'https://example.com/7', display_title: title },
  ...{
    event: 'push',
    head_branch: 'main',
    head_sha: 'abc',
    head_repository: { full_name: 'Someone/thebot' },
  },
});
const PUSHED: Wanted = { by: ['push'], branch: 'main', commit: 'abc' };
const runs = (workflow: string, query: string): string => `actions/workflows/${workflow}/runs?event=${query}`;

test('release.remote: a run is read as what it means for a release', () => {
  const by = (run: object, jobs: object[] = []) =>
    remote({
      [runs('ci.yml', 'push&branch=main&per_page=100&head_sha=abc')]: { workflow_runs: [run] },
      'actions/runs/7/jobs?per_page=100': { jobs },
    }).it.run('ci.yml', PUSHED);
  assert.equal(by(seen('in_progress', null))?.state, 'running');
  assert.equal(by(seen('waiting', null))?.state, 'waits');
  assert.equal(by(seen('completed', 'success'))?.state, 'green');
  const red = by(seen('completed', 'failure'), [
    { name: 'static', conclusion: 'success' },
    { name: 'supply', conclusion: 'failure' },
    { name: 'relay', conclusion: 'skipped' },
  ]);
  assert.deepEqual([red?.state, red?.failed], ['red', ['supply']]);
  // Nobody has said yes in time, or somebody stopped it. Neither is a build.
  assert.equal(by(seen('completed', 'cancelled'))?.state, 'red');
  assert.equal(remote({}).it.run('prove.yml', PUSHED), undefined);

  // The phone is built from main, and only the title says for which version.
  const { it } = remote({
    [runs('testflight.yml', 'workflow_dispatch&branch=main&per_page=100')]: {
      workflow_runs: [seen('queued', null, 'testflight b'), seen('completed', 'success', 'testflight a')].map(
        (r) => ({ ...r, event: 'workflow_dispatch' }),
      ),
    },
  });
  const phone = (title: string) =>
    it.run('testflight.yml', { by: ['workflow_dispatch'], branch: 'main', title })?.state;
  assert.deepEqual([phone('testflight a'), phone('testflight c')], ['green', undefined]);
});

test('release.remote: a run that somebody else can make never stands for one of ours', () => {
  const ours = { ...seen('completed', 'failure'), id: 5, head_branch: 'release/0.2.0' };
  const of = (workflow: string, wanted: Wanted, ...foreign: object[]) => {
    // GitHub answers with all that it has, whatever it was asked for.
    const answer = {
      workflow_runs: [...foreign.map((f) => ({ ...ours, id: 9, conclusion: 'success', ...f })), ours],
    };
    const asked = wanted.by.map((event) =>
      runs(workflow, `${event}&branch=release%2F0.2.0&per_page=100&head_sha=abc`),
    );
    return remote({
      ...Object.fromEntries(asked.map((a) => [a, answer])),
      'actions/runs/5/jobs?per_page=100': { jobs: [{ name: 'installations', conclusion: 'failure' }] },
    }).it.run(workflow, wanted);
  };
  const fork = { head_repository: { full_name: 'else/thebot' } };
  const proof: Wanted = { by: ['push', 'workflow_dispatch'], branch: 'release/0.2.0', commit: 'abc' };
  const red = of(
    'prove.yml',
    proof,
    // As a fork does it: its own workflow file, with our title, our branch and our commit.
    ...[{ ...fork, event: 'pull_request' }, fork, { head_repository: null }],
    ...[{ event: 'pull_request' }, { head_branch: 'other' }, { head_sha: 'def' }],
  );
  assert.deepEqual([red?.id, red?.state, red?.failed], [5, 'red', ['installations']]);
  assert.equal(of('prove.yml', proof, { event: 'workflow_dispatch' })?.id, 9);
  // A request of the release itself counts, and the one of a fork from a branch of the same name does not.
  const asked: Wanted = { ...proof, by: ['pull_request'] };
  assert.equal(of('ci.yml', asked, { ...fork, event: 'pull_request' }), undefined);
  assert.equal(of('ci.yml', asked, { event: 'pull_request' })?.state, 'green');
});

test('release.remote: a request says how far it is, and which commit it was made for', () => {
  const at = 'pulls?head=someone%3Arelease%2F0.2.0&state=all&per_page=1';
  const pull = {
    ...{ number: 3, html_url: 'https://example.com/3', state: 'open', draft: true, head: { sha: 'abc' } },
    ...{ merged_at: null, merge_commit_sha: 'a trial of GitHub' },
  };
  const of = (more: object) => remote({ [at]: [{ ...pull, ...more }] }).it.pull('release/0.2.0');
  const same = { number: 3, url: 'https://example.com/3', head: 'abc' };
  assert.deepEqual(of({}), { ...same, state: 'open', isDraft: true });
  assert.deepEqual(of({ state: 'closed', draft: false }), { ...same, state: 'closed', isDraft: false });
  assert.deepEqual(of({ state: 'closed', draft: false, merged_at: 'x', merge_commit_sha: 'def' }), {
    ...{ ...same, state: 'merged', isDraft: false, merged: 'def' },
  });
});

test('release.remote: a run that has passed is found behind a later one that has not', () => {
  const its = [
    { ...seen('completed', 'success'), id: 5 },
    { ...seen('completed', 'failure'), id: 6 },
  ];
  const { it } = remote({
    [runs('release-offer.yml', 'push&branch=main&per_page=100&head_sha=abc')]: { workflow_runs: its },
    'actions/runs/6/jobs?per_page=100': { jobs: [{ name: 'offer', conclusion: 'failure' }] },
  });
  assert.equal(it.run('release-offer.yml', PUSHED)?.state, 'red');
  assert.equal(it.run('release-offer.yml', { ...PUSHED, hasPassed: true })?.id, 5);
});

test('release.remote: a withdrawal survives a fresh reader and a failed change of latest', () => {
  const one = { id: 1, tag_name: 'mac-v0.1.0', name: 'Xinu Host 0.1.0', draft: false };
  const two = { id: 2, tag_name: 'mac-v0.2.0', name: 'Xinu Host 0.2.0', draft: false };
  const answers = {
    'releases/latest': two,
    'releases/tags/mac-v0.1.0': one,
    'releases/tags/mac-v0.2.0': two,
    'PATCH releases/2': {},
    'PATCH releases/1': new Error('interrupted'),
  };
  const { it, sent } = remote(answers);
  assert.throws(() => it.withdraw('0.2.0', '0.1.0'), /interrupted/);
  assert.deepEqual(sent, [
    'PATCH releases/2 {"name":"Xinu Host 0.2.0 (withdrawn)"}',
    'PATCH releases/1 {"make_latest":"true"}',
  ]);
  const marked = { ...two, name: 'Xinu Host 0.2.0 (withdrawn)' };
  const fresh = remote({
    ...answers,
    'releases?per_page=100': [marked, one],
    'releases/tags/mac-v0.2.0': marked,
    'PATCH releases/1': {},
  });
  assert.deepEqual(
    fresh.it.releases().map((r) => r.isWithdrawn),
    [true, undefined],
  );
  fresh.it.withdraw('0.2.0', '0.1.0');
  assert.deepEqual(fresh.sent, sent);
});

test('release.remote: every draft of a tag is marked as let go of, and what is public is left as it is', () => {
  const lies = (...drafts: boolean[]) => ({
    'releases?per_page=100': [
      ...drafts.map((draft, i) => ({ id: i + 1, tag_name: 'mac-v0.1.0', name: 'Xinu Host 0.1.0', draft })),
      { id: 9, tag_name: 'mac-v0.0.9', name: 'Xinu Host 0.0.9', draft: false },
    ],
    'PATCH releases/1': {},
    'PATCH releases/2': {},
  });
  const { it, sent } = remote(lies(true, true));
  it.end('mac-v0.1.0');
  assert.deepEqual(
    sent.map((s) => s.split(' ').slice(0, 2).join(' ')),
    ['PATCH releases/1', 'PATCH releases/2'],
  );
  const { name, ...more } = JSON.parse(sent[0]?.slice('PATCH releases/1 '.length) ?? '') as { name: string };
  // It changes no more than the words.
  assert.deepEqual(Object.keys(more), ['body']);
  const named = (draft: boolean) =>
    remote({ 'releases?per_page=100': [{ id: 1, tag_name: 'mac-v0.1.0', name, draft }] }).it.releases();
  assert.deepEqual(named(true), [{ version: '0.1.0', isDraft: true, isEnded: true }]);
  assert.deepEqual(named(false), [{ version: '0.1.0', isDraft: false, isEnded: false }]);

  for (const drafts of [[true, false], [false], []]) {
    const other = remote(lies(...drafts));
    assert.throws(() => other.it.end('mac-v0.1.0'), /is public|has no draft/);
    assert.deepEqual(other.sent, []);
  }
});

test('release.remote: an error that is no "not found" is never read as nothing', () => {
  const { it } = remote({ 'releases/latest': new Error('gh: Bad credentials (HTTP 401)') });
  assert.throws(() => it.offered(), /401/);
  assert.equal(remote({}).it.offered(), undefined);
  const latest = remote({ 'releases/latest': { tag_name: 'mac-v0.3.1' } });
  assert.equal(latest.it.offered(), '0.3.1');
});

test('release.remote: what GitHub has thrown away is told with what to do about it', () => {
  const its = (expired: boolean) =>
    remote({ 'actions/runs/7/artifacts?per_page=100': { artifacts: [{ name: 'kept-0.1.0', expired }] } }).it;
  assert.throws(() => its(true).take(7, 'kept-0.1.0', '/nowhere'), /Start "prove" again on that branch/);
  assert.throws(() => its(false).take(7, 'kept-0.2.0', '/nowhere'), /Start "prove" again on that branch/);
});

test('release.remote: a tag that is there is the same one, or an error', () => {
  const there = { 'git/ref/tags/mac-v0.1.0': { object: { sha: 'abc' } } };
  remote(there).it.tag('mac-v0.1.0', 'abc');
  assert.throws(() => remote(there).it.tag('mac-v0.1.0', 'def'), /names another commit/);
  const { it, sent } = remote({ 'POST git/refs': {} });
  it.tag('mac-v0.1.0', 'abc');
  assert.deepEqual(sent, ['POST git/refs {"ref":"refs/tags/mac-v0.1.0","sha":"abc"}']);
});

test('release.remote: the secrets that a release needs are read from what uses them', () => {
  const needed = secretsNeeded(
    ['release-mac.yml', 'release-offer.yml', 'testflight.yml'].map((f) =>
      readFileSync(join(ROOT, '.github/workflows', f), 'utf8'),
    ),
  );
  assert.ok(needed.get('release')?.has('XINU_DEVELOPER_ID'));
  assert.ok(needed.get('release')?.has('XINU_SENTINEL'));
  // The room of the offer has to be there, and no secret belongs into it.
  assert.deepEqual([...(needed.get('offer') ?? ['none'])], []);
  assert.ok(needed.get('testflight')?.has('XINU_STORE_KEY'));
  assert.deepEqual([...secretsNeeded(['jobs: { a: { steps: [] } }'])], []);
});
