import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import type { PushBody } from '@xinu/proto';
import { asksCheckpoint, checkpoint } from '../support/checkpoints.ts';
import { FakePush, PUSH_SECRET, PhoneBox } from '../support/fake-push.ts';
import { says } from '../support/loop-lab.ts';
import type { Seen, Turn } from '../support/scripted-provider/script.ts';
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
  const d = await wholeDaemon(t, turns, {
    ...{ apple: apple.options, ...o },
    secrets: { 'push.apns': PUSH_SECRET },
  });
  assert.equal(await d.host.need('scheduler'), 'ready', d.lines.slice(-5).join(''));
  const box = new PhoneBox();
  await d.phone.change('POST', '/push/register', {
    ...{ kind: 'alert', token: 'the-phone', environment: 'production', topic: 'bot.xinu.test' },
    pushKey: box.pushKey,
  });
  const heard = (): Promise<PushBody[]> =>
    Promise.all(apple.alerts.map((p) => box.open(d.phone.id, p.payload)));
  return {
    ...{ d, heard },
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
        ...{ state: String(r?.['state']), reason: String(r?.['state_reason'] ?? '') },
        ...{ leg: r?.['leg'] as number | null, needs: r?.['needs'] as string | null },
      };
    },
    async orders(text) {
      const { runId } = await d.phone.send(await d.thread(), text);
      d.phone.close();
      return runId as string;
    },
    why: () =>
      JSON.stringify([
        d.rows('SELECT id, state, state_reason, needs, wait_ref, leg, link, automation FROM runs'),
        d.rows('SELECT id, state, reason, trigger_key FROM occurrences'),
        d.rows("SELECT kind, state, json_extract(body, '$.text') AS text FROM cards"),
        d.lines.filter((l) => /"level":"(error|warn)"/.test(l)).slice(-8),
      ]),
  };
}
