import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '../../../proto/gen/ts/index.ts';
import { fixed, main, second, sign } from '../../../daemon/test/support/two-models.ts';
import { ORDER, type Played, REVIEW, refuses, says, talks } from './talks.ts';

// R-126 and rule 44: a model that has turned something down in a talk is asked last there, until the owner chooses again.

const TIME = 'What time is it?';
const NOON = says('It is 12:05.');
/** A talk in which `main` has turned the first order down and `second` did it. */
async function declinedOnce(
  t: TestContext,
  more: { main: number; second: number },
  signIns: NonNullable<Parameters<typeof talks>[2]>['signIns'] = [],
) {
  const times = (n: number) => Array.from({ length: n }, () => NOON);
  const d = await talks(
    t,
    { main: [refuses, ...times(more.main)], second: [says(REVIEW), ...times(more.second)] },
    { judge: ['declined'], signIns },
  );
  const id = await d.thread();
  await d.ask(id, ORDER);
  assert.deepEqual(d.asked(), ['main', 'second']);
  await d.waited(1);
  return { d, id };
}
const choose = (d: Played, body: JsonObject): Promise<JsonObject> =>
  d.phone.change('POST', '/models/choice', { role: 'talk', ...body });
async function forEveryone(d: Played, choice: JsonObject, keepPerBot = false): Promise<void> {
  const asked = { role: 'talk', choice, keepPerBot };
  const { id = '', digest = '' } = await d.phone.change('POST', '/models/everyone/preview', asked);
  await d.phone.change('POST', '/models/everyone/apply', { id, digest });
}
const last = (d: Played): string | undefined => d.asked().at(-1);

test('told.chosen for this message: that model answers it, and the next message begins with the other again', async (t) => {
  const { d, id } = await declinedOnce(t, { main: 1, second: 1 });
  const clientOpId = randomUUID();
  await choose(d, { scope: 'message', id: clientOpId, choice: fixed(main) });
  const { runId } = await d.phone.send(id, TIME, { clientOpId });
  await d.settled(runId as string);
  assert.equal(last(d), 'main');
  await d.ask(id, TIME);
  assert.equal(last(d), 'second');
});

test('told.chosen for the talk: that model answers from then on', async (t) => {
  const { d, id } = await declinedOnce(t, { main: 1, second: 0 });
  await choose(d, { scope: 'thread', id, choice: fixed(main) });
  await d.ask(id, TIME);
  assert.equal(last(d), 'main');
});

test('told.chosen for the talk with its switch to the model for writing: back again, the first one answers', async (t) => {
  const pen = {
    id: 'C',
    label: 'My third key',
    slug: 'pens',
    model: 'pen',
    wire: 'google',
    role: 'writing',
  } as const;
  const { d, id } = await declinedOnce(t, { main: 1, second: 0 }, [pen]);
  for (const choice of ['writing', null]) await d.phone.change('PUT', `/threads/${id}/model`, { choice });
  await d.ask(id, TIME);
  assert.equal(last(d), 'main');
});

test('told.chosen for the bot: that model answers in the talk where it had declined', async (t) => {
  const { d, id } = await declinedOnce(t, { main: 1, second: 0 });
  await choose(d, { scope: 'bot', id: 'primary', choice: fixed(main) });
  await d.ask(id, TIME);
  assert.equal(last(d), 'main');
});

test('told.chosen for the space: it counts from the signature on, and not from the wish', async (t) => {
  const { d, id } = await declinedOnce(t, { main: 1, second: 1 });
  await choose(d, { scope: 'space', id: 'personal', choice: fixed(main) });
  await d.ask(id, TIME);
  assert.equal(last(d), 'second');
  await sign(d);
  await d.ask(id, TIME);
  assert.equal(last(d), 'main');
});

test('told.chosen for everyone: it counts here when nothing narrower holds, and says nothing when the bot has its own', async (t) => {
  const { d, id } = await declinedOnce(t, { main: 1, second: 0 });
  await forEveryone(d, fixed(main));
  await d.ask(id, TIME);
  assert.equal(last(d), 'main');
});

test('told.chosen for everyone while the bot keeps its own: the model that declined is still asked last', async (t) => {
  const d = await talks(t, { main: [refuses], second: [says(REVIEW), NOON] }, { judge: ['declined'] });
  await choose(d, { scope: 'bot', id: 'primary', choice: fixed(main, second) });
  const id = await d.thread();
  await d.ask(id, ORDER);
  await d.waited(1);
  await forEveryone(d, fixed(main), true);
  await d.ask(id, TIME);
  assert.deepEqual(d.asked(), ['main', 'second', 'second']);
});
