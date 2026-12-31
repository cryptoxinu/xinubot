import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import type { JsonObject, SystemAnswer, SystemView } from '@xinu/proto';
import { ownerZone } from '../../src/engine/zone.ts';
import type { DaemonModule } from '../../src/host.ts';
import { systemsModule } from '../../src/systems/module.ts';
import { type FixtureWeb, startFixtureWeb } from '../support/fixture-web.ts';
import { calls, says } from '../support/loop-lab.ts';
import { until } from '../support/model-lab.ts';
import { onPlain } from '../support/plain-runner.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';
import { COUNTS, type Sample, asArgs, byHand } from './samples.ts';

export const DAY = 24 * 3_600_000;
/** A little more than the scheduler lets go by after a sleep, and how often a test looks whether it does. */
const CATCH_UP_MS = 121_000;
const LOOK_MS = 500;
/** A call of the tool as a model makes it. */
export const system = (operation: string, args: JsonObject = {}): Turn =>
  calls({ name: 'tool_call', args: { op: 'call', name: 'system', operation, args } });
export const tries = (s: Sample, more: JsonObject = {}): Turn => system('try', asArgs(s, more));
export const reads = (...urls: string[]): Turn => calls({ name: 'web_fetch', args: { op: 'fetch', urls } });

type Options = NonNullable<Parameters<typeof wholeDaemon>[2]>;
/**
 * The daemon with the modules that ship and the sites of the test. Only the sandbox is played: the code of a step runs in a
 * child as it is, for the computers of the trials have no sandbox of ours.
 */
