import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import { setTimeout as rest } from 'node:timers/promises';
import type { NoticeShow, PushBody } from '@xinu/proto';
import type { Sender } from '../../src/gateway/push/sender.ts';
import { asksCheckpoint, checkpoint } from '../support/checkpoints.ts';
import { FakePush, PUSH_SECRET, PhoneBox } from '../support/fake-push.ts';
import { says } from '../support/loop-lab.ts';
import { until } from '../support/model-lab.ts';
import type { ScriptedDevice } from '../support/scripted-client.ts';
import type { Seen, Turn } from '../support/scripted-provider/script.ts';
import { itIsMine, letIn } from '../support/strangers.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

/**
 * The started daemon with a phone that has only its address for pushes left: after `closes` it asks for nothing more and
 * holds no line, as an app that was swiped away.
 */
export interface Alone {
  d: WholeDaemon;
  /** What a run came to, and why. */
  run(id: string): { state: string; reason: string; leg: number | null; needs: string | null };
  /** The app sends this, and a moment later it is gone. */
  orders(text: string): Promise<string>;
  /** What the closed phone was shown, in the order in which it came. */
  heard(): Promise<PushBody[]>;
  /** The sender has finished, including any requests already on their way to Apple. */
  sent(): Promise<void>;
  /** Lets a Mac of the owner in, whose lid is closed then. Opens it again, and says what it has been shown since. */
  mac(): Promise<() => Promise<() => PushBody[]>>;
  /** The next time of this routine comes. Gives how many times there were before it. */
  due(slug: string): Promise<number>;
  /** The next time of this routine comes, and its work is over. Gives its state. */
  comes(slug: string): Promise<string>;
  /** Until so many firings of it were begun and are over. The time goes on slowly meanwhile. */
  over(slug: string, times: number): Promise<string[]>;
  /** The daemon stops, and so much later another one starts with what it has left. */
  restarts(later: number): Promise<void>;
  /** Until this is so. The time goes on slowly meanwhile. */
  reaches(what: string, is: () => boolean): Promise<void>;
  /** Waits until the closed phone was shown one like this. */
  hears(what: (p: PushBody) => boolean): Promise<void>;
  /** Everything of which a failed test wants to know. */
  why(): string;
}

