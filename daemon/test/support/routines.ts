import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import * as fits from '@xinu/proto/validators';
import type { Automation } from '../../src/scheduler/automation.ts';
import { automationApp } from './automation-app.ts';
import { WHY, automation, every } from './automations.ts';
import { Refused, type ScriptedDevice } from './scripted-client.ts';
import { type WholeDaemon, wholeDaemon } from './whole-daemon.ts';

const HOUR = 60 * 60_000;
type More<F> = F extends (t: never, ...more: infer R) => unknown ? R : never;

/** Routines that no clock starts while the test runs: their time is twelve hours from now. */
export function makers(now: number) {
  const trigger = every(`0 ${new Date(now + 12 * HOUR).getUTCHours()} * * *`, 'UTC');
  return {
    daily: (slug: string, prompt = 'Look at the shop.', o: Partial<Automation> = {}): Automation =>
      automation({ slug, prompt, why: WHY, trigger, ...o }),
    /** A script that asks no model and reads nothing: it needs nobody's yes. */
    free: (slug: string, o: Partial<Automation> = {}): Automation => automation({ slug, trigger, ...o }),
  };
}
export async function routines(t: TestContext, ...how: More<typeof wholeDaemon>) {
  const d = await wholeDaemon(t, ...how);
  assert.equal(await d.host.need('scheduler'), 'ready', d.lines.slice(-8).join(''));
  return { d, app: automationApp(d.phone), ...makers(d.host.clock.now()) };
}

export const act = async (by: ScriptedDevice, slug: string, what: 'run' | 'state', body: JsonObject = {}) =>
  by.change('POST', `/automations/primary/${slug}/${what}`, body);
export const run = async (by: ScriptedDevice, slug = 'shop', body: JsonObject = {}) => {
  const answer: unknown = await act(by, slug, 'run', body);
  assert.ok(fits.validateAutomationRunAnswer(answer), JSON.stringify(answer));
  return answer;
};
/** Refused because it is another one by now, with the one that is there. */
export const isNow = (there: JsonObject) => (e: unknown) => {
  assert.ok(e instanceof Refused && e.code === 'conflict', String(e));
  assert.deepEqual(e.answer.body['details'], { reason: 'changed', ...there });
  return true;
};
export const begun = (d: WholeDaemon): number => d.rows('SELECT id FROM occurrences').length;
