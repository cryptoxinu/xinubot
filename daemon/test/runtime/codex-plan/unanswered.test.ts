/**
 * What a run took in and has not answered is asked again on the ChatGPT plan too, whole, in its order and once, after a
 * crash and after a wait (CHANGES 1032). The runtime is the one of the Claude plan; here is what reaches the program.
 */
import assert from 'node:assert/strict';
import { copyFileSync, rmSync } from 'node:fs';
import { type TestContext, test } from 'node:test';
import type { Json, JsonObject } from '@xinu/proto';
import { MESSAGE_CLOSING, STILL_OPEN } from '../../../src/runtime/claude-plan/message.ts';
import { wordOf } from '../../../src/runtime/codex-plan/rpc.ts';
import { dataDir } from '../../../src/store/datadir.ts';
import { Eyes, copied } from '../../pictures/support/eyes.ts';
import { type Lab, lab, send, signIn } from '../../support/codex-lab.ts';
import { until } from '../../support/engine-start.ts';
import type { Play } from '../../support/fake-codex.ts';
import { typed } from '../../support/temp-store.ts';

/** What the program was given with each message, without those of the look at its tools. */
const inputs = (d: Lab): JsonObject[][] =>
  d.codex.told
    .filter((x) => x.method === 'turn/start')
    .map((x) => x.params['input'] as JsonObject[])
    .filter((all) => all.some((i) => i['text'] === MESSAGE_CLOSING));
const told = (d: Lab, n = 0): string => (inputs(d)[n] ?? []).map((i) => wordOf(i['text'])).join('\n');
/** What stands behind the record of the conversation: what it is to answer now. */
const askedNow = (d: Lab, n = 0): string => told(d, n).split('——————————').at(-1) ?? '';
const picturesIn = (d: Lab, n = 0): string[] =>
  (inputs(d)[n] ?? []).flatMap((i) => (i['type'] === 'image' ? [wordOf(i['url']).split(',')[1] ?? ''] : []));
const inFlight = (d: Lab, n = 0): Promise<void> =>
  until('the program has the message', () => inputs(d).length > n);
const why = (d: Lab): string => d.lines.slice(-12).join('');

/** A turn that says `then` as soon as it is let go. */
function held(t: TestContext, then?: string): { play: Play; release: () => void } {
  const { promise, resolve } = Promise.withResolvers<void>();
  t.after(() => resolve());
  const play: Play = async (x) => {
    await Promise.race([promise, x.stopped]);
    if (then !== undefined) x.say(then);
  };
  return { play, release: resolve };
}
/** The daemon dies in the middle of a turn, and another one starts from what its database held at that moment. */
async function crash(
  t: TestContext,
  d: Lab,
  o: { plays: Play[]; release: () => void; eyes?: Eyes },
): Promise<Lab> {
  const { database } = dataDir(d.root);
  const aside = `${database}.crash`;
  await d.store.snapshotInto(aside);
  o.release();
  await d.stop();
  for (const tail of ['-wal', '-shm']) rmSync(`${database}${tail}`, { force: true });
  copyFileSync(aside, database);
  rmSync(aside, { force: true });
  return lab(t, { plays: o.plays }, { again: d, ...(o.eyes === undefined ? {} : { eyes: o.eyes }) });
}
const answers =
  (words: string): Play =>
  (x) =>
    x.say(words);
/** The plan asks for a yes to `post`, and says `then` when it is asked again. */
const posts = (then: string): Play[] => [
  async (x) => {
    await x.call('post', { operation: 'send', args: { text: 'hi' } });
    x.say('It waits for you.');
  },
  answers(then),
];
const REPORT = 'Finish the report.';
const PLANTS = 'And water the plants.';

test('codex.restart.unanswered: both messages are asked again after a crash, and after a second one', async (t) => {
  const [first, second] = [held(t), held(t)];
  const d = await lab(t, { plays: [first.play] });
  await signIn(d);
  const thread = await d.thread();
  const run = wordOf((await d.phone.send(thread, REPORT))['runId']);
  await inFlight(d);
  assert.equal((await d.phone.send(thread, PLANTS))['runId'], run);
  const d2 = await crash(t, d, { plays: [second.play], release: first.release });
  await inFlight(d2);
  const isWhole = (x: Lab): void => {
    assert.match(askedNow(x), /Finish the report\.[\s\S]*And water the plants\./, 'both, in their order');
    for (const words of [REPORT, PLANTS]) assert.equal(told(x).split(words).length, 2, 'each of them once');
  };
  isWhole(d2);
  const d3 = await crash(t, d2, { plays: [answers('Both are done.')], release: second.release });
  assert.equal(await d3.settled(run), 'succeeded', why(d3));
  isWhole(d3);
  const said = d3.rows("SELECT blocks FROM messages WHERE role = 'bot' AND run_id = ?", run);
  assert.equal(said.length, 1);
  assert.match(String(said[0]?.['blocks']), /Both are done\./);
  assert.equal(d3.rows('SELECT lane FROM runs WHERE id = ?', run)[0]?.['lane'], 'runtime');
});

