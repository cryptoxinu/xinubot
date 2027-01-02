import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  MODEL_ROLES,
  type OwnChoice,
  type Routing,
  readBot,
  routingOf,
  writeBot,
} from '../../src/bots/bot-file.ts';
import {
  type PartChange,
  modelPart,
  withModels,
  withPartBack,
  withRouting,
} from '../../src/bots/model-part.ts';
import type { Rights } from '../../src/bots/rights.ts';

const RIGHTS: Rights = {
  ...{ spaces: ['work'], primary: false, mode: 'ask', allow: [], pinned: [], peers: [] },
};
const choice = (model: string, balanced: number | null = null): OwnChoice => ({
  ...{ refs: [{ provider: 'cloud', model }], balanced },
});
const partOf = (before: string, after: string): PartChange => ({
  ...{ before: modelPart(before), after: modelPart(after) },
});
const SPARE = `# Ada, who reads.
name: Ada

# Only when the others are out.
model:
  fallback: [other/second] # the cheap one
  # and nothing else

# Where it works.
spaces: [work]
`;
const FILES = [
  SPARE,
  'name: Ada\nspaces: [work]\n',
  'name: Ada\nspaces: [work]\n\n# The end.\n',
  'name: Ada\nmodel:\n  background: cloud/small # at night\n  balanced:\n    background: 20 # percent\nspaces: [work]\n',
  'model:\n  primary: cloud/one\n  fallback:\n    # the first\n    - cloud/two\n    - cloud/three\nname: Ada\n',
  'name: Ada\nmodel:\nspaces: [work]\n',
];

test('model_part: a change of any role taken back leaves the file as it was, to the letter', () => {
  for (const text of FILES)
    for (const role of MODEL_ROLES)
      for (const wanted of [choice('big'), choice('big', 15), null]) {
        const after = withModels(text, role, wanted);
        if (after === text) continue;
        assert.equal(withPartBack(after, role, partOf(text, after)), text, `${role} of\n${text}`);
      }
});

test('model_part: a change writes nothing of the other fields anew', () => {
  const after = withModels(SPARE, 'primary', choice('big'));
  assert.equal(
    after,
    `# Ada, who reads.
name: Ada

# Only when the others are out.
model:
  primary: cloud/big
  # and nothing else

# Where it works.
spaces: [work]
`,
  );
});

test('model_part: what else was changed since stays, and the role has what it had with its comment', () => {
  const after = withModels(SPARE, 'primary', choice('big'));
  const since = withModels(after, 'vision', choice('sees')).replace('name: Ada', 'name: Ada B');
  const back = withPartBack(since, 'primary', partOf(SPARE, after));
  const { file } = readBot(back);
  assert.equal(file.name, 'Ada B');
  assert.deepEqual(file.model, {
    ...{ vision: { provider: 'cloud', model: 'sees' }, fallback: [{ provider: 'other', model: 'second' }] },
  });
  assert.match(back, /fallback: \[ ?other\/second ?\] # the cheap one/);
  // Another field of the file alone is no reason to put back less.
  const renamed = after.replace('name: Ada', 'name: Ada B');
  const whole = withPartBack(renamed, 'primary', partOf(SPARE, after));
  assert.equal(whole, SPARE.replace('name: Ada', 'name: Ada B'));
});

test('model_part: a share to keep free that came with the change goes with it, and that of another role stays', () => {
  const text = 'name: Ada\nmodel:\n  primary: cloud/one\n';
  const after = withModels(text, 'primary', choice('big', 15));
  const since = withModels(after, 'background', choice('small', 30));
  const { model } = readBot(withPartBack(since, 'primary', partOf(text, after))).file;
  assert.deepEqual([model.primary?.model, model.balanced], ['one', { background: 30 }]);
  const none = withPartBack(withModels(after, 'background', null), 'primary', partOf(text, after));
  assert.equal(none, text);
});

test('model_part: a file in one line has its models back too', () => {
  const text = '{ name: Ada, model: { fallback: [ other/second ] } }\n';
  const after = withModels(text, 'primary', choice('big'));
  const back = readBot(withPartBack(after, 'primary', partOf(text, after))).file;
  assert.deepEqual(back, readBot(text).file);
});

test('model_part: the agent of a bot is written beside its models, read back, and taken away again', () => {
  const profile = `acc_${'0'.repeat(26)}`;
  const ways: Routing[] = [
    { only: { profile } },
    { only: { profile, provider: 'cloud', model: 'big-5.6' }, elsewhere: true },
    { efficient: true },
    { only: { profile }, elsewhere: true, efficient: true },
  ];
  for (const text of FILES)
    for (const way of ways) {
      const before = readBot(text).file.model;
      const after = withRouting(text, way);
      const { model } = readBot(after).file;
      assert.deepEqual(routingOf(model), way, after);
      assert.deepEqual([model.primary, model.fallback], [before.primary, before.fallback]);
      assert.equal(withRouting(after, way), after, 'the same once more is no change');
      assert.deepEqual(routingOf(readBot(withRouting(after, {})).file.model), {});
      assert.deepEqual(routingOf(readBot(writeBot(readBot(after).file, RIGHTS)).file.model), way);
    }
});

test('model_part: who may stand in is said only of a bot that is kept to an agent, and an agent is a sign-in', () => {
  for (const [line, field] of [
    ['elsewhere: true', /elsewhere/],
    ['only: claude', /only/],
    ['only: cloud/big', /only/],
    ['only: cloud/big#work', /only/],
  ] as const)
    assert.throws(() => readBot(`name: Ada\nmodel:\n  ${line}\nspaces: [work]\n`), field, line);
});
