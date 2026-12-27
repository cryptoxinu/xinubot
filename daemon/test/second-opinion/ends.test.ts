import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findRun } from '../../src/engine/rows.ts';
import { toldBeside } from '../../src/second-opinion/told.ts';
import { HOLD_MS } from '../../src/second-opinion/opinions.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { until } from '../support/model-lab.ts';
import { ITS_ID, THREE, leftToAutomatic, threeModels } from '../support/three-models.ts';
import { cards, sign } from '../support/two-models.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';
import {
  FIRST,
  QUESTION,
  SECOND,
  asking,
  by,
  compares,
  held,
  label,
  over,
  saidTo,
  settled,
  spentOn,
  viewIn,
} from './lab.ts';

const WISH = 'Get a second opinion';
const slow: Turn = {
  expect: { model: 'plain-1' },
  events: [{ stall_ms: 600_000 }, { text: 'Rent.' }, { stop: 'end' }],
};
const asked = async (d: WholeDaemon): Promise<{ id: string; run: string }> => {
  const id = await d.thread();
  await d.ask(id, QUESTION);
  const { runId } = await d.phone.send(id, WISH);
  await d.settled(runId as string);
  return { id, run: runId as string };
};
const viewless = (d: WholeDaemon): void => assert.deepEqual(cards(d, 'view'), []);

test('second.back: one tap in the first seconds takes it back and costs nothing', async (t) => {
  const d = await threeModels(t, [by('main', FIRST)]);
  const { run } = await asked(d);
  await d.phone.answer(asking(d)[0]?.id ?? '', { action: 'undo' });
  assert.deepEqual(over(d), ['Taken back. Nobody else was asked.']);
  await d.waited(10_000);
  assert.equal(d.script.seen.length, 1);
  assert.equal(spentOn(d, run), 0);
  assert.deepEqual(d.rows('SELECT id FROM reservations WHERE run_id = ?', run), []);
  viewless(d);
});

test('second.back_late: a tap while the other one answers ends the request, and says that it may cost', async (t) => {
  const d = await threeModels(t, [by('main', FIRST), slow]);
  await asked(d);
  await held(d);
  await until('the request', () => d.script.seen.length === 2);
  await d.phone.answer(asking(d)[0]?.id ?? '', { action: 'undo' });
  assert.match(over(d)[0] ?? '', /^Stopped\. Plain 1 had been asked already/);
  await until(
    'the request to end',
    () => d.rows("SELECT id FROM reservations WHERE state = 'held'").length === 0,
  );
  viewless(d);
});

test('second.back_inside: the question gets its answer, but the wish was already withdrawn', async (t) => {
  const d = await threeModels(t, [by('main', FIRST)]);
  assert.equal(await d.host.need('second-opinion'), 'ready');
  const id = await d.thread();
  assert.equal(await d.ask(id, 'Is this fair? Get a second opinion. Never mind.'), 'succeeded');
  await d.waited(HOLD_MS);
  assert.deepEqual(asking(d), []);
  assert.deepEqual(over(d), []);
  assert.doesNotMatch(saidTo(d, 0), /code of Xinu Bot asks a model of another company/);
  assert.equal(d.script.seen.length, 1);
  viewless(d);
  d.script.check();
});

test('second.back_before_answer: a later withdrawal cancels the wish in the question', async (t) => {
  const d = await threeModels(t, [
    { events: [{ stall_ms: 10_000 }, { text: FIRST }, { stop: 'end' }] },
    by('main', 'The first answer stands.'),
  ]);
  const id = await d.thread();
  const { runId } = await d.phone.send(id, `${QUESTION} ${WISH}.`);
  await until('the first request', () => d.script.seen.length === 1);
  assert.equal((await d.phone.send(id, 'Cancel the second opinion.'))['runId'], runId);
  await d.waited(10_000);
  assert.equal(await d.settled(runId as string), 'succeeded');
  assert.deepEqual(asking(d), []);
  assert.deepEqual(over(d), []);
  d.script.check();
});

