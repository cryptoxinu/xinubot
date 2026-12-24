import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { type TestContext, describe, test } from 'node:test';
import type { MessageBlock, VaultEnvelope, VaultWrap } from '@xinu/proto';
import { systemClock } from '../../src/clock.ts';
import { type DaemonProcess, startDaemon } from '../support/daemon-process.ts';
import type { FakeVault } from '../support/fake-vault.ts';
import { freePort } from '../support/program.ts';
import { ScriptedClients, type ScriptedDevice } from '../support/scripted-client.ts';
import { tempRoot } from '../support/temp-store.ts';

const VALUE = 'Trout77!x';
const TEXT = `my netflix login is sam@example.com / ${VALUE} ok?`;

interface Lived {
  phone: ScriptedDevice;
  threadId: string;
  data: string;
  /** Starts the daemon once more with the same Xinu Host, killed at this point. */
  start(fault?: string): Promise<DaemonProcess>;
  vault: () => FakeVault;
}

/** A started daemon of its own process, as Xinu Host starts it, with a paired phone and a thread. */
async function live(t: TestContext): Promise<Lived> {
  const data = tempRoot(t);
  const port = await freePort();
  let last: DaemonProcess | null = null;
  const start: Lived['start'] = async (fault) => {
    const secrets = last === null ? {} : Object.fromEntries(last.helper.secrets);
    const vault = last === null ? {} : { vault: last.helper.vault };
    const d = await startDaemon(t, {
      ...{ data, port, env: fault === undefined ? {} : { XINU_FAULT: fault } },
      helper: { fixtures: {}, secrets, ...vault },
    });
    last = d;
    await d.logged('module.ready');
    return d;
  };
  const d = await start();
  const phone = new ScriptedClients(t, { port, clock: systemClock }).device('phone');
  const { qr } = await d.helper.call('daemon.pairing_begin', {});
  await phone.pair(qr);
  const { thread } = await phone.change('POST', '/threads', { bot: 'primary', space: 'personal' });
  await d.helper.call('daemon.shutdown', {});
  await d.ended;
  return {
    ...{ phone, data, start, threadId: (thread as { id: string }).id },
    vault: () => last?.helper.vault as FakeVault,
  };
}

const onDisk = (root: string): string =>
  readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((f) => f.isFile())
    .map((f) => readFileSync(join(f.parentPath, f.name), 'latin1'))
    .join('\n');

/** What the database holds of the message, once nobody has it open. */
function rows(data: string, sql: string): Record<string, unknown>[] {
  const db = new DatabaseSync(join(data, 'xinu.db'));
  try {
    return db.prepare(sql).all();
  } finally {
    db.close();
  }
}

// Each has a daemon and a port of its own, so a few run side by side.
describe('the started daemon', { concurrency: 3 }, () => {
  for (const [point, isStored] of [
    ['intake.before_seal:1', false],
    ['intake.after_seal:1', false],
    ['before_accept_commit:1', false],
    ['vault.items_written:1', false],
    ['after_accept_commit:1', true],
  ] as const) {
    void test(`intake.order: killed at ${point}, the message is there whole or not at all, and sent again it is there once`, async (t) => {
      const x = await live(t);
      const killed = await x.start(point);
      await assert.rejects(x.phone.send(x.threadId, TEXT));
      assert.equal((await killed.ended).signal, 'SIGKILL');
      // Before anybody repairs it: the log of the database that the killed process left is still there.
      assert.ok(!onDisk(x.data).includes(VALUE));
      assert.ok(!killed.lines().join('\n').includes(VALUE));

      const d = await x.start();
      await x.phone.resend(x.phone.outbox()[0] ?? '');
      await d.helper.call('daemon.shutdown', {});
      await d.ended;
      assert.ok(!onDisk(x.data).includes(VALUE));
      assert.ok(!d.lines().join('\n').includes(VALUE));

      const messages = rows(x.data, "SELECT blocks FROM messages WHERE role = 'owner'");
      assert.equal(messages.length, 1);
      const [block] = JSON.parse(String(messages[0]?.['blocks'])) as [
        Extract<MessageBlock, { type: 'text' }>,
      ];
      assert.equal(block.text, 'my netflix login is [vault: Netflix, sam@example.com] ok?');
      const items = rows(
        x.data,
        'SELECT i.id, v.envelope, v.host_wrap FROM vault_items i JOIN vault_versions v ON v.item_id = i.id',
      );
      assert.equal(items.length, 1, 'the second send makes no second item');
      assert.equal(block.ranges?.[0]?.item, items[0]?.['id']);
      const read = x
        .vault()
        .read(
          JSON.parse(String(items[0]?.['envelope'])) as VaultEnvelope,
          JSON.parse(String(items[0]?.['host_wrap'])) as VaultWrap,
        );
      assert.deepEqual(read, { password: VALUE, user: 'sam@example.com' });
      assert.equal(x.vault().seals, isStored ? 1 : point.startsWith('intake.before') ? 1 : 2);
    });
  }

  void test('the started daemon keeps a text that was put back out of the vault, also after its next start', async (t) => {
    const x = await live(t);
    const first = await x.start();
    const { messageId } = await x.phone.send(x.threadId, TEXT);
    await x.phone.sync();
    const saved = x.phone.applied().find((e) => e.type === 'vault.saved');
    const { chip } = saved?.payload as unknown as { chip: { item: string; title: string } };
    assert.equal(chip.title, 'Netflix');
    await x.phone.change('POST', `/vault/items/${chip.item}/put-back`, { messageId: messageId ?? null });
    await first.helper.call('daemon.shutdown', {});
    await first.ended;
    const second = await x.start();
    await x.phone.send(x.threadId, TEXT);
    await second.helper.call('daemon.shutdown', {});
    await second.ended;
    const texts = rows(x.data, "SELECT blocks FROM messages WHERE role = 'owner'").map(
      (m) => (JSON.parse(String(m['blocks'])) as { text: string }[])[0]?.text,
    );
    assert.deepEqual(texts, [TEXT, TEXT]);
  });
});
