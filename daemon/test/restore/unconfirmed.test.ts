import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { cpSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { deriveBundle } from '../../src/backup/recovery-key.ts';
import type { RestoreReport } from '../../src/restore/report.ts';
import { setsIn } from '../support/backup-lab.ts';
import { startDaemon } from '../support/daemon-process.ts';
import { until } from '../support/model-lab.ts';
import { newMac } from '../support/new-mac.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { tempRoot } from '../support/temp-store.ts';
import { type FakeTool, factsOf, fakeTool, words } from '../support/tool-start.ts';
import { onNewMac, rested, resume, says } from '../support/used-daemon.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';

const TEXT = 'Meet me at quokkatown';
const posts: Turn = {
  events: [{ tool_call: { name: 'post', args: { op: 'send', text: TEXT } } }, { stop: 'tool_calls' }],
};

/** Sends as a bot does it in another app, under the two digests of every send. `gone`: when it comes back from there. */
const sender = (gone: Promise<void> = Promise.resolve()): FakeTool =>
  fakeTool(
    'post',
    {
      send: {
        effect: 'external_effect',
        does: async () => {
          await gone;
          return words('It is sent.');
        },
      },
    },
    {
      facts: (_, args) => {
        const { text } = args as { text: string };
        const target = { app: 'com.example.chat', recipients: ['sam'], text };
        return Promise.resolve(factsOf({ risks: ['desktop_commit'], target, payload: Buffer.from(text) }));
      },
    },
  );

const stateOf = (d: WholeDaemon, id: string): unknown =>
  d.rows('SELECT state FROM actions WHERE id = ?', id)[0]?.['state'];
const holdsText = (root: string): string[] =>
  readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((f) => f.isFile() && readFileSync(join(f.parentPath, f.name), 'latin1').includes('quokkatown'))
    .map((f) => f.name);

test('restore.purge_unconfirmed: the text of a send that was on its way in the set goes, and what stops a second one stays', async (t) => {
  const disk = join(dirname(tempRoot(t)), 'disk');
  mkdirSync(disk);
  const key = await deriveBundle(randomBytes(32));
  let land = (): void => undefined;
  const d = await wholeDaemon(t, [posts, says('Done.')], {
    ...{
      tools: [sender(new Promise((done) => (land = done)))],
      backup: { root: disk, key: JSON.stringify(key) },
    },
  });
  const thread = await d.thread();
  await d.ask(thread, `Tell them: ${TEXT}`);
  const run = await d.approve();
  const [{ id: action = '' } = {}] = d.rows('SELECT id FROM actions') as { id?: string }[];
  await until('the send is on its way', () => stateOf(d, action) === 'dispatched');

  await d.mac.call('daemon.backup_configure', { label: 'Disk', fingerprint: key.fingerprint });
  await rested(d);
  await d.host.port('backupService').idle();
  const [set = ''] = setsIn(disk);
  land();
  await d.settled(run);
  assert.equal(stateOf(d, action), 'confirmed');

  const [message] = d.rows("SELECT id FROM messages WHERE role = 'owner'");
  const refs = [message?.['id'], action] as string[];
  const authority = d.phone.own({ kind: 'purge', refs }) as unknown as JsonObject;
  await d.phone.change('POST', '/memory/purge', { refs, authority });
  await until('the purge', () => d.rows("SELECT 1 FROM memory_audit WHERE op = 'purge_done'").length === 1);
  await d.host.port('backupService').idle();
  const older = join(dirname(disk), 'older');
  cpSync(disk, older, { recursive: true });
  await d.stop();
  assert.deepEqual(holdsText(d.root), [], 'also what the tool was asked, in the words of the bot');

  const mac = newMac(t, { disk: older, key, set });
  const more = { data: mac.root, helper: { fixtures: {}, secrets: mac.secrets, backup: mac.backup } };
  for (const point of ['purge_after_places', 'purge_after_rows', 'before_restore_replayed']) {
    const killed = await startDaemon(t, { ...more, env: { XINU_FAULT: `${point}:1` } });
    assert.equal((await killed.ended).signal, 'SIGKILL', `${point}: ${killed.lines().slice(-20).join('\n')}`);
  }

  const again = sender();
  const n = await onNewMac(t, mac, [posts], [again]);
  const { report } = (await n.mac.call('daemon.restore_status', {})) as unknown as { report: RestoreReport };
  assert.deepEqual(
    [report.unresolved, report.unconfirmed, stateOf(n, action)],
    [[action], [action], 'unconfirmed'],
  );
  assert.deepEqual(holdsText(mac.root), []);

  // The owner is back, signs in again, and asks for the same words in a new chat.
  n.phone.sign = d.phone.sign;
  await n.phone.pair(n.host.port('pairing').begin().qr, {
    rePair: { deviceId: d.phone.id, epoch: d.phone.epoch },
  });
  await n.phone.call('POST', '/sync/ledger', { entries: [] });
  await n.phone.snapshot();
  await resume(n.phone);
  n.signIn();
  await n.ask(await n.thread(), `Tell them: ${TEXT}`);
  const [waits] = n.rows("SELECT id, offer FROM actions WHERE state = 'proposed'");
  const offer = JSON.parse(String(waits?.['offer'])) as { earlier: string[]; asked: { rule: string } };
  assert.deepEqual([offer.asked.rule, offer.earlier, again.ran.length], ['dup.unresolved', [action], 0]);
});
