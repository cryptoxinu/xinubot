import assert from 'node:assert/strict';
import type { JsonObject, View } from '@xinu/proto';
import { HOLD_MS } from '../../src/second-opinion/opinions.ts';
import { NONE } from '../../src/tools/labels.ts';
import { until } from '../support/model-lab.ts';
import type { Seen, Turn } from '../support/scripted-provider/script.ts';
import { cards } from '../support/two-models.ts';
import type { WholeDaemon } from '../support/whole-daemon.ts';

export const FIRST = 'Buy it, because the rent is as high as the rate.';
export const SECOND = 'Rent it. Prices there have fallen for two years.\n\nYou would have to check the fees.';
export const LINES = {
  first: 'Buying costs as much as renting.',
  second: 'Renting is safer while prices fall.',
  agree: 'Both say that the monthly cost is much the same.',
  differ: 'The first says buy, the second says rent.',
};
export const QUESTION = 'Where is it better to live, in a flat of mine or in a rented one?';

export const by = (model: string, text: string): Turn => ({
  expect: { model },
  events: [{ text }, { stop: 'end' }],
});
export const fault = (model: string): Turn => ({
  expect: { model },
  events: [{ error: { code: 'model_missing' } }],
});
export const compares = (model = 'plain-1'): Turn => by(model, JSON.stringify(LINES));

/** All that a request says, with its system text. */
export const saidTo = (d: WholeDaemon, n: number): string => {
  const seen = d.script.seen[n] as Seen;
  return [...seen.head.map((h) => h.body), ...seen.blocks.map((b) => b.text ?? b.body)].join('\n');
};

export const asking = (d: WholeDaemon): { id: string; body: JsonObject }[] =>
  cards(d, 'notice').filter((c) => c.state === 'open' && c.body['code'] === 'second_opinion');
/** The open cards that ask whether to ask. */
export const offers = (d: WholeDaemon): string[] =>
  cards(d, 'question')
    .filter((c) => c.state === 'open' && /^Shall another model look/.test(c.body['prompt'] as string))
    .map((c) => c.id);
export const over = (d: WholeDaemon): string[] =>
  cards(d, 'notice').flatMap((c) =>
    c.body['code'] === 'second_opinion_over' ? [c.body['text'] as string] : [],
  );

/** The time in which a tap back costs nothing is over. */
export async function held(d: WholeDaemon): Promise<void> {
  await until('the line that says who is asked', () => asking(d).length === 1);
  // The wish itself has woken who asks, long before its turn after a start.
  assert.equal(await d.host.need('second-opinion'), 'ready');
  await d.waited(HOLD_MS);
}
export async function settled(d: WholeDaemon): Promise<void> {
  await until('the end of the second opinion', () => asking(d).length === 0);
}

/** The one view of a talk, as the phone reads it. */
export async function viewIn(d: WholeDaemon, threadId: string): Promise<View> {
  const [card, ...more] = cards(d, 'view', threadId);
  assert.ok(card !== undefined && more.length === 0, d.lines.slice(-8).join(''));
  const { view } = await d.phone.call('GET', `/views/${card.body['viewId'] as string}`);
  return view as unknown as View;
}
export const label = (d: WholeDaemon, threadId: string, more: Partial<typeof NONE>): void =>
  void d.store.tx((t) =>
    t
      .prepare('UPDATE threads SET labels = ? WHERE id = ?')
      .run([JSON.stringify({ ...NONE, spaces: ['personal'], ...more }), threadId]),
  );
export const spentOn = (d: WholeDaemon, runId: string): number =>
  d.rows('SELECT id FROM usage WHERE run_id = ?', runId).length;
