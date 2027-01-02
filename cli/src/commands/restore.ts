import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { readSetName } from '@xinu/daemon/backup-set';
import type { HealthAnswer } from '@xinu/proto';
import type { Client } from '../client.ts';
import { failed } from '../failure.ts';
import { type Output, when } from '../io.ts';
import { backupNow, rested } from './backup.ts';

const SAID: Readonly<Record<string, string>> = {
  none: 'nothing is being restored',
  awaiting_owner: 'restored and paused. Read the report in the app, then resume there',
  failed: 'the restore has stopped. Xinu Host says why',
};

const TEST: Readonly<Record<string, string>> = {
  ok: 'the last one passed',
  never: 'none yet. Try xinu restore test',
  failed: 'the last one failed',
  drill_due: 'the last one passed. It is time to try the recovery key itself, in Xinu Host',
};

/** The weekly test, now: a restore on a copy, which touches nothing here. */
export async function restoreTest(client: Client, out: Output): Promise<void> {
  const before = (await backupNow(client)).lastTestAt ?? 0;
  await client.change('/backup/test', { mode: 'light' });
  out.say('The newest backup is being restored into a copy.');
  const { lastTestAt = 0 } = await rested(client);
  if (lastTestAt <= before) throw failed('the test of the backup failed');
  out.put({ tested: lastTestAt }, 'the newest backup can be restored');
}

export async function restoreStatus(client: Client, out: Output): Promise<void> {
  const health = await client.get<HealthAnswer>('/health');
  const stateOf = (name: string): string =>
    health.components.find((c) => c.component === name)?.state ?? 'none';
  const [restore, test] = [stateOf('restore'), stateOf('restore_test')];
  out.put(
    { restore, test },
    `restore: ${SAID[restore] ?? `at the step ${restore}`}\ntest: ${TEST[test] ?? test}`,
  );
  if (restore === 'failed' || test === 'failed') throw failed('not everything is good');
}

/** What lies in a folder of backups, without a daemon and without a key: names, never content. */
export function inspect(out: Output, folder: string): void {
  const format = join(folder, 'format.json');
  if (!existsSync(format)) throw failed('there are no backups of Xinu Bot in this folder');
  let mark: { v?: unknown; fingerprint?: unknown };
  try {
    mark = JSON.parse(readFileSync(format, 'utf8')) as typeof mark;
  } catch {
    throw failed('format.json cannot be read');
  }
  const { v, fingerprint } = mark;
  if (typeof v !== 'number' || typeof fingerprint !== 'string') throw failed('format.json is damaged');
  out.put({ format: v, fingerprint }, `format ${v}, sealed with the key ${fingerprint}`);
  const sets = join(folder, 'sets');
  const found = (existsSync(sets) ? readdirSync(sets) : [])
    .flatMap((name) => readSetName(name) ?? [])
    .sort((a, b) => a.epoch - b.epoch || a.headSeq - b.headSeq || a.at - b.at);
  for (const { name, at, epoch } of found) {
    const whole = existsSync(join(sets, name, 'manifest.age'));
    const kept = existsSync(join(sets, name, 'kept.age'));
    out.put(
      { set: name, at, epoch, whole, kept },
      [name, when(at), ...(whole ? [] : ['not finished']), ...(kept ? ['kept'] : [])].join('  '),
    );
  }
  if (found.length === 0) throw failed('there is no backup in it');
}
