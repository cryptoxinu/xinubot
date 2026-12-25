import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile, readdir } from 'node:fs/promises';
import { homedir, userInfo } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { failed } from '../failure.ts';

/** The usual place of the fixed command of Xinu Host (L08). */
const USUAL_STOP = '/Applications/Xinu Host.app/Contents/MacOS/xinu-stop';
const HOST = '/Xinu Host.app/Contents/MacOS/Xinu Host';
const DATA = join(homedir(), 'Library', 'Application Support', 'XinuBot');

export interface RunningProgram {
  pid: number;
  account: number;
  /** Unix seconds. */
  startedAt: number;
  path: string;
}

/** Every process of this Mac, as `ps` tells it. */
export async function runningPrograms(): Promise<RunningProgram[]> {
  const { stdout } = await promisify(execFile)('/bin/ps', ['-axww', '-o', 'pid=,uid=,lstart=,comm='], {
    env: { TZ: 'UTC', LC_ALL: 'en_US.UTF-8' },
    maxBuffer: 16 * 1024 * 1024,
  });
  return stdout.split('\n').flatMap((line) => {
    const [, pid, account, began = '', path = ''] =
      /^\s*(\d+)\s+(\d+)\s+(\w{3}\s+\w{3}\s+\d+\s+[\d:]{8}\s+\d{4})\s+(.*\S)\s*$/.exec(line) ?? [];
    if (path === '') return [];
    const startedAt = Date.parse(`${began} UTC`) / 1000;
    return [{ pid: Number(pid), account: Number(account), startedAt, path }];
  });
}

/** What Xinu Host wrote down of itself at its start, for a Stop that asks nobody. */
async function recordedHosts(data: string): Promise<{ pid: number; startedAt: number }[]> {
  const folder = join(data, 'run', 'processes');
  const names = await readdir(folder).catch(() => []);
  const read = names
    .filter((name) => name.endsWith('.json'))
    .map(async (name) => {
      try {
        const { role, pid, startedAt } = JSON.parse(await readFile(join(folder, name), 'utf8')) as Record<
          string,
          unknown
        >;
        return role === 'host' && typeof pid === 'number' && typeof startedAt === 'number'
          ? [{ pid, startedAt }]
          : [];
      } catch {
        return []; // `xinu-stop` reads them again, and says so when it cannot
      }
    });
  return (await Promise.all(read)).flat();
}

/**
 * Where the Stop lies of the Xinu Host that runs in this account, wherever it was started from. A copy in another place
 * counts only when it is the very process that wrote itself down as ours; its name alone says nothing.
 */
export async function findStop(
  o: { data?: string; usual?: string; programs?: () => Promise<RunningProgram[]> } = {},
): Promise<string> {
  // Without the list, the command in the usual place still does its work.
  const programs = await (o.programs ?? runningPrograms)().catch(() => []);
  const account = userInfo().uid;
  const hosts = programs.filter((p) => p.account === account && p.path.endsWith(HOST));
  const recorded = await recordedHosts(o.data ?? DATA);
  const ours = hosts.find((h) => recorded.some((r) => r.pid === h.pid && r.startedAt === h.startedAt));
  // An app can have been moved or replaced since it was started.
  const beside = ours === undefined ? null : join(dirname(ours.path), 'xinu-stop');
  if (beside !== null && existsSync(beside)) return beside;
  const usual = o.usual ?? USUAL_STOP;
  if (existsSync(usual)) return usual;
  const [other] = hosts;
  if (other === undefined) throw failed('Xinu Host is not installed on this Mac');
  const folder = dirname(dirname(dirname((ours ?? other).path)));
  if (ours !== undefined)
    throw failed(`the Xinu Host in ${folder} is without its Stop. Nothing was stopped. Use its own menu.`);
  throw failed(
    `a Xinu Host runs from ${folder}, and nothing shows that it is yours. Nothing was stopped. Use its own menu.`,
  );
}
