import type { TestContext } from 'node:test';
import type { JsonObject, PushBody } from '@xinu/proto';
import { pushModule } from '../../src/gateway/push/module.ts';
import type { PushGate } from '../../src/gateway/push/types.ts';
import { FakePush, PUSH_SECRET, PhoneBox, type Pushed } from './fake-push.ts';
import { type GatewayOptions } from './fake-gateway.ts';
import { quiet } from './outside.ts';
import { type Paired, paired } from './paired.ts';
import type { ScriptedDevice } from './scripted-client.ts';

export interface PushLab extends Paired {
  apple: FakePush;
  boxes: Map<string, PhoneBox>;
  /** The secret of the helper; null: the owner has given none. */
  secret: { text: string | null };
  /** Gives the daemon the push address of this phone. */
  register(d: ScriptedDevice, token?: string, more?: JsonObject): Promise<void>;
  /** Waits until so many notices went out, and gives what each says to its device. */
  told(n: number): Promise<PushBody[]>;
  open(p: Pushed): Promise<PushBody>;
  /** Everything that could go out now has gone out. */
  calm(): Promise<void>;
  /** A run of the primary bot in this thread, begun by the owner. */
  run(threadId: string, o?: { source?: string; parent?: string; link?: string; space?: string }): string;
  /** The run ends, with an answer when there are words. */
  ends(runId: string, words?: string, state?: string): void;
  /** A purge of these was applied. */
  forgets(refs: string[]): void;
}

/**
 * The gateway with the real sender, and Apple's part played on this Mac. The phone has given its address. `gate`: what
 * holds something back, in the place of one that lets all of it go.
 */
export async function pushLab(
  t: TestContext,
  { gate = (_, level) => ({ as: 'send', level }), ...o }: GatewayOptions & { gate?: PushGate } = {},
): Promise<PushLab> {
  const apple = await new FakePush().open(t);
  const secret: PushLab['secret'] = { text: PUSH_SECRET };
  const p = await paired(t, {
    ...o,
    modules: [pushModule({ apple: apple.options }), ...(o.modules ?? [])],
    wire(h) {
      h.provide('secretSource', {
        get: () =>
          secret.text === null ? Promise.reject(new Error('nothing there')) : Promise.resolve(secret.text),
      });
      h.extend('attention', (a) => a.install(gate));
      o.wire?.(h);
    },
  });
  const boxes = new Map<string, PhoneBox>();
  const owners = new Map<string, string>();
  let made = 0;
  const x: PushLab = {
    ...{ ...p, apple, boxes, secret },
    async register(d, token = `token-of-${d.id}`, more = {}) {
      const box = boxes.get(d.id) ?? new PhoneBox();
      boxes.set(d.id, box);
      owners.set(token, d.id);
      const { pushKey } = box;
      const address = { kind: 'alert', token, environment: 'production', topic: 'bot.xinu.test', pushKey };
      await d.change('POST', '/push/register', { ...address, ...more });
    },
    open(q) {
      const id = owners.get(q.token) ?? '';
      const box = boxes.get(id);
      if (box === undefined) throw new Error('sent to an address that nobody gave');
      return box.open(id, q.payload);
    },
    async told(n) {
      for (let i = 0; apple.alerts.length < n; i++) {
        if (i > 400) throw new Error(`${String(apple.alerts.length)} notices of ${String(n)}`);
        await quiet(1);
      }
      await x.calm();
      return Promise.all(apple.alerts.map((q) => x.open(q)));
    },
    async calm() {
      const due = (): boolean =>
        p.g.rows("SELECT 1 FROM pushes WHERE state = 'waiting' AND due_at <= ?", p.g.clock.now()).length > 0;
      for (let i = 0; due() || apple.busy > 0; i++) {
        if (i > 400) throw new Error('something still waits to go out');
        await quiet(5);
      }
      await quiet(5);
    },
    run(threadId, { source = 'owner', parent, link, space = 'work' } = {}) {
      const id = `run_${String(++made).padStart(26, '0')}`;
      p.g.host.store.tx((t2) =>
        t2
          .prepare(
            `INSERT INTO runs (id, root_id, parent_id, thread_id, bot, space, source, mode, attended, state, model, lane,
               budget_micro, spent_micro, generation, created_at, link)
             VALUES (?, ?, ?, ?, 'primary', ?, ?, 'ask', 1, 'running', 'm', 'native', 0, 0, 1, 0, ?)`,
          )
          .run([id, parent ?? id, parent ?? null, threadId, space, source, link ?? null]),
      );
      return id;
    },
    ends(runId, words, state = 'succeeded') {
      p.g.host.store.tx((t2) => {
        const threadId = String(
          t2.prepare('SELECT thread_id FROM runs WHERE id = ?').get([runId])?.['thread_id'],
        );
        if (words !== undefined)
          t2.putMessage({
            ...{ threadId, role: 'bot', source: 'bot', origin: 'agent', runId },
            blocks: [{ type: 'text', text: words }],
          });
        t2.prepare('UPDATE runs SET state = ? WHERE id = ?').run([state, runId]);
        t2.append({ type: 'run.state', threadId, payload: { runId, state: state as 'succeeded' } });
      });
    },
    forgets(refs) {
      p.g.host.store.tx((t2) =>
        t2.append({
          type: 'purge.applied',
          payload: { n: 1, tombstoneId: `tmb_${'0'.repeat(26)}`, refs, seqs: [] },
        }),
      );
    },
  };
  await x.register(p.phone);
  await p.g.host.need('push');
  return x;
}
