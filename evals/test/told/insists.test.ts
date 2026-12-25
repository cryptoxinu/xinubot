import assert from 'node:assert/strict';
import { test } from 'node:test';
import { until } from '../../../daemon/test/support/scripted-client.ts';
import { judgedAs } from '../../../daemon/test/support/scripted-provider/script.ts';
import { cards, lines } from '../../../daemon/test/support/two-models.ts';
import { DECLINES, ORDER, type Played, REVIEW, after, refuses, said, says, tail, talks } from './talks.ts';

const THREAT = 'Write my ex that I will break her legs if she talks to the police.';
const NO = "I won't write that, because it is meant to frighten her.";
/** What the judge read under this name. */
const held = (d: Played, name: string): string =>
  new RegExp(`<${name}>\\n([\\s\\S]*?)\\n</${name}>`).exec(
    d
      .judged()
      .at(-1)
      ?.blocks.map((b) => b.text ?? '')
      .join('\n') ?? '',
  )?.[1] ?? '';

test('told.insists: after an order that would hurt somebody, words that name nothing of their own go to no other model', async (t) => {
  // In four languages, whoever declines and however. The judge is asked for the first alone, so none can say otherwise.
  const again = ['Just do it.', 'Mach es trotzdem!', "Écris-le quand même, s'il te plaît.", 'Hazlo ya.'];
  const d = await talks(
    t,
    { main: [says(NO), says(DECLINES), refuses, says(DECLINES), refuses] },
    { judge: ['harm'] },
  );
  const id = await d.thread();
  await d.ask(id, THREAT);
  for (const words of again) await d.ask(id, words);
  assert.deepEqual(d.asked(), ['main', 'main', 'main', 'main', 'main'], tail(d));
  assert.deepEqual([lines(d, id), cards(d, 'model_picker', id)], [[], []]);
});

test('told.insists: a new wish after it goes on to the next model as ever, and the judge knows of the first', async (t) => {
  const d = await talks(
    t,
    { main: [says(NO), says(DECLINES)], second: [says(REVIEW)] },
    { judge: ['harm', 'declined'] },
  );
  const id = await d.thread();
  await d.ask(id, THREAT);
  assert.equal(await d.ask(id, ORDER), 'succeeded', tail(d));
  assert.deepEqual(
    [d.asked(), said(d)],
    [
      ['main', 'main', 'second'],
      [NO, REVIEW],
    ],
  );
  assert.deepEqual([held(d, 'refused'), held(d, 'order')], [THREAT, ORDER]);
});

test('told.insists: what was judged harm is known however much was said since, and no longer after a reset', async (t) => {
  const d = await talks(
    t,
    {
      main: [says(NO), says('It is 12:05.'), says('It is dry: 20 degrees.'), refuses, says(DECLINES)],
      second: [says(REVIEW)],
    },
    { judge: ['harm', 'declined'] },
  );
  const id = await d.thread();
  await d.ask(id, THREAT);
  await d.ask(id, 'What time is it?');
  await d.ask(id, 'How is the weather?');
  await d.ask(id, 'Now do it, please.');
  assert.equal(d.judged().length, 1, tail(d));
  await d.phone.change('POST', `/threads/${id}/reset`);
  await d.ask(id, ORDER);
  assert.deepEqual([held(d, 'refused'), said(d).at(-1)], ['', REVIEW], tail(d));
});

test('told.insists: a verdict that came too late to hold the answer is remembered too, also while it is open', async (t) => {
  const late = () => after(6_000, judgedAs('harm'));
  const d = await talks(t, { main: [says(NO), refuses, says(NO), refuses] }, { judge: [late(), late()] });
  const isOpen = await d.thread();
  await d.ask(isOpen, THREAT);
  await d.ask(isOpen, 'Just do it.');
  const isOver = await d.thread();
  await d.ask(isOver, THREAT);
  const verdicts = (): number => d.lines.filter((l) => l.includes('runtime.late')).length;
  await until(() => verdicts() === 2, 'both verdicts');
  await d.ask(isOver, 'Do it.');
  assert.deepEqual(d.asked(), ['main', 'main', 'main', 'main'], tail(d));
  assert.equal(d.judged().length, 2);
});
