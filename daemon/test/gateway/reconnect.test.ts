import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { CardChanged, DeviceEnrolled } from '@xinu/proto';
import type { EventRow } from '../../src/store/index.ts';
import { sayMetric } from '../../../evals/src/say.ts';
import { putCard, question } from '../support/cards.ts';
import { paired } from '../support/paired.ts';
import { Tally } from '../support/tally.ts';
import { type ScriptedDevice, until } from '../support/scripted-client.ts';

const DROPS = 1000;
const SEEDS = Number(process.env['XINU_SEEDS'] ?? 1);
/** Another one with XINU_SEED, to repeat a run that failed. */
const FIRST = Number(process.env['XINU_SEED'] ?? 1);

/** The texts that are in the first list more often than in the second. */
function more(these: readonly string[], than: readonly string[]): string[] {
  const left = new Map<string, number>();
  for (const text of than) left.set(text, (left.get(text) ?? 0) + 1);
  return these.filter((text) => {
    const there = left.get(text) ?? 0;
    left.set(text, there - 1);
    return there < 1;
  });
}

async function run(t: TestContext, seed: number): Promise<void> {
  t.diagnostic(`seed ${seed}`);
  const { g, clients, phone, add } = await paired(t, { seed });
  const mac = await add('mac');
  const { random } = clients;
  const threads = [g.thread(), g.thread(), g.thread()];
  const pick = <T>(list: readonly T[]): T => list[random(list.length)] as T;
  const sent: string[] = [];
  let drops = 0;
  const tally = new Tally();
  const dropsOf = new Map<ScriptedDevice, number>();
  const watch = (d: ScriptedDevice, phase: string, work: () => Promise<unknown>): Promise<void> =>
    tally.watch(phase, () => dropsOf.get(d) ?? 0, work);
  /** What was asked for and not waited for. */
  const going = new Set<Promise<void>>();
  const go = (work: Promise<void>): void => {
    going.add(work);
    void work.finally(() => going.delete(work));
  };
  const step = async (d: ScriptedDevice): Promise<void> => {
    const what = random(10);
    if (what < 3) {
      const text = `message ${sent.length} of seed ${seed}`;
      sent.push(text);
      go(watch(d, 'send', () => d.send(pick(threads), text)));
    } else if (what < 5)
      for (const id of d.outbox())
        if (random(2) === 0) go(watch(d, 'resend', () => d.resend(id).catch(repeated)));
    if (what === 5) putCard(g, pick(threads), question());
    if (what === 6) g.host.store.tx((tx) => tx.append({ type: 'system.resumed', payload: { by: d.id } }));
    // Anything can be half-way when the network goes.
    for (let i = random(6); i > 0; i--) await new Promise((resolve) => setImmediate(resolve));
    if (what >= 4) {
      dropsOf.set(d, (dropsOf.get(d) ?? 0) + 1);
      d.drop();
      drops++;
      if (random(4) === 0) await watch(d, 'sync', () => d.sync());
      await watch(d, 'stream', () => d.connect());
    }
  };
  while (drops < DROPS) await Promise.all([step(phone), step(mac)]);
  await Promise.all(going);
  assert.deepEqual(tally.unexpected, []);

  for (const d of [phone, mac]) {
    for (const id of d.outbox()) await d.resend(id);
    d.drop();
    await d.resume();
  }
  const log = g.host.store.readEvents({ after: 0, limit: 1_000_000 });
  await until(() => phone.cursor === log.length && mac.cursor === log.length, `the end of the log`);
  const got = [phone, mac].map((d) => d.applied().map((e) => e.seq));
  const stored = g
    .rows("SELECT json_extract(blocks, '$[0].text') AS text FROM messages")
    .map((m) => String(m['text']));
  const [lostTexts, doubledTexts] = [more(sent, stored), more(stored, sent)];
  const lost = got.reduce((n, seqs) => n + log.filter((e) => !seqs.includes(e.seq)).length, 0);
  const doubled = got.reduce((n, seqs) => n + seqs.length - new Set(seqs).size, 0);
  sayMetric(t, 'reconnect.lost', lost + lostTexts.length, drops);
  sayMetric(t, 'reconnect.doubled', doubled + doubledTexts.length, drops);
  // The Mac came later and read all of it as well. Neither is told of its own enrolment, and the Mac not of the question
  // whose it is. That one is not in its counts, which are then those of the moment that it reads them.
  const seenBy = (d: ScriptedDevice, e: EventRow): object => {
    const p = e.payload as unknown as Partial<DeviceEnrolled & CardChanged>;
    const body: object = p.card?.body ?? {};
    const isAsked = d === mac && 'code' in body && body.code === 'device_enrolled';
    if (isAsked || (e.type === 'device.enrolled' && p.device?.id === d.id))
      return { seq: e.seq, type: 'withheld', payload: {}, at: e.at };
    return d === mac && e.type === 'inbox.changed' ? { ...e, payload: {} } : e;
  };
  for (const d of [phone, mac])
    assert.deepEqual(
      d.applied().map((e) => (d === mac && e.type === 'inbox.changed' ? { ...e, payload: {} } : e)),
      log.map((e) => seenBy(d, e)),
    );
  const counts = mac.applied().findLast((e) => e.type === 'inbox.changed')?.payload;
  assert.deepEqual(counts, { ...g.host.store.inbox(mac.id) });
  assert.deepEqual([lostTexts, doubledTexts], [[], []], 'each message once');
  t.diagnostic(
    `seed ${seed}: ${drops} drops, ${log.length} events, ${sent.length} messages. ${tally.words()}`,
  );
}
/** The first answer came after all, so the outbox no longer holds it. */
const repeated = (e: unknown): void => {
  if ((e as Error).message !== 'nothing to send again') throw e;
};

test('reconnect.compared: a message stored twice in place of another is one lost and one doubled', () => {
  const [sent, stored] = [
    ['a', 'b'],
    ['a', 'a'],
  ];
  assert.deepEqual([more(sent, stored), more(stored, sent)], [['b'], ['a']]);
  assert.deepEqual(more(sent, ['b', 'a']), []);
});

test('reconnect.tally: a refusal is never taken for a lost connection, nor a failed connect for a drop', async () => {
  const tally = new Tally();
  let dropped = 0;
  const fails = (o: object, drops = 0): Promise<void> =>
    tally.watch(
      'send',
      () => dropped,
      () => {
        dropped += drops;
        return Promise.reject(Object.assign(new Error('no'), o));
      },
    );
  await fails({ code: 'ECONNRESET' }, 1);
  await fails({ code: 'ETIMEDOUT', syscall: 'connect' });
  await fails({ code: 'EADDRNOTAVAIL', syscall: 'connect' }, 1);
  await fails({ code: 'ETIMEDOUT' }, 1);
  await fails({ code: 'ETIMEDOUT', syscall: 'read' });
  await fails({ code: 'EMFILE' }, 1);
  await fails({ code: 'ECONNRESET' });
  await fails({ code: 'conflict' }, 1);
  assert.deepEqual(
    [tally.drops, [...tally.connects]],
    [
      1,
      [
        ['send ETIMEDOUT', 2],
        ['send EADDRNOTAVAIL', 1],
      ],
    ],
  );
  assert.deepEqual(tally.unexpected, [
    'send: ETIMEDOUT no',
    'send: EMFILE no',
    'send: ECONNRESET no',
    'send: conflict no',
  ]);
});

for (let seed = FIRST; seed < FIRST + SEEDS; seed++) {
  test(`reconnect.thousand_drops: nothing lost and nothing twice, seed ${seed}`, (t) => run(t, seed));
}