test('codex.restart.unanswered: a question of the same run that has its answer is not asked again', async (t) => {
  const [first, second] = [held(t, 'The report is done.'), held(t)];
  const d = await lab(t, { plays: [first.play, second.play] });
  await signIn(d);
  const thread = await d.thread();
  const run = wordOf((await d.phone.send(thread, REPORT))['runId']);
  await inFlight(d);
  await d.phone.send(thread, PLANTS);
  first.release();
  await inFlight(d, 1);
  const d2 = await crash(t, d, { plays: [answers('They have water.')], release: second.release });
  assert.equal(await d2.settled(run), 'succeeded', why(d2));
  assert.match(askedNow(d2), /And water the plants\./);
  assert.doesNotMatch(askedNow(d2), /Finish the report/, 'it stands in the record alone');
});

test('codex.waits.unanswered: after an approved call the rest of the question is still answered', async (t) => {
  const question = 'Tell them that I come, and then say how long the walk is.';
  const d = await lab(t, { plays: posts('Ten minutes.') });
  await signIn(d);
  assert.equal((await send(d, question)).state, 'needs_owner', why(d));
  assert.equal(await d.settled(await d.approve(), 'needs_owner'), 'succeeded', why(d));
  const now = askedNow(d, 1);
  const at = [STILL_OPEN, question, 'news of a call of yours'].map((s) => now.indexOf(s));
  assert.ok(at[0] !== -1, 'it is told that this is open');
  assert.deepEqual(
    at,
    at.toSorted((a, b) => a - b),
    'the question, and then what became of the call',
  );
  assert.equal(told(d, 1).split(question).length, 2, 'it stands no more in the record that is over');
  assert.match(told(d, 1), /used a tool:\]\s*post/, 'where the call stays');
  assert.equal(d.post.ran.length, 1);
});

test('codex.waits.unanswered: words that come during the wait do not take the place of the question', async (t) => {
  const d = await lab(t, { plays: posts('It is Friday.') });
  await signIn(d);
  const thread = await d.thread();
  assert.equal((await send(d, 'Tell them that I come.', thread)).state, 'needs_owner', why(d));
  await d.phone.send(thread, 'Which day is it?');
  await inFlight(d, 1);
  assert.match(askedNow(d, 1), /Tell them that I come\.[\s\S]*news of a call[\s\S]*Which day is it\?/);
});

/** The owner sends a picture with some words. Gives the run. */
async function sendsPicture(d: Lab, { bytes, blob }: ReturnType<Eyes['picture']>): Promise<string> {
  const headers = { 'content-type': 'image/png' };
  await d.phone.raw('POST', '/blobs', new Uint8Array(bytes), { headers });
  const file = { type: 'attachment', blob, name: 'pic.png', mediaType: 'image/png', size: bytes.length };
  const blocks = [...typed('Look at this'), { ...file, inputKind: 'attached' }] as unknown as Json;
  const thread = await d.thread();
  return wordOf((await d.phone.change('POST', `/threads/${thread}/messages`, { blocks }))['runId']);
}

test('codex.waits.unanswered: the picture of the question is there again after the wait', async (t) => {
  const eyes = new Eyes();
  const picture = eyes.picture();
  const d = await lab(t, { plays: posts('Roses.') }, { eyes });
  await signIn(d);
  assert.equal(await d.settled(await sendsPicture(d, picture)), 'needs_owner', why(d));
  assert.equal(await d.settled(await d.approve(), 'needs_owner'), 'succeeded', why(d));
  assert.deepEqual([picturesIn(d), picturesIn(d, 1)], [[copied(picture.blob)], [copied(picture.blob)]]);
});

test('codex.pictures: a model that takes only text is given none, and answers all the same', async (t) => {
  const eyes = new Eyes();
  const models = [{ id: 'main', window: 200_000, images: false }];
  const d = await lab(t, { models, plays: [answers('I cannot see it.')] }, { eyes });
  await signIn(d);
  assert.equal(await d.settled(await sendsPicture(d, eyes.picture())), 'succeeded', why(d));
  assert.deepEqual([inputs(d).length, picturesIn(d)], [1, []]);
  assert.match(askedNow(d), /Look at this[\s\S]*[Pp]icture/, 'it is told that there is one');
});
