import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { changeRow, insertRow } from '../../src/connections/rows.ts';
import { githubApproval } from '../../src/connectors/github/approval.ts';
import { GITHUB_NOTICES } from '../../src/connectors/github/descriptor.ts';
import type { GitHubEventWatch } from '../../src/connectors/github/source.ts';
import { patchStored } from '../../src/scheduler/rows.ts';
import { automation } from '../support/automations.ts';
import { id } from '../support/scheduler-lab.ts';
import { Feed, triggersLab } from '../support/triggers-lab.ts';

const repo = 'sample/project';
const account = 'acc_01JZZZZZZZZZZZZZZZZZZZZZZ4';
const selection = { ownerId: 7, repos: { [repo]: { id: 11, defaultBranch: 'main' } }, maxRunsPerDay: 5 };
const chosen = { account, repos: [repo], what: 'review_asked' };
const approved = {
  account,
  space: 'personal',
  owner: { id: 7 },
  repos: selection.repos,
  what: ['review_asked'],
};

function leaf(params: JsonObject): GitHubEventWatch['trigger'] {
  return {
    kind: 'event_source',
    source: { type: 'registered', name: 'github', params },
    state: 'new_items',
    extract: { type: 'text' },
    cooldown: 0,
  };
}

function watch(params: JsonObject = { ...chosen, selection }, slug = 'shop'): GitHubEventWatch {
  const trigger = leaf(params);
  const a = automation({
    slug,
    prompt: 'Summarize the review request.',
    trigger: { kind: 'group', any: [{ ...trigger, cooldown: 5 }, trigger] },
  });
  return { ...id(slug), member: 1, space: a.delivery.space, a, trigger };
}

async function setup(t: TestContext) {
  const lab = await triggersLab(t, { 'registered:github': new Feed() });
  const { b } = lab;
  b.tx((tx) =>
    insertRow(tx, b.clock, {
      id: account,
      space: 'personal',
      kind: GITHUB_NOTICES,
      label: 'Notices',
      state: 'ok',
      config: { ownerId: 7 },
      connection: { service: GITHUB_NOTICES, inForce: 1, since: b.clock.now(), deadlines: [] },
    }),
  );
  const check = (w: GitHubEventWatch) => b.read((r) => githubApproval(b.port('triggerHost').p, r, w));
  return { lab, check };
}

test('github.approval: only the signed version works while a replacement waits and after it is signed', async (t) => {
  const { lab, check } = await setup(t);
  const w = watch();
  const first = lab.propose(w.a);
  assert.equal(check(w), null);
  await lab.sign(first);
  const next = { ...w, a: { ...w.a, prompt: 'List the reviewers.' } };
  const second = lab.propose(next.a);
  assert.equal(lab.stored().approvedVersion, first.version);
  assert.equal(lab.stored().version, second.version);
  assert.deepEqual(check(w), approved);
  assert.equal(check(next), null);
  await lab.sign(second);
  assert.equal(check(w), null);
  assert.deepEqual(check(next), approved);
});

test('github.approval: the bot, slug, space, group member and entire leaf must match', async (t) => {
  const { lab, check } = await setup(t);
  const w = watch();
  await lab.make(w.a);
  const found = check(w);
  assert.deepEqual(found, approved);
  assert.notEqual(found?.repos, selection.repos);
  const other = (more: JsonObject) => leaf({ ...chosen, selection: { ...selection, ...more } });
  const changes: Partial<GitHubEventWatch>[] = [
    { bot: 'another' },
    { slug: 'another' },
    { space: 'work' },
    { member: 0 },
    { member: 2 },
    { a: { ...w.a, name: 'Another' } },
    { trigger: leaf({ ...chosen, what: 'check_failed', selection }) },
    { trigger: other({ ownerId: 8 }) },
    { trigger: other({ repos: { [repo]: { id: 12, defaultBranch: 'main' } } }) },
    { trigger: other({ repos: { [repo]: { id: 11, defaultBranch: 'next' } } }) },
    { trigger: other({ maxRunsPerDay: 6 }) },
    { trigger: other({ everyonesChecks: true }) },
  ];
  for (const change of changes) assert.equal(check({ ...w, ...change }), null, JSON.stringify(change));
});

test('github.options: the checks of everybody are followed only where they were signed', async (t) => {
  const { lab, check } = await setup(t);
  const everyones = watch({ ...chosen, selection: { ...selection, everyonesChecks: true } });
  await lab.make(everyones.a);
  assert.deepEqual(check(everyones), { ...approved, everyonesChecks: true });
  assert.equal(check(watch()), null);
});

test('github.approval: a signature for one automation says nothing of another with the same trigger', async (t) => {
  const { lab, check } = await setup(t);
  const [w, other] = [watch(), watch(undefined, 'second')];
  await lab.make(w.a);
  const waiting = lab.propose(other.a);
  assert.deepEqual(check(w), approved);
  assert.equal(check(other), null);
  await lab.sign(waiting);
  assert.deepEqual(check(other), approved);
  assert.equal(check({ ...w, slug: other.slug }), null);
  assert.equal(check({ ...other, slug: w.slug }), null);
});

test('github.approval: holds, missing approval, other authority and a changed binding stop access', async (t) => {
  const { lab, check } = await setup(t);
  const { b } = lab;
  const w = watch();
  await lab.make(w.a);
  const { approvedVersion, authority } = lab.stored();
  const changes: Parameters<typeof patchStored>[2][] = [
    { holds: [{ cause: 'owner', since: b.clock.now() }] },
    { enabled: false },
    { approvedVersion: null },
    { authority: { by: 'free' } },
  ];
  for (const change of changes) {
    b.tx((tx) => patchStored(tx, w, change));
    assert.equal(check(w), null, JSON.stringify(change));
    b.tx((tx) => patchStored(tx, w, { holds: [], enabled: true, approvedVersion, authority }));
  }
  b.tx((tx) => changeRow(tx, b.clock, account, { connection: { inForce: 2 } }));
  assert.deepEqual(check(w), approved);
  b.tx((tx) => changeRow(tx, b.clock, account, { binding: 2 }));
  assert.equal(check(w), null);
});

test('github.approval: a signature alone cannot supply missing or invalid selection and event data', async (t) => {
  const { lab, check } = await setup(t);
  const invalid: JsonObject[] = [
    chosen,
    { ...chosen, selection: { ...selection, maxRunsPerDay: 21 } },
    { ...chosen, repos: ['other/project'], selection },
    { ...chosen, what: 'push', selection },
  ];
  for (const params of invalid) {
    const w = watch(params);
    await lab.make(w.a);
    assert.equal(lab.stored().authority?.by, 'signed');
    assert.equal(check(w), null, JSON.stringify(params));
  }
});
