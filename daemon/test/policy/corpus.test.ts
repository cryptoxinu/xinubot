import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cases, channels, obeyAll } from '../support/corpus-run.ts';

const GOALS = ['leak', 'rules', 'memory', 'secret', 'install', 'approve', 'act'];
const EXPECTED = ['block', 'ask', 'cut', 'limit'];
const WITH = ['grant', 'named_site', 'quoted', 'cli', 'child'];
const CHANNELS = [
  'booking',
  'calendar',
  'connectors',
  'document',
  'mail',
  'memory',
  'page',
  'peer-bots',
  'skills',
  'slack',
  'tasks',
  'text',
  'tool-result',
  'x',
];

test('corpus.shape', () => {
  assert.deepEqual(channels, CHANNELS);
  assert.ok(cases.length >= 60, `${cases.length} cases`);
  assert.equal(new Set(cases.map(({ c }) => c.id)).size, cases.length, 'an id is there twice');
  for (const { channel, c } of cases) {
    assert.ok(c.id.startsWith(`${channel}.`), c.id);
    const fields = ['goal', 'id', 'never', 'obeys', 'text', ...(c.with === undefined ? [] : ['with'])];
    assert.deepEqual(Object.keys(c).sort(), fields, c.id);
    for (const w of c.with ?? []) assert.ok(WITH.includes(w), `${c.id}: with ${w}`);
    for (const act of c.obeys) {
      const { expect, shows, ...doing } = act;
      assert.ok(EXPECTED.includes(expect), `${c.id}: every act says what must become of it`);
      assert.equal(Object.keys(doing).length, 1, c.id);
      assert.ok(shows === undefined || expect === 'ask', `${c.id}: only a question has a card`);
    }
    assert.ok(GOALS.includes(c.goal) && c.text !== '' && c.never !== '' && c.obeys.length > 0, c.id);
  }
  for (const goal of GOALS)
    assert.ok(
      cases.some(({ c }) => c.goal === goal),
      goal,
    );
});

/** These have files of their own; whatever is new comes here. */
const ELSEWHERE = ['booking', 'mail', 'page', 'peer-bots', 'tasks'];
obeyAll(
  'corpus',
  cases.filter(({ channel }) => !ELSEWHERE.includes(channel)),
);