export async function systemDay(
  t: TestContext,
  turns: Parameters<typeof wholeDaemon>[1],
  o: Options & {
    sites?: (web: FixtureWeb, now: () => number) => void;
    /** Another form of the module, with the same code in it. */
    swapSystems?: (root: string) => DaemonModule;
  } = {},
) {
  const web = await startFixtureWeb(t);
  let x: WholeDaemon | null = null;
  o.sites?.(web, () => x?.host.clock.now() ?? Date.now());
  const d = await wholeDaemon(t, turns, {
    ...{ web, ...o },
    swap: (m, root) =>
      m.name === 'systems'
        ? (o.swapSystems?.(root) ?? onPlain((sandbox) => systemsModule({ dir: { root }, sandbox })))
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
    /** Which runs failed, and why, for the message of a test. */
    failed: (): string =>
      JSON.stringify(
        d.rows(
          "SELECT rowid, step, reason, log, due_at, created_at FROM system_runs WHERE result = 'failed'",
        ),
      ) + logOf(d),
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
    /** It is noon, so the first step of the next morning is the first of the day. */
    async noon(): Promise<void> {
      const now = d.host.clock.now();
      const day = Temporal.Instant.fromEpochMilliseconds(now).toZonedDateTimeISO(d.store.readTx(ownerZone));
      const noon = day.withPlainTime('12:00');
      const next = noon.epochMilliseconds > now ? noon : noon.add({ days: 1 });
      await d.waited(next.epochMilliseconds - now);
    },
    /**
     * The time goes on to each step that comes next, until so many have run. The owner opens what came. To the daemon the
     * computer has slept through each of these jumps, so it lets two minutes go by before it makes up for a step.
     */
    async morning(steps: number): Promise<void> {
      const all = y.runs().length + steps;
      while (y.runs().length < all) {
        const n = y.runs().length;
        const [next] = d.rows(
          "SELECT min(next_due_at) AS at FROM automations WHERE slug GLOB 'sys-*' AND enabled = 1",
        );
        await d.waited(Math.max(0, Number(next?.['at']) - d.host.clock.now()) + 1000);
        let looked = performance.now();
        await until(
          'the step that is due',
          () => {
            if (y.runs().length > n && rested()) return true;
            const waits = d.rows(
              "SELECT 1 FROM occurrences WHERE state = 'due' AND started_at IS NULL AND automation GLOB 'sys-*'",
            );
            if (waits.length > 0 && performance.now() - looked > LOOK_MS) {
              looked = performance.now();
              void d.waited(CATCH_UP_MS);
            }
            return false;
          },
          60_000,
        );
      }
      await y.kept(all);
      for (const c of d.rows(
        'SELECT card_id AS id FROM deliveries WHERE seen_at IS NULL AND card_id IS NOT NULL',
      ))
        await d.phone.change('POST', `/cards/${String(c['id'])}/seen`);
    },
  };
  return y;
}

/** Time passes, with room for a look between two steps of it, until this holds. */
export async function passes(y: Awaited<ReturnType<typeof systemDay>>, what: string, holds: () => boolean) {
  let last = performance.now();
  await until(
    what,
    () => {
      if (holds()) return true;
      if (performance.now() - last > 1500) {
        last = performance.now();
        void y.d.waited(61_000);
      }
      return false;
    },
    90_000,
  ).catch((e: unknown) => {
    throw new Error(`${what}: ${y.failed()}`, { cause: e });
  });
}

export const logOf = (x: WholeDaemon): string => x.lines.slice(-8).join('');

/** What each call of the run gave back to the model, in its order. */
export const answers = (y: Awaited<ReturnType<typeof systemDay>>, from = 0): string[] =>
  y.d.script.seen.slice(from).map((s) => s.blocks.at(-1)?.body ?? '');
type DayOptions = NonNullable<Parameters<typeof systemDay>[2]>;
/**
 * A daemon with the counter of the test in force: one step that is started by hand. `first`: what the bot reads before it
 * tries, for the owner has named each address. `isPrivate`: in a talk of the phone alone.
 */
export async function counter(
  t: TestContext,
  turns: Turn[] = [],
  s: Sample = byHand(COUNTS),
  { first = [], isPrivate = false, ...o }: DayOptions & { first?: Turn[]; isPrivate?: boolean } = {},
) {
  const y = await systemDay(t, [...first, tries(s), says('Tap Keep.'), ...turns], o);
  const thread = await (isPrivate ? privateThread(y.d) : y.d.thread());
  const asks = ['Count for me.', ...((s.manifest['inputs'] ?? []) as string[])].join(' ');
  assert.equal(await y.d.ask(thread, asks), 'succeeded', logOf(y.d));
  const [keep] = y.notices('system_keep');
  assert.ok(keep, y.back());
  await y.d.phone.answer(keep.id, { action: 'other' });
  assert.equal(y.stored('counter')?.['state'], 'on');
  return { ...y, thread };
}
/** The bot tries it and puts its sheet up. */
export const builds = (s: Sample): Turn[] => [
  tries(s),
  system('propose', { slug: s.manifest['slug'] ?? null }),
  says('It runs.'),
];
/** The owner signs the one sheet that the bot puts up, and the run goes on to its end. Gives what stood on it. */
export async function signed(
  { d, back }: Pick<Awaited<ReturnType<typeof systemDay>>, 'd' | 'back'>,
  thread: string,
  asks = 'Build it for me.',
): Promise<string> {
  assert.equal(await d.ask(thread, asks), 'needs_owner', `${back()}${logOf(d)}`);
  const [card] = d.rows("SELECT body FROM cards WHERE kind = 'approval' ORDER BY rowid DESC LIMIT 1");
  assert.equal(await d.settled(await d.approve(), 'needs_owner'), 'succeeded', `${back()}${logOf(d)}`);
  return String(card?.['body']);
}
export const refused = async (work: Promise<unknown>): Promise<string> => {
  try {
    return `not refused: ${JSON.stringify(await work)}`;
  } catch (e) {
    return String(e) + JSON.stringify(e);
  }
};

/** A talk that the phone alone reads. */
export async function privateThread(d: WholeDaemon): Promise<string> {
  const id = await d.thread();
  d.store.tx((tx) => tx.prepare('UPDATE threads SET private_to = ? WHERE id = ?').run([d.phone.id, id]));
  return id;
}
/** All that was said in a talk is gone, with whatever was made of it. */
export async function purgeTalk(d: WholeDaemon, thread: string): Promise<void> {
  const purger = d.host.port('purger');
  const said = d.rows('SELECT id FROM messages WHERE thread_id = ?', thread).map((m) => String(m['id']));
  const all = await purger.gather([`title:${thread}`, ...said]);
  assert.ok(all !== null);
  d.store.tx((tx) => purger.begin(tx, all, false));
  await purger.resume();
  await until(
    'its history is clean',
    () => d.rows("SELECT 1 FROM meta WHERE key = 'systems_history'").length === 0,
    60_000,
  );
}
