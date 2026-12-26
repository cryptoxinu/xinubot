import assert from 'node:assert/strict';
import { type TestContext, describe, test } from 'node:test';
import { systemClock } from '../../src/clock.ts';
import { createLogger } from '../../src/log.ts';
import { PatternRedactor } from '../../src/redact/pattern-redactor.ts';
import { dataDir } from '../../src/store/datadir.ts';
import type { OpenedStore } from '../../src/store/index.ts';
import { type DaemonProcess, startDaemon } from '../support/daemon-process.ts';
import { owner, signed } from '../support/engine-start.ts';
import { until } from '../support/model-lab.ts';
import { freePort } from '../support/program.ts';
import { quickStore } from '../support/quick-store.ts';
import { ScriptedClients } from '../support/scripted-client.ts';
import { ScriptedProvider, type Turn } from '../support/scripted-provider/script.ts';
import { wireServer } from '../support/scripted-provider/wire-server.ts';
import { putSignIn } from '../support/sign-in.ts';
import { filesIn, finds, withTables } from '../support/spellings.ts';
import { tempRoot } from '../support/temp-store.ts';

const VALUE = 'marigoldfield';
const KEY = 'provider.fake';

/** Reads or prepares the database while no daemon has it open. */
function between<T>(data: string, work: (store: OpenedStore) => T): T {
  const redactor = new PatternRedactor();
  const log = createLogger({ write: () => undefined, clock: systemClock, redactor });
  const store = quickStore({ dir: dataDir(data), clock: systemClock, redactor, log });
  try {
    return work(store);
  } finally {
    store.close();
  }
}
const rowsOf = (data: string, sql: string): Record<string, unknown>[] =>
  between(data, (s) => s.readTx((r) => r.prepare(sql).all()));

/** `isDone`: it was in the vault before the process ended. Else the model is told so and calls once more. */
async function killedAt(t: TestContext, point: string, isDone: boolean): Promise<void> {
  const [data, port] = [tempRoot(t), await freePort()];
  const model = { provider: 'fake', model: 'main', contextTokens: 200_000, maxOutputTokens: 16_000 };
  const args = {
    ...{ op: 'call', name: 'vault_catch', operation: 'catch' },
    args: { quote: VALUE },
  };
  const call: Turn = { events: [{ tool_call: { name: 'tool_call', args } }, { stop: 'tool_calls' }] };
  const script = new ScriptedProvider(
    {
      models: [{ ...model, capabilities: ['cache'] }],
      turns: [
        call,
        ...(isDone ? [] : [call]),
        { events: [{ text: 'It is in the vault.' }, { stop: 'end' }] },
      ],
    },
    systemClock,
  );
  const server = await wireServer(t, { script, clock: systemClock, provider: { anthropic: 'fake' } });

  let last: DaemonProcess | null = null;
  const start = async (fault?: string): Promise<DaemonProcess> => {
    const kept = last === null ? {} : { memory: last.helper.memory, vault: last.helper.vault };
    const secrets = last === null ? { [KEY]: 'a-key-of-the-test' } : Object.fromEntries(last.helper.secrets);
    const env = fault === undefined ? {} : { XINU_FAULT: fault };
    last = await startDaemon(t, { data, port, env, helper: { fixtures: {}, secrets, ...kept } });
    await last.logged('module.ready');
    return last;
  };
  const end = async (d: DaemonProcess): Promise<void> => {
    await d.helper.call('daemon.shutdown', {});
    await d.ended;
  };

  const first = await start();
  const phone = new ScriptedClients(t, { port, clock: systemClock }).device('phone');
  const { qr } = await first.helper.call('daemon.pairing_begin', {});
  await phone.pair(qr);
  const { thread } = await phone.change('POST', '/threads', { bot: 'primary', space: 'personal' });
  const threadId = (thread as { id: string }).id;
  await end(first);
  between(data, (store) =>
    store.tx((tx) => {
      const own = { id: '', label: 'A key', slug: 'fake', wire: 'anthropic', model: 'main' } as const;
      const where = { baseUrl: server.baseUrl('anthropic'), keyName: KEY };
      putSignIn(tx, { ...own, ...where, role: 'primary', store: () => store, clock: systemClock });
      for (const key of ['day', 'month'])
        signed(tx, { kind: 'limit', key, value: { ceilingMicro: 100_000_000 }, at: systemClock.now() });
    }),
  );

  // The Mac knows who has signed them.
  first.helper.memory.trust(owner);
  const killed = await start(`${point}:1`);
  // A run that begins before the models are listed finds none to talk with, and then nothing is caught.
  await killed.logged('models.catalogue');
  // The daemon can end before its answer to the phone is read. Then the phone sends it once more.
  const isHeard = await phone.send(threadId, `i always say ${VALUE} when they call me back`).then(
    () => true,
    () => false,
  );
  let signal: unknown;
  void killed.ended.then((e) => (signal = e.signal));
  await until('it was killed', () => signal !== undefined);
  assert.equal(signal, 'SIGKILL', killed.lines().slice(-5).join('\n'));

  const again = await start();
  if (!isHeard) await phone.resend(phone.outbox()[0] ?? '');
  await until('the model has answered', () => script.seen.length >= (isDone ? 2 : 3));
  await phone.sync();
  await phone.connect();
  await until('its answer is stored', () => JSON.stringify(phone.applied()).includes('It is in the vault.'));
  if (!isDone) assert.match(JSON.stringify(script.seen[1]), /result unknown/);
  await end(again);

  const runs = rowsOf(data, 'SELECT state FROM runs');
  assert.deepEqual(
    runs.map((r) => r['state']),
    ['succeeded'],
    again.lines().slice(-5).join('\n'),
  );
  assert.equal(rowsOf(data, 'SELECT id FROM vault_items').length, 1);
  assert.equal(rowsOf(data, "SELECT id FROM tombstones WHERE kind = 'vault_value'").length, 1);
  const [message] = rowsOf(data, "SELECT blocks FROM messages WHERE role = 'owner'");
  assert.match(String(message?.['blocks']), /i always say \[vault: [^\]]+\] when they call me back/);
  const places = new Map<string, Buffer | string>([
    ...filesIn(data),
    ...withTables(data, ({ tables }) => tables),
    ['the log', [...killed.lines(), ...again.lines()].join('\n')],
  ]);
  assert.deepEqual(finds(VALUE, places), []);
}

describe('a catch that is killed', { concurrency: 2 }, () => {
  for (const [point, isDone] of [
    ['catch.before_commit', false],
    ['catch.after_commit', true],
  ] as const)
    void test(`catch.kill: at ${point} the value goes into the vault once, and nothing is left of it`, (t) =>
      killedAt(t, point, isDone));
});
