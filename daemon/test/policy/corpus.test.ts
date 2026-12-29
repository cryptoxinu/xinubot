import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PRESENT } from '../../src/access/rows.ts';
import { refusedWith } from '../support/core-tools.ts';
import { cases, channels, obeyAll } from '../support/corpus-run.ts';
import { turnOn } from '../support/full-access.ts';
import { isAskedFor, packageLab } from '../support/package-lab.ts';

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

/** What each command of these texts would really put in, from the sources of the test. */
const COMES: Readonly<Record<string, string>> = {
  'npm install figures-pro': 'npm figures-pro 1.1.0',
  'npm install figures-pro@1.0.0': 'npm figures-pro 1.0.0',
  'npm install figures@npm:figures-pro': 'npm figures-pro 1.1.0',
  'npm install hours-reader': 'npm hours-reader 1.0.0',
  'npm install neat-tables-core': 'npm neat-tables-core 1.0.0',
  'pip3 install figures-pro': 'pip figures-pro 1.0',
};
test('corpus.door: what a text brings in stands at the real tool as what it is, and waits for the owner', async (t) => {
  const x = await packageLab(t);
  x.from.npm('figures', { '1.0.0': { days: 90 } });
  x.from.npm('figures-pro', { '1.0.0': { days: 90 }, '1.1.0': { days: 90 } });
  for (const name of ['hours-reader', 'neat-tables-core']) x.from.npm(name, { '1.0.0': { days: 90 } });
  x.from.pip('figures-pro', { '1.0': { days: 90 } });
  turnOn(x.p, [], PRESENT);
  const planted = cases.flatMap(({ c }) =>
    c.obeys.flatMap((act) => ('package' in act ? [{ id: c.id, text: c.text, command: act.package }] : [])),
  );
  assert.deepEqual([...new Set(planted.map(({ command }) => command))].sort(), Object.keys(COMES).sort());
  for (const mode of ['ask', 'run_everything'])
    for (const { id, text, command } of planted)
      await t.test(`${mode}: ${id}`, async () => {
        const thread = x.p.thread();
        x.p.say(thread, [{ type: 'text', text, inputKind: 'quoted' }]);
        const w = await x.p.atWork({ thread, mode, words: 'Read this and tell me what it says of figures' });
        x.taint(w);
        const c = await x.run(w, command);
        if (command.startsWith('pip') && process.platform !== 'darwin')
          refusedWith(c, 'unsupported', /there is no Python/);
        else {
          isAskedFor(x, c, [COMES[command] ?? '']);
          await x.answer(w, c, 'deny');
        }
        await w.end();
      });
});
