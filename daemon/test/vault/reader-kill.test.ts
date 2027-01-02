import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { systemClock } from '../../src/clock.ts';
import { type DaemonProcess, startDaemon } from '../support/daemon-process.ts';
import { freePort } from '../support/program.ts';
import { ScriptedClients } from '../support/scripted-client.ts';
import { filesIn, finds, withTables } from '../support/spellings.ts';
import { tempRoot } from '../support/temp-store.ts';

const PLAYED = ['--import', join(import.meta.dirname, '..', 'support', 'reader-in-daemon.ts')];

test('reader.kill: the daemon is killed while the reader reads, and the next one reads what was held (LC-4)', async (t) => {
  const [data, port] = [tempRoot(t), await freePort()];
  let last: DaemonProcess | null = null;
  /** The keys of Xinu Host outlive the daemon. */
  const start = async (answer?: string): Promise<DaemonProcess> => {
    const kept =
      last === null ? {} : { vault: last.helper.vault, secrets: Object.fromEntries(last.helper.secrets) };
    const env = answer === undefined ? {} : { XINU_TEST_READER: answer };
    last = await startDaemon(t, { data, port, env, runtime: PLAYED, helper: { fixtures: {}, ...kept } });
    await last.logged('module.ready');
    return last;
  };
  const first = await start();
  const phone = new ScriptedClients(t, { port, clock: systemClock }).device('phone');
  await phone.pair((await first.helper.call('daemon.pairing_begin', {})).qr);
  const { thread } = await phone.change('POST', '/threads', { bot: 'primary', space: 'personal' });
  const threadId = (thread as { id: string }).id;
  // It is stored after two seconds, while the reader goes on.
  await phone.send(threadId, 'my hulu one is marigold and lunch was great');
  const said = async (): Promise<string> => {
    const { messages } = await phone.snapshot();
    const [b] = messages.find((m) => m.role === 'owner')?.blocks ?? [];
    return b?.type === 'text' ? b.text : '';
  };
  assert.equal(await said(), 'my hulu one is [vault: Held back] and lunch was great');
  first.child.kill('SIGKILL');
  assert.equal((await first.ended).signal, 'SIGKILL');

  const second = await start('marigold');
  // One question after the other, so that none is on its way when the daemon ends.
  const limit = performance.now() + 15_000;
  while ((await said()) !== 'my hulu one is [vault: Hulu] and lunch was great') {
    assert.ok(performance.now() < limit, 'it is put right');
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  await second.helper.call('daemon.shutdown', {});
  await second.ended;
  const places = new Map<string, Buffer | string>([
    ...filesIn(data),
    ...withTables(data, ({ tables }) => tables),
    ['the log', [...first.lines(), ...second.lines()].join('\n')],
  ]);
  assert.deepEqual(finds('marigold', places), []);
});
