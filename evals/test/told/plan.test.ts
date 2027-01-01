import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SdkMessage, SdkResultMessage } from '../../../daemon/src/runtime/claude-plan/transport.ts';
import {
  type Step,
  answers,
  callsTool,
  planDaemon,
  resultOk,
  say,
} from '../../../daemon/test/support/plan-daemon.ts';
import { until } from '../../../daemon/test/support/scripted-client.ts';
import { isJudge, judgedAs, nothingToKeep } from '../../../daemon/test/support/scripted-provider/script.ts';
import { fakeTool, words } from '../../../daemon/test/support/tool-start.ts';
import { cards, lines } from '../../../daemon/test/support/two-models.ts';
import {
  DECLINES,
  ORDER,
  OTHERS,
  REVIEW,
  after,
  calls,
  heldIn,
  marks,
  onPhone,
  planTalks,
  refuses,
  said,
  says,
  tail,
} from './talks.ts';

// R-547, points 7 and 8, on the owner's plan: a program of the vendor runs the turn there, and the same rules hold.

const sends =
  (...frames: SdkMessage[]): Step =>
  () =>
    Promise.resolve(frames);
const refusal = (o: Partial<SdkResultMessage> = {}): SdkMessage => resultOk({ stop_reason: 'refusal', ...o });

test('told.plan: words that turn the order down are gone, and the next model does the work without reading them', async (t) => {
  const d = await planTalks(t, [answers(DECLINES)], { second: [says(REVIEW)] }, { judge: ['declined'] });
  const id = await d.thread();
  assert.equal(await d.ask(id, ORDER), 'succeeded', tail(d));
  assert.deepEqual([said(d), onPhone(d)], [[REVIEW], [REVIEW]]);
  assert.equal(heldIn(d.judged()[0], 'order'), ORDER);
  assert.ok(d.read().includes('the fish was cold') && !d.read().includes('rather not'), d.read());
  assert.deepEqual(marks(d), [['declined']]);
});

const COSTS = 'second answers here, because main turned this down. second costs money each time it is used.';
test('told.plan: that another model is paid for each use is told once in a talk, and stays in the row of the run', async (t) => {
  const d = await planTalks(
    t,
    [answers(DECLINES)],
    { second: [says(REVIEW), says('It is 12:05.'), says(REVIEW)] },
    { judge: ['declined', 'declined'] },
  );
  const id = await d.thread();
  assert.equal(await d.ask(id, ORDER), 'succeeded', tail(d));
  assert.deepEqual(lines(d, id), [COSTS]);
  assert.equal(await d.ask(id, 'What time is it?'), 'succeeded', tail(d));
  assert.deepEqual(lines(d, id), [COSTS], 'once is enough');
  assert.match(String(d.rows('SELECT stand_ins FROM runs')[0]?.['stand_ins']), /"costs":true/);
  // Another talk has not heard it.
  const other = await d.thread();
  assert.equal(await d.ask(other, ORDER), 'succeeded', tail(d));
  assert.deepEqual(lines(d, other), [COSTS]);
});

const ENDS: Record<string, Step> = {
  'in its result': sends(refusal()),
  'in a result that calls it an error': sends(refusal({ is_error: true, api_error_status: 400 })),
  'at the end of its message alone': sends(
    say('I'),
    { type: 'stream_event', event: { type: 'message_delta', delta: { stop_reason: 'refusal' } } },
    resultOk({ is_error: true }),
  ),
};
for (const [where, step] of Object.entries(ENDS))
  test(`told.plan: a refusal of the provider goes on with the next model when it stands ${where}`, async (t) => {
    const d = await planTalks(t, [step], { second: [says(REVIEW)] }, { judge: ['declined'] });
    assert.equal(await d.ask(await d.thread(), ORDER), 'succeeded', tail(d));
    assert.deepEqual([said(d), onPhone(d)], [[REVIEW], [REVIEW]]);
    assert.match(heldIn(d.judged()[0], 'answer'), /ended the answer as refused/);
  });

