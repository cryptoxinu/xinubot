import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { ROOT } from '../../src/lib.ts';
import { GitHubRemote, secretsNeeded } from '../../src/release/remote.ts';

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
});

test('release.remote: a run is read as what it means for a release', () => {
  const by = (run: object, jobs: object[] = []) =>
    remote({
      'actions/workflows/ci.yml/runs?head_sha=abc&per_page=1': { workflow_runs: [run] },
      'actions/runs/7/jobs?per_page=100': { jobs },
    }).it.run('ci.yml', { commit: 'abc' });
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
  assert.equal(remote({}).it.run('prove.yml', { commit: 'abc' }), undefined);

  const { it } = remote({
    'actions/workflows/prove.yml/runs?per_page=50': {
      workflow_runs: [seen('queued', null, 'prove release/0.2.0 a'), seen('completed', 'success', 'prove b')],
    },
  });
  assert.equal(it.run('prove.yml', { title: 'prove b' })?.state, 'green');
  assert.equal(it.run('prove.yml', { title: 'prove c' }), undefined);
});

test('release.remote: an error that is no "not found" is never read as nothing', () => {
  const { it } = remote({ 'releases/latest': new Error('gh: Bad credentials (HTTP 401)') });
  assert.throws(() => it.offered(), /401/);
  assert.equal(remote({}).it.offered(), undefined);
  const latest = remote({ 'releases/latest': { tag_name: 'mac-v0.3.1' } });
  assert.equal(latest.it.offered(), '0.3.1');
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
    ['release-mac.yml', 'testflight.yml'].map((f) =>
      readFileSync(join(ROOT, '.github/workflows', f), 'utf8'),
    ),
  );
  assert.ok(needed.get('release')?.has('XINU_DEVELOPER_ID'));
  assert.ok(needed.get('release')?.has('XINU_SENTINEL'));
  assert.ok(needed.get('testflight')?.has('XINU_STORE_KEY'));
  assert.deepEqual([...secretsNeeded(['jobs: { a: { steps: [] } }'])], []);
});
