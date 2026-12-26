import { setTimeout as wait } from 'node:timers/promises';
import type { BackupStatus } from '@xinu/proto';
import type { Client } from '../client.ts';
import { failed } from '../failure.ts';
import { type Output, when } from '../io.ts';

const LOOK_MS = 500;
/** What a state means to somebody who reads it here for the first time. */
const SAID: Readonly<Record<string, string>> = {
  ok: 'the last backup is good',
  running: 'a backup or a test is running',
  not_configured: 'no place is chosen yet. Choose one in Xinu Host',
  late: 'the last good backup is too old',
  destination_missing: 'the disk for the backups is not there',
  destination_full: 'the disk for the backups is full',
  failed: 'the last backup failed. It is tried again each hour',
  prune_pending: 'old backups wait until a new one is good',
  superseded: 'another Mac has taken over from these backups',
  second_copy:
    'a second copy of this Mac makes backups in the same place. Choose the place again on the right one',
  damaged: 'the backup works, but something in it or on this Mac is damaged',
};

export const backupNow = (client: Client): Promise<BackupStatus> => client.get<BackupStatus>('/backup');

/** Until nothing runs any more. Seen twice: what is noted after the work is there then too. */
export async function rested(client: Client): Promise<BackupStatus> {
  for (let quiet = 0; ; await wait(LOOK_MS)) {
    const now = await backupNow(client);
    quiet = now.state === 'running' ? 0 : quiet + 1;
    if (quiet === 2) return now;
  }
}

export async function backupStatus(client: Client, out: Output): Promise<void> {
  const b = await backupNow(client);
  out.put(
    { backup: b },
    [
      `backup: ${b.state}${SAID[b.state] === undefined ? '' : `, ${SAID[b.state]}`}`,
      `ledger: ${b.ledger}`,
      ...(b.lastGoodAt === undefined ? [] : [`last good one: ${when(b.lastGoodAt)}`]),
      ...(b.lastTestAt === undefined ? [] : [`last test: ${when(b.lastTestAt)}`]),
      ...(b.lastDrillAt === undefined ? [] : [`last drill: ${when(b.lastDrillAt)}`]),
      ...(b.drillDueAt === undefined ? [] : [`next drill: ${when(b.drillDueAt)}`]),
      ...(b.filesLost === undefined ? [] : [`damaged files that no backup has: ${b.filesLost}`]),
      ...(b.filesToPutBack === undefined
        ? []
        : [`damaged files that could not be put back yet: ${b.filesToPutBack}`]),
      ...b.sets.map((s) =>
        [
          ...[s.name, when(s.at), ...(s.kept ? ['kept'] : []), ...(s.stale ? ['older than a purge'] : [])],
          ...(s.damaged === undefined ? [] : [`damaged: ${s.damaged} files`]),
        ].join('  '),
      ),
    ].join('\n'),
  );
  if (!['ok', 'running'].includes(b.state)) throw failed(`the backup is not good: ${b.state}`);
}

/** Starts one and waits for its end, since only then it is known whether it is good. */
export async function backupRun(client: Client, out: Output, op?: string): Promise<void> {
  const before = (await backupNow(client)).lastGoodAt ?? 0;
  await client.change('/backup/run', {}, op);
  out.say('The backup has begun.');
  const now = await rested(client);
  // One that names what is damaged on this Mac is a good backup of everything else.
  if (!['ok', 'damaged'].includes(now.state) || (now.lastGoodAt ?? 0) <= before)
    throw failed(`the backup did not work: ${now.state}`);
  const newest = now.sets.toSorted((a, b) => b.at - a.at)[0];
  const but = now.state === 'damaged' ? ', but something in it or on this Mac is damaged' : '';
  out.put({ backup: now }, `done: ${newest?.name ?? ''}${but}`);
}

export async function backupVerify(client: Client, out: Output, set?: string): Promise<void> {
  const { checks } = (await client.change('/backup/test', {
    mode: 'verify',
    ...(set === undefined ? {} : { set }),
  })) as unknown as { checks: { name: string; ok: boolean; detail?: string }[] };
  for (const c of checks)
    out.put(
      { check: c },
      `${c.ok ? 'ok    ' : 'FAILED'}  ${c.name}${c.detail === undefined ? '' : `, ${c.detail}`}`,
    );
  if (checks.length === 0 || checks.some((c) => !c.ok)) throw failed('the backup is not whole');
}