test('second.back_steered: a withdrawal beside other steering supersedes the original wish', async (t) => {
  const d = await threeModels(t, [
    { events: [{ stall_ms: 10_000 }, { text: FIRST }, { stop: 'end' }] },
    by('main', 'The fees are included.'),
  ]);
  const id = await d.thread();
  const { runId } = await d.phone.send(id, `${QUESTION} ${WISH}.`);
  await until('the first request', () => d.script.seen.length === 1);
  const steering = 'Include the fees. Cancel the second opinion. She wrote “Ask another model.”';
  assert.equal((await d.phone.send(id, steering))['runId'], runId);
  assert.ok(typeof runId === 'string');
  d.store.readTx((r) => {
    const run = findRun(r, runId);
    assert.ok(run);
    assert.deepEqual(toldBeside(r, run), []);
  });
  await d.waited(10_000);
  assert.equal(await d.settled(runId), 'succeeded');
  await d.waited(HOLD_MS);
  assert.deepEqual(asking(d), []);
  assert.deepEqual(over(d), []);
  assert.equal(d.script.seen.length, 2);
  d.script.check();
});

test('second.ask_again: a new request after a withdrawal counts once, and quoted words do not undo it', async (t) => {
  const d = await threeModels(t, [by('main', FIRST), by('plain-1', SECOND), compares()]);
  const id = await d.thread();
  await d.ask(id, `${QUESTION} ${WISH}. Never mind. Ask another model. “Never mind.”`);
  await held(d);
  await settled(d);
  assert.deepEqual(over(d), ['Plain 1 has given a second opinion.']);
  d.script.check();
});

test('second.back_said: "never mind" takes it back without a model, and means nothing here when nobody is asked', async (t) => {
  const d = await threeModels(t, [by('main', FIRST), by('main', 'Fine.')]);
  const { id } = await asked(d);
  await d.ask(id, 'Never mind');
  assert.deepEqual(asking(d), []);
  assert.match(over(d).at(-1) ?? '', /The second opinion was stopped/);
  await d.waited(10_000);
  assert.equal(d.script.seen.length, 1);
  await d.ask(id, 'Never mind');
  assert.equal(d.script.seen.length, 2, 'the bot answers it then');
});

const POLITE = 'Please cancel the\nsecond opinion, thanks.';

test('second.back_polite: a wrapped and polite withdrawal where nobody is asked buys nothing', async (t) => {
  const d = await threeModels(t, [by('main', FIRST), by('main', 'Fine.')]);
  assert.equal(await d.host.need('second-opinion'), 'ready');
  const id = await d.thread();
  await d.ask(id, QUESTION);
  await d.ask(id, POLITE);
  await d.waited(HOLD_MS);
  assert.deepEqual([asking(d), over(d)], [[], []]);
  assert.equal(d.script.seen.length, 2, 'the bot has answered it, and no other model was asked');
  viewless(d);
  d.script.check();
});

test('second.back_polite: it takes back the one that is about to be asked', async (t) => {
  const d = await threeModels(t, [by('main', FIRST)]);
  const { id, run } = await asked(d);
  await d.ask(id, POLITE);
  assert.deepEqual(asking(d), []);
  assert.match(over(d).at(-1) ?? '', /The second opinion was stopped/);
  await d.waited(HOLD_MS);
  assert.equal(d.script.seen.length, 1);
  assert.equal(spentOn(d, run), 0);
  viewless(d);
});

test('second.pause: a pause ends it, and nothing begins during one', async (t) => {
  const d = await threeModels(t, [by('main', FIRST)]);
  await asked(d);
  await d.phone.change('POST', '/pause', {});
  await until('the reason', () => over(d).length === 1);
  assert.match(over(d)[0] ?? '', /^Xinu Bot was paused/);
  await d.waited(10_000);
  assert.equal(d.script.seen.length, 1);
  const [answer] = d.rows("SELECT id FROM messages WHERE role = 'bot'");
  await d.phone.change('POST', `/messages/${String(answer?.['id'])}/second-opinion`);
  assert.match(over(d)[1] ?? '', /is paused, so nobody was asked/);
});

test('second.restart: what the last daemon was asking is not asked again by itself, and the line says so', async (t) => {
  const first = await threeModels(t, [by('main', FIRST)]);
  await asked(first);
  await first.stop();
  const d = await wholeDaemon(t, [], { root: first.root, signIns: [THREE] });
  await d.host.need('second-opinion');
  assert.deepEqual(over(d), [
    'This second opinion was cut off by a restart. Ask for it again if you still want it.',
  ]);
  await d.waited(10_000);
  assert.equal(d.script.seen.length, 0);
});

