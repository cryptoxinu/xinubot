import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import type { JsonObject, SystemAnswer, SystemView } from '@xinu/proto';
import type { DaemonModule } from '../../src/host.ts';
import { systemsModule } from '../../src/systems/module.ts';
import { type FixtureWeb, startFixtureWeb } from '../support/fixture-web.ts';
import { calls } from '../support/loop-lab.ts';
import { until } from '../support/model-lab.ts';
import { plainRunner } from '../support/plain-runner.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';
import { type Sample, asArgs } from './samples.ts';

export const DAY = 24 * 3_600_000;
/** A call of the tool as a model makes it. */
export const system = (operation: string, args: JsonObject = {}): Turn =>
  calls({ name: 'tool_call', args: { op: 'call', name: 'system', operation, args } });
export const tries = (s: Sample, more: JsonObject = {}): Turn => system('try', asArgs(s, more));
export const reads = (...urls: string[]): Turn => calls({ name: 'web_fetch', args: { urls } });

type Options = NonNullable<Parameters<typeof wholeDaemon>[2]>;
/**
 * The daemon with the modules that ship and the sites of the test. Only the sandbox is played: the code of a step runs in a
 * child as it is, for the computers of the trials have no sandbox of ours.
 */
export async function systemDay(
  t: TestContext,
  turns: Turn[],
  o: Options & {
    sites?: (web: FixtureWeb, now: () => number) => void;
    /** Another form of the module, with the same code in it. */
    swapSystems?: (root: string) => DaemonModule;
  } = {},
) {
  const web = await startFixtureWeb(t);
  let x: WholeDaemon | null = null;
  o.sites?.(web, () => x?.host.clock.now() ?? Date.now());
  const { sites: _, swapSystems, ...options } = o;
  const d = await wholeDaemon(t, turns, {
    ...{ web, ...options },
    swap: (m, root) =>
      m.name === 'systems'
        ? (swapSystems?.(root) ?? systemsModule({ dir: { root }, sandbox: plainRunner }))
        : (o.swap?.(m, root) ?? m),
  });
  x = d;
  for (const part of ['scheduler', 'triggers', 'systems'])
    assert.equal(await d.host.need(part), 'ready', logOf(d));
  const rested = (): boolean =>
    d.rows("SELECT 1 FROM occurrences WHERE state IN ('due', 'running') AND automation GLOB 'sys-*'")
      .length === 0;
  const y = {
    ...{ d, web },
    /** What the last call gave back to the model. */
    back: (): string => d.script.seen.at(-1)?.blocks.at(-1)?.body ?? '',
    cards: (kind = 'text'): string[] =>
      d
        .rows('SELECT body FROM cards WHERE kind = ? ORDER BY rowid', kind)
        .map((c) => (JSON.parse(String(c['body'])) as { markdown?: string }).markdown ?? String(c['body'])),
    notices: (code: string): { id: string; text: string; state: string }[] =>
      d
        .rows(
          `SELECT id, state, json_extract(body, '$.text') AS text FROM cards
           WHERE kind = 'notice' AND json_extract(body, '$.code') = ? ORDER BY rowid`,
          code,
        )
        .map((c) => ({ id: String(c['id']), text: String(c['text']), state: String(c['state']) })),
    asked: (): number => d.rows("SELECT id FROM cards WHERE kind = 'approval'").length,
    runs: (more = '') => d.rows(`SELECT * FROM system_runs ${more} ORDER BY created_at, rowid`),
    stored: (slug: string) => d.rows('SELECT * FROM systems WHERE slug = ?', slug)[0],
    one: async (slug: string): Promise<SystemAnswer> =>
      (await d.phone.call('GET', `/systems/primary/${slug}`)) as unknown as SystemAnswer,
    state: async (slug: string, state: string): Promise<SystemView> =>
      (await d.phone.change('POST', `/systems/primary/${slug}/state`, { state }))[
        'system'
      ] as unknown as SystemView,
    start: async (slug: string, step: string, more: JsonObject = {}): Promise<unknown> =>
      (await d.phone.change('POST', `/systems/primary/${slug}/steps/${step}/run`, more))['fired'],
    /** Until every step that has begun is over, and `n` runs are kept. */
    async kept(n: number): Promise<void> {
      const what = (): string =>
        `${n} runs, and there are ${y.runs().length}: ${JSON.stringify(d.rows("SELECT automation, state, reason, due_at FROM occurrences WHERE automation GLOB 'sys-*' ORDER BY rowid DESC LIMIT 4"))}${logOf(d)}`;
      await until('the steps are over', () => y.runs().length >= n && rested(), 60_000).catch(
        (e: unknown) => {
          throw new Error(what(), { cause: e });
        },
      );
      assert.equal(y.runs().length, n, what());
    },
    /** A day goes by, and with it the time of each daily step. The owner opens what came. */
    async morning(steps: number): Promise<void> {
      const n = y.runs().length;
      await d.waited(DAY);
      await y.kept(n + steps);
      for (const c of d.rows(
        'SELECT card_id AS id FROM deliveries WHERE seen_at IS NULL AND card_id IS NOT NULL',
      ))
        await d.phone.change('POST', `/cards/${String(c['id'])}/seen`);
    },
  };
  return y;
}
export const logOf = (x: WholeDaemon): string => x.lines.slice(-8).join('');
