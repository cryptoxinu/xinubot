import { randomBytes } from 'node:crypto';
import { cpSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { TestContext } from 'node:test';
import { setTimeout } from 'node:timers/promises';
import type { BackupStatus, Json, JsonObject, RestoreAnswer, RestoreView } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { type KeyBundle, deriveBundle } from '../../src/backup/recovery-key.ts';
import { RestoreFiles } from '../../src/restore/journal.ts';
import type { Tool } from '../../src/tools/types.ts';
import { flip, openSet } from './backup-lab.ts';
import { startDaemon } from './daemon-process.ts';
import { Gone } from './fake-helper.ts';
import { hostedBy } from './hosted.ts';
import { until } from './model-lab.ts';
import type { NewMac } from './new-mac.ts';
import type { ScriptedDevice } from './scripted-client.ts';
import type { Turn } from './scripted-provider/script.ts';
import { tempRoot, typed } from './temp-store.ts';
import { type FakeTool, factsOf, fakeTool, words } from './tool-start.ts';
import { type WholeDaemon, wholeDaemon } from './whole-daemon.ts';

export const says = (text: string): Turn => ({ events: [{ text }, { stop: 'end' }] });
const posts = (text: string): Turn => ({
  events: [{ tool_call: { name: 'post', args: { op: 'send', text } } }, { stop: 'tool_calls' }],
});
/** A tool whose every use asks the owner. `ends`: how long the sending takes. */
export const postTool = (ends: Promise<void> = Promise.resolve()): FakeTool =>
  fakeTool(
    'post',
    { send: { effect: 'external_effect', does: () => ends.then(() => words('sent')) } },
    { facts: () => Promise.resolve(factsOf({ target: { to: 'the board' }, payload: Buffer.from('noon') })) },
  );

/** Until no backup runs, one question at a time, so that the waiting does not slow down what it waits for. */
export async function rested(d: WholeDaemon): Promise<BackupStatus> {
  const limit = performance.now() + 120_000;
  for (;;) {
    const last = (await d.phone.call('GET', '/backup')) as unknown as BackupStatus;
    if (last.state !== 'running') return last;
    if (performance.now() > limit) throw new Error(`the backup does not rest: ${JSON.stringify(last)}`);
    await setTimeout(20);
  }
}

export interface UsedDaemon {
  d: WholeDaemon;
  key: KeyBundle;
  disk: string;
  /** Made while one action waited for the owner. */
  set: string;
  thread: string;
  post: FakeTool;
  /** A second phone, which is in the set and was revoked after it. */
  stolen: ScriptedDevice;
}

/** A daemon that has talked, read a picture, sent one thing and asked for another, with a set of all that. It is stopped. */
export async function usedDaemon(
  t: TestContext,
  /** Before the set is made, and after it while the daemon still runs. */
  o: {
    before?: (d: WholeDaemon, stolen: ScriptedDevice) => void | Promise<void>;
    /** Once the set is there, before the second phone is revoked. */
    made?: (d: WholeDaemon, disk: string, key: KeyBundle) => Promise<void>;
    after?: (d: WholeDaemon) => Promise<void>;
    /** What the model does beyond that, for what is asked in `before`. */
    turns?: Turn[];
    forms?: true;
    /** A phone line that is not real, and the web that its calls are proved on. */
    calls?: Pick<NonNullable<Parameters<typeof wholeDaemon>[2]>, 'phone' | 'web'>;
  } = {},
): Promise<UsedDaemon> {
  const disk = join(dirname(tempRoot(t)), 'disk');
  mkdirSync(disk);
  const key = await deriveBundle(randomBytes(32));
  const post = postTool();
  const turns = [says('It is noted.'), posts('one'), says('It is sent.'), posts('two'), ...(o.turns ?? [])];
  const d = await wholeDaemon(t, turns, {
    ...{ tools: [post], backup: { root: disk, key: JSON.stringify(key) }, appVersion: '1.2.0' },
    ...(o.forms === undefined ? {} : { forms: o.forms }),
    ...o.calls,
  });
  const thread = await d.thread();
  const text = 'a list that the owner has sent\n';
  await d.phone.raw('POST', '/blobs', new Uint8Array(Buffer.from(text)), {
    headers: { 'content-type': 'text/plain' },
  });
  const blob = sha256Hex(Buffer.from(text));
  const file = { type: 'attachment', blob, name: 'list.txt', mediaType: 'text/plain', size: text.length };
  // A line that is known by its words, and one that is too short for that.
  const blocks = [
    ...typed('remember the word marzipan for the next letter\nmarzipan and nuts please'),
    { ...file, inputKind: 'attached' },
  ] as unknown as Json;
  const { runId } = await d.phone.change('POST', `/threads/${thread}/messages`, { blocks });
  await d.settled(runId as string);
  await d.ask(thread, 'Tell them.');
  await d.settled(await d.approve(), 'needs_owner');
  const stolen = await d.clients.device('phone').pair(d.host.port('pairing').begin().qr);
  await d.ask(thread, 'And once more.');
  await o.before?.(d, stolen);
  await d.mac.call('daemon.backup_configure', { label: 'Disk', fingerprint: key.fingerprint });
  const [set = ''] = (await rested(d)).sets.map((s) => s.name);
  await d.host.port('backupService').idle();
  await o.made?.(d, disk, key);
  await d.phone.change('POST', `/devices/${stolen.id}/revoke`);
  await o.after?.(d);
  await d.host.port('backupService').idle();
  await d.stop();
  return { d, key, disk, set, thread, post, stolen };
}

/** The owner has a relay of their own, and chose that nothing else carries. */
export async function onlyOurRelay(d: WholeDaemon): Promise<void> {
  const authority = d.phone.own({
    kind: 'link_relay',
    url: 'https://relay.example/',
  }) as unknown as JsonObject;
  const { rev } = await d.phone.change('PUT', '/link/relay', { authority });
  d.host.port('linkSwitch').seen({ free: 'https://free.example/', freeOn: true, ownOn: true });
  await d.phone.change('PUT', '/link/choice', { choice: 'own', rev: rev as number });
}

/** Damages every file of the set at the destination, and says by which names a restore would lack them. */
export async function spoilFiles(t: TestContext, { disk, key, set }: UsedDaemon): Promise<string[]> {
  const { manifest } = await openSet(t, disk, key, set);
  for (const { stored } of manifest.blobs) flip(join(disk, 'blobs', `${stored}.age`), -5);
  return manifest.blobs.map((b) => b.plain);
}

export interface Tried {
  signal: NodeJS.Signals | null;
  lines: string[];
  /** The answer to `daemon.restore_status`, once the restore had ended. */
  status: { state: string; journal: null; report: Record<string, unknown> } | null;
}
/** The daemon of a new Mac in this process, with everything real but the outside world. */
export const onNewMac = (
  t: TestContext,
  mac: NewMac,
  turns: Parameters<typeof wholeDaemon>[1],
  tools: Tool[] = [],
  calls: Pick<NonNullable<Parameters<typeof wholeDaemon>[2]>, 'phone' | 'web'> = {},
): Promise<WholeDaemon> =>
  wholeDaemon(t, turns, {
    ...{ tools, backup: { root: mac.backup.root, key: mac.secrets['backup.key'] ?? '' } },
    again: { root: mac.root, secrets: mac.secrets },
    ...calls,
  });

/** The owner's phone again, with the key that it had. It hands in what it knows and takes a snapshot. */
export async function pairAgain(
  d: WholeDaemon,
  was: ScriptedDevice,
  entries: JsonObject[] = [],
): Promise<ScriptedDevice> {
  const phone = d.clients.device('phone');
  phone.sign = was.sign;
  await phone.pair(d.host.port('pairing').begin().qr, { rePair: { deviceId: was.id, epoch: was.epoch } });
  await phone.call('POST', '/sync/ledger', { entries });
  // What it brought is done first.
  await until('the ledger', () => !d.host.port('ledgerPort').pending(phone.id));
  await phone.snapshot();
  return phone;
}
/** What the page `put-back` shows, read by the owner on this device. */
export async function readRestore(phone: ScriptedDevice): Promise<RestoreView> {
  const { restore } = (await phone.call('GET', '/restore')) as unknown as RestoreAnswer;
  if (restore === undefined) throw new Error('nothing was restored here');
  if (!restore.seen) await phone.change('POST', '/restore/seen', { restore: restore.id });
  return restore;
}
export const resumeUnread = (phone: ScriptedDevice): Promise<JsonObject> =>
  phone.change('POST', '/resume', { authority: phone.own({ kind: 'resume' }) as unknown as JsonObject });
/** "Go on" on that page. */
export async function resume(phone: ScriptedDevice): Promise<JsonObject> {
  await readRestore(phone);
  return resumeUnread(phone);
}

/** One start on a hosted computer takes some seconds. A hang is then said with its last lines, and not as a test that ran too long. */
const START_MS = 90_000;

/** Starts the real program in the folder of a new Mac: until it is killed, or the restore has ended or been refused. */
export async function tryRestore(
  t: TestContext,
  mac: NewMac,
  env: NodeJS.ProcessEnv = {},
  main?: string,
): Promise<Tried> {
  const run = await startDaemon(t, {
    ...(main === undefined ? {} : { main }),
    ...{ data: mac.root, helper: { fixtures: {}, secrets: mac.secrets, backup: mac.backup } },
    env,
  });
  if (mac.hosted !== undefined) run.helper.hosted = hostedBy(mac.hosted);
  let over = false;
  void run.ended.then(() => (over = true));
  let status: Tried['status'] = null;
  const end = performance.now() + START_MS;
  while (!over) {
    if (performance.now() > end) {
      run.child.kill('SIGKILL');
      throw new Error(`a start did not end its restore: ${run.lines().slice(-6).join('\n')}`);
    }
    if (!run.lines().some((l) => l.includes('"step":"work"'))) {
      await setTimeout(20);
      continue;
    }
    const now = await Promise.race([
      run.helper.call('daemon.restore_status', {}).catch((e: unknown) => {
        if (e instanceof Gone) return null;
        throw e;
      }),
      run.ended.then(() => null),
    ]);
    const said = now as { journal: unknown } | null;
    if (said !== null && said.journal === null) {
      status = said as unknown as Tried['status'];
      run.child.kill('SIGTERM');
      break;
    }
    await setTimeout(20);
  }
  const { signal } = await run.ended;
  return { signal, lines: run.lines(), status };
}

/** The same new Mac and its disk once more, as they were before the first start. */
export function copyOf(mac: NewMac, disk: string, to: string): { mac: NewMac; disk: string } {
  const [root, itsDisk] = [join(to, 'new'), join(to, 'disk')];
  rmSync(to, { recursive: true, force: true });
  cpSync(mac.root, root, { recursive: true });
  cpSync(disk, itsDisk, { recursive: true });
  return {
    mac: { ...mac, root, files: new RestoreFiles(root), backup: { root: itsDisk, data: root } },
    disk: itsDisk,
  };
}
