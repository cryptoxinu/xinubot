import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import type { JsonObject, MessageBlock } from '@xinu/proto';
import { dayOf, ownerZone } from '../../src/engine/zone.ts';
import { moneyModule } from '../../src/money/module.ts';
import type { Values } from '../../src/trackers/types.ts';
import { type TrackerLab, trackerLab } from '../trackers/support/lab.ts';

/** An invented export of a broker or a bank. */
export const exported = (name: string): string =>
  readFileSync(join(import.meta.dirname, '..', 'fixtures', 'money-files', name), 'utf8');

export const DAY = 86_400_000;
export type Call = [tool: string, JsonObject];
export const upsert = (collection: string, key: Values, values: Values, more: JsonObject = {}): Call => [
  'tracker',
  { op: 'upsert', collection, key, values, ...more },
];
export const hold = (key: Values, values: Values, more: JsonObject = {}): Call =>
  upsert('holdings', key, values, more);
export const pay = (values: Values, key: Values = {}): Call => upsert('money-transactions', key, values);
export const LARKWING = { instrument: 'Larkwing' };

export interface MoneyLab extends TrackerLab {
  talk: string;
  /** The owner says it, the bot makes one call. `ok`, or why it was refused. */
  tries(text: string | MessageBlock[], c: Call): Promise<string>;
  /** The rows of a tracker, without what code adds to each. */
  held(slug: string): Values[];
  today(ago?: number): string;
}
export async function moneyLab(t: TestContext): Promise<MoneyLab> {
  const x = (await trackerLab(t, { modules: [moneyModule()] })) as MoneyLab;
  assert.equal(await x.h.need('money'), 'ready');
  const crash = x.crash.bind(x);
  x.crash = async () => {
    await crash();
    assert.equal(await x.h.need('money'), 'ready');
  };
  x.talk = x.chat();
  x.tries = async (text, c) => {
    const [said] = await x.does(x.talk, text, c);
    assert.ok(said);
    return said.isError ? said.text : said.value['older'] === undefined ? 'ok' : 'older';
  };
  x.held = (slug) =>
    x
      .records(slug)
      .filter((r) => r.deletedAt === null)
      .map((r) => r.data);
  x.today = (ago = 0) => x.store.readTx((r) => dayOf(x.clock.now() - ago * DAY, ownerZone(r)).name);
  return x;
}
