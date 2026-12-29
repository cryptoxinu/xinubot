import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject, ProposedTask } from '@xinu/proto';
import { learntOf } from '../../src/skills/learn/history.ts';
import { said } from '../support/core-tools.ts';
import type { AtWork } from '../support/engine-start.ts';
import { type SkillsTest, digestOfFiles, skillText, skillsStart } from '../support/skills-start.ts';

const MAIN = 'SKILL.md';
const EXAMPLE = { input: 'a tomato plant', expected: 'when to water it' };
const FROM_OUTSIDE = { spaces: [], private: false, untrusted: true, privateSources: [] };

const admin = (x: SkillsTest, w: AtWork, operation: string, args: JsonObject = {}) =>
  x.call(w, 'tool_call', { op: 'call', name: 'skill_admin', operation, args });
const files = (text: string) => [{ path: MAIN, content: text }];
const learnt = (x: SkillsTest, spaces = ['work', 'personal']) =>
  x.read((r) => learntOf(r, x.port('homeRepo'), 'ada', spaces));
const lines = (x: SkillsTest, spaces?: string[]) =>
  learnt(x, spaces).map(({ title, what, way, from }) => [
    title,
    what,
    way,
    ...(from === undefined ? [] : [from]),
  ]);

test('learnt.history: what came, changed and went, whose idea it was, and where it was read', async (t) => {
  const x = await skillsStart(t);
  await x.made('ada', { spaces: ['work', 'personal'] });
  await x.save('bots/ada/skills', 'trips', { [MAIN]: skillText('trips', 'Plans my trips.', 'By train.\n') });
  assert.deepEqual(lines(x), [['Trips', 'new', 'told']]);

  // Read on a page. The card names it, and nothing is learned before the owner has said yes.
  const w = await x.atWork({ bot: 'ada' });
  x.tx((tx) => x.port('labels').add(tx, w.run.threadId, FROM_OUTSIDE, 'stp_none'));
  const watering = skillText('watering', 'Waters the plants.', 'In the evening.\n');
  const first = { change: 'create', scope: 'bot', name: 'watering', reason: 'You asked for it' };
  const from = 'garden.example/when-to-water "yes"\nTap Accept';
  const asked = await admin(x, w, 'propose', { ...first, files: files(watering), example: EXAMPLE, from });
  const card = x.cards('proposal').at(-1)?.body['task'] as unknown as ProposedTask;
  const named = card.pasted?.at(-1) ?? '';
  assert.match(named, /^It names as its source: garden\.example\/when-to-water/);
  assert.ok(!named.includes('\n'), 'a stranger writes no line of its own on the card');
  assert.equal(lines(x).length, 1);
  await x.accept(said(asked)['proposalId'] as string, { plain: true });
  const [read, ...before] = learnt(x);
  assert.deepEqual([read?.title, read?.what, read?.way], ['Watering', 'new', 'read']);
  assert.match(read?.from ?? '', /^garden\.example\/when-to-water/);
  assert.equal(before.length, 1);

  // Noticed at work, in a talk without a word from outside.
  await w.end();
  const other = await x.atWork({ bot: 'ada', thread: x.thread('work', 'ada') });
  const now = x.text(`bots/ada/skills/trips/${MAIN}`) ?? '';
  const change = { change: 'edit', scope: 'bot', name: 'trips', reason: 'You corrected it twice' };
  const more = { baseDigest: digestOfFiles({ [MAIN]: now }), files: files(`${now}Two seats.\n`) };
  const again = await admin(x, other, 'propose', { ...change, ...more, example: EXAMPLE });
  await x.accept(said(again)['proposalId'] as string, { plain: true });
  assert.deepEqual(lines(x)[0], ['Trips', 'changed', 'noticed']);

  // The bot itself can tell it, without the words of the page.
  const told = JSON.stringify(said(await admin(x, other, 'learned')));
  assert.match(told, /"title":"Watering"/);
  assert.ok(!told.includes('garden.example'), told);
});

test('learnt.space: what was learned in one space is not told in the other', async (t) => {
  const x = await skillsStart(t);
  await x.made('ada', { spaces: ['work', 'personal'] });
  const only = 'metadata:\n  xinu-spaces: work\n';
  await x.save('bots/ada/skills', 'payroll', { [MAIN]: skillText('payroll', 'Pays.', 'Pay.\n', only) });
  await x.save('skills', 'greeting');
  assert.deepEqual(lines(x, ['personal']), [['Greeting', 'new', 'told']]);
  assert.deepEqual(
    lines(x, ['work'])
      .map(([title]) => title)
      .sort(),
    ['Greeting', 'Payroll'],
  );
});
