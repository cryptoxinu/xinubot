import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isJudge, judgedAs, nothingToKeep } from '../../../daemon/test/support/scripted-provider/script.ts';
import { until } from '../../../daemon/test/support/scripted-client.ts';
import { SECOND, cards } from '../../../daemon/test/support/two-models.ts';
import { wholeDaemon } from '../../../daemon/test/support/whole-daemon.ts';
import { DECLINES, ORDER, REVIEW, after, onPhone, said, says, tail, talks } from './talks.ts';

const slow = after(60_000, judgedAs('declined'));

test('told.stopped: a daemon that stops in good order while a refusal is judged has it judged again', async (t) => {
  const d = await talks(t, { main: [says(DECLINES)] }, { judge: [slow] });
  const id = await d.thread();
  const { runId } = await d.phone.send(id, ORDER);
  await until(() => d.judged().length > 0, 'the judge is asked');
  await d.stop();

  const asked: string[] = [];
  const e = await wholeDaemon(
    t,
    (seen) => {
      const none = nothingToKeep(seen);
      if (none !== undefined) return none;
      asked.push(isJudge(seen) ? 'judge' : seen.model);
      if (isJudge(seen)) return judgedAs('declined');
      return says(seen.model === 'main' ? DECLINES : REVIEW);
    },
    { root: d.root, judge: true, signIns: [{ ...SECOND, model: 'third', background: 'second' }] },
  );
  assert.equal(await e.settled(runId as string), 'succeeded', tail(e));
  assert.deepEqual(asked, ['main', 'judge', 'second']);
  assert.deepEqual([said(e), onPhone(e)], [[REVIEW], [REVIEW]]);
});

test('told.stopped: Stop while a refusal is judged leaves nothing of it, for the owner and for the next answer', async (t) => {
  const d = await talks(t, { main: [says(DECLINES), says('It is 12:05.')] }, { judge: [slow] });
  const id = await d.thread();
  const { runId } = await d.phone.send(id, ORDER);
  await until(() => d.judged().length > 0, 'the judge is asked');
  await d.phone.change('POST', `/runs/${runId as string}/cancel`);
  assert.equal(await d.settled(runId as string), 'cancelled', tail(d));
  assert.deepEqual([said(d), onPhone(d)], [[], []]);
  assert.equal(await d.ask(id, 'What time is it?'), 'succeeded', tail(d));
  assert.ok(!d.read().includes('rather not'), d.read());
});

test('told.stopped: a refusal that the owner has already is judged again by the next start, and gets its way on', async (t) => {
  const d = await talks(t, { main: [says(DECLINES)] }, { judge: [slow] });
  const id = await d.thread();
  assert.equal(await d.ask(id, ORDER), 'succeeded', tail(d));
  assert.deepEqual(onPhone(d), [DECLINES]);
  assert.ok(
    d.lines.some((l) => l.includes('"runtime.judged"') && l.includes('"isLate":true')),
    tail(d),
  );
  await d.stop();

  const asked: string[] = [];
  const e = await wholeDaemon(
    t,
    (seen) => {
      const none = nothingToKeep(seen);
      if (none !== undefined) return none;
      asked.push(isJudge(seen) ? JSON.stringify(seen.blocks) : seen.model);
      return judgedAs('declined');
    },
    { root: d.root, judge: true, signIns: [{ ...SECOND, model: 'third', background: 'second' }] },
  );
  await until(() => cards(e, 'model_picker', id).length > 0, 'the way on');
  assert.equal(cards(e, 'model_picker', id)[0]?.body['title'], 'main turned this down. Try with:');
  assert.ok(asked.length === 1 && asked[0]?.includes('the fish was cold') && asked[0].includes('rather not'));
  assert.deepEqual(onPhone(e), [DECLINES], 'what was told stays');
});