export async function alone(
  t: TestContext,
  answer: Turn[] | ((seen: Seen) => Turn),
  o: Parameters<typeof wholeDaemon>[2] = {},
): Promise<Alone> {
  const apple = await new FakePush().open(t);
  let stretch = 0;
  const turns = Array.isArray(answer)
    ? answer
    : (seen: Seen): Turn =>
        asksCheckpoint(seen) ? says(checkpoint(`Stretch ${++stretch} is done.`)) : answer(seen);
  // Ten in the morning, for what comes of a routine at night waits for the morning.
  const clockOff = new Date().setHours(24 + 10, 0, 0, 0) - Date.now();
  const start = (more: Parameters<typeof wholeDaemon>[2] = {}): Promise<WholeDaemon> =>
    wholeDaemon(t, turns, {
      ...{ apple: apple.options, clockOff, ...o, ...more },
      secrets: { 'push.apns': PUSH_SECRET },
    });
  let d = await start();
  assert.equal(await d.host.need('scheduler'), 'ready', d.lines.slice(-5).join(''));
  const { phone } = d;
  const registered = async (it: ScriptedDevice): Promise<() => Promise<PushBody[]>> => {
    const box = new PhoneBox();
    await it.change('POST', '/push/register', {
      ...{ kind: 'alert', token: `of-${it.id}`, environment: 'production', topic: 'bot.xinu.test' },
      pushKey: box.pushKey,
    });
    return () =>
      Promise.all(
        apple.alerts.filter((p) => p.token === `of-${it.id}`).map((p) => box.open(it.id, p.payload)),
      );
  };
  const heard = await registered(phone);
  const over = async (slug: string, times: number): Promise<string[]> => {
    const states = (): string[] =>
      d
        .rows(
          "SELECT state FROM occurrences WHERE automation = ? AND state NOT IN ('skipped', 'coalesced') ORDER BY id",
          slug,
        )
        .map((r) => String(r['state']));
    const isOver = (s: string): boolean => s !== 'due' && s !== 'running';
    for (const end = performance.now() + 60_000; ; await rest(100)) {
      const now = states();
      if (now.length >= times && now.every(isOver)) return now;
      if (performance.now() > end) assert.fail(`${slug} is not over ${times} times: ${why()}`);
      // What waits a moment, as after a start, is reached.
      if (now.every((s) => s !== 'running')) await d.waited(5000);
    }
  };
  const due = async (slug: string): Promise<number> => {
    const [a] = d.rows('SELECT next_due_at AS at FROM automations WHERE slug = ?', slug);
    const at = a?.['at'];
    if (typeof at !== 'number') assert.fail(`${slug} has no next time: ${why()}`);
    const before = d.rows(
      "SELECT 1 FROM occurrences WHERE automation = ? AND state NOT IN ('skipped', 'coalesced')",
      slug,
    );
    await d.waited(at - d.host.clock.now() - MINUTE);
    await d.waited(MINUTE + 1000);
    return before.length;
  };
  const why = (): string =>
    JSON.stringify([
      d.rows('SELECT id, state, state_reason, needs, wait_ref, leg, link, automation FROM runs'),
      d.rows('SELECT id, state, reason, trigger_key, due_at, started_at FROM occurrences'),
      d.rows('SELECT state, reason, due_at, expires_at FROM pushes'),
      d.rows("SELECT kind, state, json_extract(body, '$.text') AS text FROM cards"),
      d.rows('SELECT state, context FROM drafts'),
      d.lines.filter((l) => /"level":"(error|warn)"/.test(l)).slice(-8),
    ]);
  return {
    get d() {
      return d;
    },
    ...{ heard, over, why },
    sent: () =>
      until(
        'all went out',
        () => d.rows("SELECT 1 FROM pushes WHERE state IN ('waiting', 'sending')").length === 0,
      ),
    async mac() {
      const it = await letIn(d, phone);
      await itIsMine(d, it);
      const shows = (): PushBody[] => it.frames('show').map((f) => (f.frame as unknown as NoticeShow).body);
      it.loses = (frame) => {
        if (frame['type'] === 'show') it.ws?.send(JSON.stringify({ type: 'got', id: frame['id'] ?? '' }));
        return false;
      };
      // Its app has a line for notices. What comes while it sleeps waits there.
      const wakes = (): Promise<void> => it.connect({ path: '/notices' });
      await wakes();
      it.drop();
      await until('it sleeps', () => !(d.host.port('push') as Sender).macs.isOpen(it.id));
      const before = shows().length;
      return async () => {
        await wakes();
        return () => shows().slice(before);
      };
    },
    due,
    async comes(slug) {
      const before = await due(slug);
      return (await over(slug, before + 1)).at(-1) ?? '';
    },
    async reaches(what, is) {
      for (const end = performance.now() + 60_000; !is(); await rest(50)) {
        if (performance.now() > end) assert.fail(`${what}: ${why()}`);
        await d.waited(1000);
      }
    },
    async restarts(later) {
      const off = d.host.clock.now() - Date.now() + later;
      await d.stop();
      const { memory, vault, secrets } = d.mac;
      const again = { root: d.root, secrets: Object.fromEntries(secrets), mac: { memory, vault } };
      d = await start({ again, clockOff: off });
      assert.equal(await d.host.need('scheduler'), 'ready', d.lines.slice(-5).join(''));
    },
    async hears(what) {
      const end = performance.now() + 15_000;
      while (!(await heard()).some(what)) {
        if (performance.now() > end) assert.fail(`the phone heard only ${JSON.stringify(await heard())}`);
        await new Promise((resolve) => setImmediate(resolve));
      }
    },
    run(id) {
      const [r] = d.rows('SELECT state, state_reason, leg, needs FROM runs WHERE id = ?', id);
      return {
        ...{ state: String(r?.['state']), reason: (r?.['state_reason'] ?? '') as string },
        ...{ leg: r?.['leg'] as number | null, needs: r?.['needs'] as string | null },
      };
    },
    async orders(text) {
      const { runId } = await d.phone.send(await d.thread(), text);
      d.phone.close();
      return runId as string;
    },
  };
}