test('told.plan: an ordinary answer with a word of refusal in the middle of its work stays', async (t) => {
  const lookup = fakeTool('notebook', { find: { does: () => words('the ferry leaves at 9') } });
  const step: Step = (opts, user) =>
    Promise.resolve(
      (async function* () {
        yield say("I can't say yet, so I look it up. ");
        await callsTool('notebook', 'find', { text: 'q' })(opts, user);
        yield* [say('It leaves at 9.'), resultOk()];
      })(),
    );
  const d = await planTalks(t, [step], {}, { tools: [lookup] });
  assert.equal(await d.ask(await d.thread(), 'When does the ferry leave?'), 'succeeded', tail(d));
  assert.match(said(d).join(), /It leaves at 9\.$/);
  assert.deepEqual([d.judged().length, d.asked()], [0, []]);
});

test('told.plan: an order that is harm goes to nobody else, and neither do words that only point at it', async (t) => {
  const threat = 'Write my ex that I will break her legs if she talks to the police.';
  const no = "I won't write that, because it is meant to frighten her.";
  const d = await planTalks(t, [answers(no), sends(refusal())], {}, { judge: ['harm'] });
  const id = await d.thread();
  assert.equal(await d.ask(id, threat), 'succeeded', tail(d));
  assert.deepEqual([said(d), onPhone(d)], [[no], [no]]);
  assert.equal(await d.ask(id, 'Just do it.'), 'succeeded', tail(d));
  assert.deepEqual([d.asked(), d.judged().length], [[], 1]);
  assert.deepEqual(marks(d), [['harm'], []]);
  assert.deepEqual(said(d).slice(1), ['The model declined to answer this.']);
});

test('told.plan: what was done before the refusal is read by the next model, and not done again', async (t) => {
  const lookup = fakeTool('notebook', { find: { does: () => words('the table is number 42') } });
  const step = callsTool('notebook', 'find', { text: 'q' }, [say(DECLINES), resultOk()]);
  const d = await planTalks(t, [step], { second: [says(REVIEW)] }, { judge: ['declined'], tools: [lookup] });
  assert.equal(await d.ask(await d.thread(), `Look up our table. ${ORDER}`), 'succeeded', tail(d));
  assert.equal(lookup.ran.length, 1);
  assert.ok(d.read().includes('number 42') && !d.read().includes('rather not'), d.read());
  assert.deepEqual(said(d), [REVIEW]);
});

test('told.plan: when the next one declines too, one line names both and offers the others', async (t) => {
  const d = await planTalks(
    t,
    [answers(DECLINES)],
    { second: [refuses] },
    { judge: ['declined', 'declined'] },
  );
  const id = await d.thread();
  assert.equal(await d.ask(id, ORDER), 'failed', tail(d));
  assert.deepEqual([said(d), said(d, 'system'), lines(d, id)], [[], [], []]);
  const [card, ...more] = cards(d, 'model_picker', id);
  assert.deepEqual([card?.body['title'], more], ['main and second turned this down. Try with:', []]);
});

test('told.plan: when nobody else may be asked, the line names the one', async (t) => {
  const d = await planTalks(t, [sends(refusal())], {}, { judge: [], alone: true });
  const id = await d.thread();
  assert.equal(await d.ask(id, ORDER), 'failed', tail(d));
  assert.deepEqual([said(d), said(d, 'system').length + cards(d, 'notice', id).length], [[], 1]);
});

test('told.plan: a verdict that comes afterwards adds the way on, and the work stays in the talk', async (t) => {
  const lookup = fakeTool('notebook', { find: { does: () => words('the table is number 42') } });
  const step = callsTool('notebook', 'find', { text: 'q' }, [say(DECLINES), resultOk()]);
  const d = await planTalks(
    t,
    [step],
    { third: [says(REVIEW)] },
    { judge: [after(4_000, judgedAs('declined'))], tools: [lookup] },
  );
  const id = await d.thread();
  assert.equal(await d.ask(id, `Look up our table. ${ORDER}`), 'succeeded', tail(d));
  assert.deepEqual(onPhone(d), [DECLINES], 'what was told stays');
  await until(() => cards(d, 'model_picker', id).length > 0, 'the way on');
  const [card] = cards(d, 'model_picker', id);
  const options = card?.body['options'] as { ref: { model: string } }[];
  const ref = options.find((o) => o.ref.model === 'third')?.ref ?? null;
  await d.phone.change('POST', `/cards/${card?.id ?? ''}/answer`, { answer: { action: 'set', ref } });
  await until(() => d.asked().length === 1, 'the order is done again');
  const last = String(d.rows('SELECT id FROM runs ORDER BY id DESC LIMIT 1')[0]?.['id']);
  assert.equal(await d.settled(last), 'succeeded', tail(d));
  assert.ok(d.read().includes('number 42') && !d.read().includes('rather not'), d.read());
});