test('second.resumed: a question with the wish that a restart cut off is asked about once it has its answer', async (t) => {
  const first = await threeModels(t, [{ ...slow, expect: { model: 'main' } }]);
  // The scripted provider changes ports on restart. Permission for every model is tied to the old address.
  await first.phone.change('POST', '/models/allow', {
    profile: ITS_ID,
    spaces: ['personal'],
    every: false,
    models: ['swift-1', 'plain-1', 'grand-1'],
  });
  await sign(first);
  const id = await first.thread();
  const { runId } = await first.phone.send(id, `${QUESTION} Get a second opinion.`);
  await until('the request', () => first.script.seen.length === 1);
  await first.stop();
  const d = await wholeDaemon(t, [by('main', FIRST), by('plain-1', SECOND), compares()], {
    ...{ root: first.root, signIns: [THREE] },
  });
  const answered = (): string[] =>
    d.rows("SELECT id FROM runs WHERE state = 'succeeded'").map((r) => String(r['id']));
  await until('the answer', () => answered().length === 1);
  assert.deepEqual(answered(), [runId]);
  assert.equal(await d.host.need('second-opinion'), 'ready');
  await held(d);
  await settled(d);
  assert.deepEqual(over(d), ['Plain 1 has given a second opinion.']);
  assert.equal((await viewIn(d, id)).title, 'Second opinion');
  d.script.check();
});

test('second.who: the other company, whichever has answered, and inside the bounds of the owner', async (t) => {
  const d = await threeModels(t, [
    ...[
      by('plain-1', FIRST),
      by('main', SECOND),
      compares('main'),
      by('main', FIRST),
      by('swift-1', SECOND),
      compares('swift-1'),
    ],
  ]);
  const id = await leftToAutomatic(d);
  await d.ask(id, QUESTION);
  await d.ask(id, WISH);
  await held(d);
  await settled(d);
  assert.equal((await viewIn(d, id)).title, 'Second opinion');

  // Text from outside does not keep it with the first company, as the owner has asked for another one.
  await d.phone.change('POST', '/models/automatic', { off: ['other/plain-1', 'other/grand-1'] });
  const other = await d.thread();
  await d.ask(other, QUESTION);
  label(d, other, { untrusted: true });
  await d.ask(other, WISH);
  await held(d);
  await settled(d);
  assert.equal((await viewIn(d, other)).fixed?.[0]?.kind, 'untrusted');
  d.script.check();
});

test('second.alone: with one company only the owner reads one line, and nothing broken is shown', async (t) => {
  const d = await wholeDaemon(t, [by('main', FIRST)]);
  await d.host.need('bots');
  const id = await d.thread();
  await d.ask(id, WISH);
  assert.deepEqual(over(d), ['There is no answer here yet that another model could look at.']);
  await d.ask(id, QUESTION);
  await d.ask(id, WISH);
  assert.match(over(d)[1] ?? '', /^Only models of .+ can be used here, so there is nobody else to ask\.$/);
  assert.deepEqual(asking(d), []);
  viewless(d);
  d.script.check();
});

test('second.not_allowed: a sign-in that the owner took out of the space is asked nothing', async (t) => {
  const d = await threeModels(t, [by('main', FIRST)]);
  await d.phone.change('POST', '/models/automatic', {
    off: ['other/swift-1', 'other/plain-1', 'other/grand-1'],
  });
  await asked(d);
  assert.match(over(d)[0] ?? '', /^Only models of /);
});

test('second.reset: a reset during Undo keeps the old question out of the new session', async (t) => {
  const d = await threeModels(t, [by('main', FIRST)]);
  const { id } = await asked(d);
  await d.phone.change('POST', `/threads/${id}/reset`, {});
  await held(d);
  await settled(d);
  assert.equal(d.script.seen.length, 1);
  assert.match(over(d)[0] ?? '', /new start/);
  viewless(d);
});

test('second.bounds: a model taken out during Undo gets no question', async (t) => {
  const d = await threeModels(t, [by('main', FIRST)]);
  await asked(d);
  await d.phone.change('POST', '/models/automatic', {
    off: ['other/swift-1', 'other/plain-1', 'other/grand-1'],
  });
  await held(d);
  await settled(d);
  assert.equal(d.script.seen.length, 1);
  viewless(d);
});

test('second.device: a device no longer confirmed as the owner cannot send the question after Undo', async (t) => {
  const d = await threeModels(t, [by('main', FIRST)]);
  await asked(d);
  d.store.tx((tx) =>
    tx
      .prepare("UPDATE devices SET let_in_by = 'dev_other', vouched_at = NULL WHERE id = ?")
      .run([d.phone.id]),
  );
  await held(d);
  await settled(d);
  assert.equal(d.script.seen.length, 1);
  assert.match(over(d)[0] ?? '', /device cannot ask/);
  viewless(d);
});
