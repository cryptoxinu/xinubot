import assert from 'node:assert/strict';
import type { JsonObject } from '@xinu/proto';
import { testChrome } from './browser-lab.ts';
import type { FixtureWeb } from './fixture-web.ts';
import { textOf } from './loop-lab.ts';
import type { ScriptEvent, Turn } from './scripted-provider/script.ts';
import { type WholeDaemon, wholeDaemon } from './whole-daemon.ts';

const seenBy = (d: WholeDaemon): string =>
  textOf(d.script.seen.at(-1)).replaceAll('\\"', '"').replaceAll('\\n', '\n');
const lastOf = (seen: string, name: string): string =>
  [...seen.matchAll(new RegExp(`"${name}":"([^"]+)"`, 'g'))].at(-1)?.[1] ??
  assert.fail(`no ${name} in ${seen}`);

/** The turns of a scripted model that uses the browser in the whole daemon. */
export const says = (text: string, ...before: ScriptEvent[]): Turn => ({
  events: [...before, { text }, { stop: 'end' }],
});
export const browser = (args: JsonObject): Turn => ({
  events: [{ tool_call: { name: 'browser', args } }, { stop: 'tool_calls' }],
});
/** Another look at the tab that it used last. */
export const looks = (d: () => WholeDaemon): Turn => ({
  get events() {
    return browser({ op: 'snapshot', tab: lastOf(seenBy(d()), 'tab') }).events;
  },
});
/** An act of a model that reads what the page looked like last. */
export const acts = (d: () => WholeDaemon, action: (outline: string) => JsonObject): Turn => ({
  get events() {
    const seen = seenBy(d());
    const last = (name: string): string => lastOf(seen, name);
    const outline = seen.slice(seen.lastIndexOf('[page '));
    const at = { tab: last('tab'), snapshotId: last('snapshotId') };
    return browser({ op: 'act', ...at, action: action(outline) }).events;
  },
});
type Started = Parameters<typeof wholeDaemon>;
export const started = async (t: Started[0], web: FixtureWeb, turns: Started[1], more: Started[2] = {}) => {
  const d = await wholeDaemon(t, turns, { web, browser: testChrome(web), ...more });
  assert.equal(await d.host.need('browser'), 'ready');
  return d;
};
export const cards = (d: WholeDaemon, kind: string) =>
  d.rows('SELECT id, state FROM cards WHERE kind = ? ORDER BY id', kind);
/** Waits for a card that comes only after a real Chrome has done its part, on a machine that other tests share. */
export async function cardComes(d: WholeDaemon, kind: string, told: () => string): Promise<void> {
  const end = performance.now() + 90_000;
  while (cards(d, kind).length === 0) {
    const said = (): string => `no card "${kind}" came: ${told()} ${d.lines.slice(-6).join('')}`;
    const isOver =
      d.rows("SELECT 1 FROM runs WHERE state NOT IN ('succeeded', 'failed', 'cancelled')").length === 0;
    assert.ok(!isOver && performance.now() < end, said());
    await new Promise((go) => setTimeout(go, 50));
  }
}
