import assert from 'node:assert/strict';
import { test } from 'node:test';
import { HEALTH_STOOD } from '../../src/tools/labels.ts';
import { SECOND } from '../support/codex-lab.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';
import {
  HOME,
  SAID,
  atHome,
  botSaid,
  isIn,
  noCloudSawIt,
  switchOff,
  switchOn,
  walks,
  withSteps,
} from './support/lab.ts';

const ASKS = 'How many steps did I walk?';

test('health.signed_cloud: two providers with every signature there is get no request with a number, and code answers', async (t) => {
  const d = await wholeDaemon(t, walks(), { signIns: [SECOND] });
  await withSteps(d);
  // Both are signed for personal data and for "does not train", and nothing else is asked of a provider anywhere.
  const signed = d.rows(
    "SELECT value FROM policy_items WHERE kind = 'provider_entry' AND signature IS NOT NULL",
  );
  assert.equal(signed.length, 2);
  for (const { value } of signed) assert.match(String(value), /"trains":"no"/);
  const thread = await d.thread();
  assert.equal(await d.ask(thread, ASKS), 'succeeded', d.lines.slice(-10).join(''));

  const [said = ''] = botSaid(d, thread);
  assert.match(said, /Steps: 48,213 yesterday\. The average of 3 of the 7 days before is 4,003\./);
  assert.match(said, /Only a model on your own host may read these numbers/);
  assert.match(said, /Whatever else you asked for is left out here/);
  assert.equal(
    d.script.seen.length,
    1,
    'the one that asked for the numbers is asked no more, and no other is',
  );
  noCloudSawIt(d);
  assert.ok(!isIn(d.lines.join('')), 'no log has it');
  assert.equal(d.rows('SELECT run_id FROM health_runs').length, 1);
});

test('health.midway: a cloud model asks for the numbers in the middle of a turn, and the model of the owner’s own goes on', async (t) => {
  const d = await wholeDaemon(t, walks(), { signIns: [HOME] });
  const own = await atHome(t, d);
  await withSteps(d);
  const thread = await d.thread();
  assert.equal(await d.ask(thread, ASKS), 'succeeded', d.lines.slice(-10).join(''));
  assert.deepEqual(
    d.script.seen.map((s) => s.provider),
    ['fake', HOME.slug],
  );
  assert.ok(own.opened() > 0);
  assert.ok(isIn(d.script.seen[1]), 'the own model has the number');
  noCloudSawIt(d);
  assert.deepEqual(botSaid(d, thread).length, 1);
  assert.match(botSaid(d, thread)[0] ?? '', new RegExp(SAID));
});

test('health.next_message: the talk goes on with a cloud model, which finds one line where the answer was, also in a new session', async (t) => {
  const d = await wholeDaemon(t, walks(), { signIns: [HOME], background: true });
  await atHome(t, d);
  await withSteps(d);
  const thread = await d.thread();
  await d.ask(thread, ASKS);
  const before = d.script.seen.length;
  assert.equal(await d.ask(thread, 'And now something else.'), 'succeeded', d.lines.slice(-10).join(''));
  const next = d.script.seen.slice(before).find((s) => JSON.stringify(s.blocks).includes('something else'));
  assert.equal(next?.provider, 'fake', 'the usual model is back');
  const text = JSON.stringify(next.blocks);
  assert.ok(text.includes(HEALTH_STOOD), text);
  assert.ok(text.includes(ASKS), 'what the owner wrote stays');

  // After a long quiet the talk begins a new session with a summary of what was said.
  d.later(3 * 3_600_000);
  assert.equal(await d.ask(thread, 'Where were we?'), 'succeeded', d.lines.slice(-10).join(''));
  await d.phone.change('POST', `/threads/${thread}/reset`);
  assert.equal(await d.ask(thread, 'And after that?'), 'succeeded', d.lines.slice(-10).join(''));
  noCloudSawIt(d);
  const facts = d.rows('SELECT * FROM facts').concat(d.rows('SELECT * FROM chunks'));
  assert.ok(!isIn(facts), 'no fact and no piece of the search holds it');
});

test('health.off: while it is off no number is read, nothing is said from what the host has, and the own model gets none either', async (t) => {
  const d = await wholeDaemon(t, walks(), { signIns: [HOME] });
  await atHome(t, d);
  const thread = await d.thread();
  await d.ask(thread, ASKS);
  assert.ok(!isIn(d.script.seen.filter((s) => s.provider === 'fake')));
  assert.match(JSON.stringify(d.script.seen.at(-1)?.blocks), /Apple Health is switched off here/);
  assert.equal(d.rows('SELECT run_id FROM health_runs').length, 0);

  await withSteps(d);
  await switchOff(d);
  const later = await d.thread();
  const from = d.script.seen.length;
  await d.ask(later, ASKS);
  assert.ok(!d.script.seen.slice(from).some((s) => JSON.stringify(s.blocks).includes('48213')));
  await switchOn(d);
  assert.equal(d.rows('SELECT day FROM health_days').length, 4, 'off has deleted nothing');
});