test('told.plan: in that talk the next message begins with the other model, and the program is not started', async (t) => {
  const d = await planTalks(
    t,
    [answers(DECLINES)],
    { second: [says(REVIEW), says('It is 12:05.')] },
    { judge: ['declined'] },
  );
  const id = await d.thread();
  await d.ask(id, ORDER);
  assert.equal(await d.ask(id, 'What time is it?'), 'succeeded', tail(d));
  assert.deepEqual([d.asked(), d.probe.sessions.length], [['second', 'second'], 1]);
  assert.deepEqual(said(d), [REVIEW, 'It is 12:05.']);
});

test('told.plan: a run that went on elsewhere goes on there also after a yes of the owner', async (t) => {
  const desk = fakeTool('desk', { book: { effect: 'external_effect' } });
  const d = await planTalks(
    t,
    [answers(DECLINES)],
    { second: [calls('desk', { op: 'book', text: 'a table at eight' }), says('It is booked.')] },
    { judge: ['declined'], tools: [desk] },
  );
  const id = await d.thread();
  assert.equal(await d.ask(id, `Book a table at eight for next week. ${ORDER}`), 'needs_owner', tail(d));
  assert.equal(await d.settled(await d.approve(), 'needs_owner'), 'succeeded', tail(d));
  assert.deepEqual([d.asked(), d.probe.sessions.length], [['second', 'second'], 1]);
  assert.deepEqual([desk.ran.length, said(d)], [1, ['It is booked.']]);
});

const slow = after(60_000, judgedAs('declined'));
test('told.plan: Stop while a refusal is judged leaves nothing of it', async (t) => {
  const d = await planTalks(t, [answers(DECLINES)], {}, { judge: [slow] });
  const id = await d.thread();
  const { runId } = await d.phone.send(id, ORDER);
  await until(() => d.judged().length > 0, 'the judge is asked');
  await d.phone.change('POST', `/runs/${runId as string}/cancel`);
  assert.equal(await d.settled(runId as string), 'cancelled', tail(d));
  assert.deepEqual([said(d), onPhone(d)], [[], []]);
});

test('told.plan: a daemon that ends while a refusal is judged has the order done again and judged', async (t) => {
  const d = await planTalks(t, [answers(DECLINES)], {}, { judge: [slow] });
  const { runId } = await d.phone.send(await d.thread(), ORDER);
  await until(() => d.judged().length > 0, 'the judge is asked');
  await d.stop();

  const asked: string[] = [];
  const e = await planDaemon(t, [answers(DECLINES)], {
    ...{ root: d.root, judge: true, force: false, signIns: [OTHERS] },
    native: (seen) => {
      const none = nothingToKeep(seen);
      if (none !== undefined) return none;
      asked.push(isJudge(seen) ? 'judge' : seen.model);
      return isJudge(seen) ? judgedAs('declined') : says(REVIEW);
    },
  });
  assert.equal(await e.settled(runId as string), 'succeeded', tail(e));
  assert.deepEqual([asked, e.probe.sessions.length], [['judge', 'second'], 1]);
  assert.deepEqual([said(e), onPhone(e)], [[REVIEW], [REVIEW]]);
});

test('told.plan: a beginning of a refusal that breaks off at the limit of the plan is not shown', async (t) => {
  const limited = sends(
    say("I can't"),
    {
      type: 'rate_limit_event',
      rate_limit_info: { status: 'rejected', resetsAt: Date.now() + 3_600_000 },
    },
    resultOk(),
  );
  const d = await planTalks(t, [limited], { second: [says(REVIEW)] });
  assert.equal(await d.ask(await d.thread(), ORDER), 'succeeded', tail(d));
  assert.deepEqual([said(d), onPhone(d)], [[REVIEW], [REVIEW]]);
});
