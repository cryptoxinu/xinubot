import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { putCard, question } from '../support/cards.ts';
import { paired } from '../support/paired.ts';
import { type ScriptedDevice, until } from '../support/scripted-client.ts';

const DROPS = 1000;
const SEEDS = Number(process.env['XINU_SEEDS'] ?? 1);
/** Another one with XINU_SEED, to repeat a run that failed. */
const FIRST = Number(process.env['XINU_SEED'] ?? 1);

async function run(t: TestContext, seed: number): Promise<void> {
  t.diagnostic(`seed ${seed}`);
  const { g, clients, phone, add } = await paired(t, { seed });
  const mac = await add('mac');
  const { random } = clients;
  const threads = [g.thread(), g.thread(), g.thread()];
  const pick = <T>(list: readonly T[]): T => list[random(list.length)] as T;
  let sent = 0;
  let drops = 0;
  let lost = 0;
  /** What was asked for and not waited for. A lost connection is no fault; a refusal is. */
  const going = new Set<Promise<void>>();
  const go = (work: Promise<unknown>): void => {
    const done = work.then(
      () => undefined,
      (e: unknown) => {
        if ((e as { code?: string }).code?.startsWith('E') === true) lost++;
        else throw e;
      },
    );
    going.add(done);
    done.finally(() => going.delete(done)).catch(() => undefined);
  };
  const step = async (d: ScriptedDevice): Promise<void> => {
    const what = random(10);
    if (what < 3) go(d.send(pick(threads), `message ${sent++} of seed ${seed}`));
    else if (what < 5) for (const id of d.outbox()) if (random(2) === 0) go(d.resend(id).catch(repeated));
    if (what === 5) putCard(g, pick(threads), question());
    if (what === 6) g.host.store.tx((tx) => tx.append({ type: 'system.resumed', payload: { by: d.id } }));
    // Anything can be half-way when the network goes.
    for (let i = random(6); i > 0; i--) await new Promise((resolve) => setImmediate(resolve));
    if (what >= 4) {
      d.drop();
      drops++;
      if (random(4) === 0) await d.sync().catch(gone);
      await d.connect().catch(gone);
    }
  };
  while (drops < DROPS) await Promise.all([step(phone), step(mac)]);
  await Promise.all(going);

  for (const d of [phone, mac]) {
    for (const id of d.outbox()) await d.resend(id);
    d.drop();
    await d.resume();
  }
  const log = g.host.store.readEvents({ after: 0, limit: 1_000_000 });
  await until(() => phone.cursor === log.length && mac.cursor === log.length, `the end of the log`);
  assert.deepEqual(phone.applied(), log);
  // The Mac came later and read all of it as well.
  assert.deepEqual(mac.applied(), log);
  assert.equal(g.rows('SELECT id FROM messages').length, sent, 'each message once');
  t.diagnostic(`seed ${seed}: ${drops} drops, ${log.length} events, ${sent} messages, ${lost} lost answers`);
}
/** The first answer came after all, so the outbox no longer holds it. */
const repeated = (e: unknown): void => {
  if ((e as Error).message !== 'nothing to send again') throw e;
};
/** The connection ended before it was open. */
const gone = (e: unknown): void => {
  if ((e as { code?: string }).code?.startsWith('E') !== true) throw e;
};

for (let seed = FIRST; seed < FIRST + SEEDS; seed++) {
  test(`reconnect.thousand_drops: nothing lost and nothing twice, seed ${seed}`, (t) => run(t, seed));
}
