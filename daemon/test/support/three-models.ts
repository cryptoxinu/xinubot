import type { TestContext } from 'node:test';
import type { JsonObject, ModelDoorsAnswer, ModelPickerAnswer } from '@xinu/proto';
import { NO_PRICE, PriceBook } from '../../src/models/prices.ts';
import type { Turn } from './scripted-provider/script.ts';
import { type SignIn, accountId } from './sign-in.ts';
import { sign } from './two-models.ts';
import { type WholeDaemon, wholeDaemon } from './whole-daemon.ts';

/** A sign-in of a company that nobody knows, with three models. Only the first is allowed and has a price. */
export const THREE: Omit<SignIn, 'baseUrl' | 'keyName'> = {
  ...{ id: 'B', label: 'Another key', slug: 'other', wire: 'openai_compatible', model: 'swift-1' },
  others: ['plain-1', 'grand-1'],
};
export const ITS_ID = accountId('B');

export const picker = async (d: WholeDaemon, query: string): Promise<ModelPickerAnswer> =>
  (await d.phone.call('GET', `/models/picker?${query}`)) as unknown as ModelPickerAnswer;
export const doors = async (d: WholeDaemon): Promise<ModelDoorsAnswer> =>
  (await d.phone.call('GET', '/models/doors')) as unknown as ModelDoorsAnswer;

/** What the owner enters for a model, in dollars for a million tokens. */
export function price(
  d: WholeDaemon,
  model: string,
  input: number,
  output: number,
  provider = 'other',
): void {
  const micro = (dollars: number): number => dollars * 1_000_000;
  d.store.tx((t) =>
    new PriceBook(() => d.store, d.host.clock).put(t, {
      ...{ ...NO_PRICE, input: micro(input), cached: micro(input / 10), write: micro(input) },
      ...{ output: micro(output), provider, model, source: 'owner', validFrom: d.host.clock.now() },
    }),
  );
}

/**
 * Beside `main` of `fake` a small, a middle and a strong model of `other`, all of them allowed at once. `signIns`: others
 * beside that one.
 */
export async function threeModels(
  t: TestContext,
  turns: Turn[],
  {
    signIns = [],
    ...more
  }: Pick<
    NonNullable<Parameters<typeof wholeDaemon>[2]>,
    'modelClock' | 'sees' | 'fixtures' | 'background' | 'signIns' | 'swap'
  > = {},
): Promise<WholeDaemon> {
  const d = await wholeDaemon(t, turns, { ...more, signIns: [THREE, ...signIns] });
  await d.host.need('bots');
  price(d, 'swift-1', 1, 5);
  price(d, 'plain-1', 3, 15);
  price(d, 'grand-1', 5, 25);
  await d.phone.change('POST', '/models/allow', { profile: ITS_ID, spaces: ['personal'], every: true });
  await sign(d);
  return d;
}

/** The talk is left to Automatic, which asks `other` first. */
export async function leftToAutomatic(d: WholeDaemon, askFirst: string | null = 'other'): Promise<string> {
  const id = await d.thread();
  const choice: JsonObject = { refs: [], mode: 'automatic' };
  await d.phone.change('POST', '/models/automatic', { askFirst });
  await d.phone.change('POST', '/models/choice', { role: 'talk', scope: 'thread', id, choice });
  return id;
}
