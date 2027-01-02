import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import type { TryStatus } from '@xinu/proto';
import type { TryProgram } from '../../src/try/child.ts';
import { TryFolder } from '../../src/try/folder.ts';
import { until } from './model-lab.ts';
import { Refused, type ScriptedDevice } from './scripted-client.ts';
import type { WholeDaemon } from './whole-daemon.ts';

const REPO = join(import.meta.dirname, '..', '..', '..');
const GB = 1024 ** 3;

/** The daemon of this checkout as the program of a try-out. Only macOS has the sandbox, so elsewhere it runs without. */
const PROGRAM: TryProgram = {
  main: join(REPO, 'daemon', 'src', 'main.ts'),
  folder: REPO,
  runtime: ['./vendor-here.ts', './no-lock.ts'].flatMap((x) => [
    '--import',
    new URL(x, import.meta.url).href,
  ]),
  ...(process.platform === 'darwin' ? {} : { bare: true }),
};
/** `laid`: a build that Xinu Host has laid is this checkout too. `reserve`: no test writes a gigabyte. */
export const TRIES = {
  open: true as const,
  program: PROGRAM,
  laid: (): TryProgram => PROGRAM,
  free: (): Promise<number> => Promise.resolve(200 * GB),
  reserve: 64 * 1024,
};

export const tryStatus = async (phone: ScriptedDevice): Promise<TryStatus> =>
  (await phone.call('GET', '/try')) as unknown as TryStatus;

/** The folder of the copy that is there. */
export function copyOf(root: string): string {
  const folder = new TryFolder(root);
  const note = folder.note();
  assert.ok(note !== null, 'there is no copy');
  return folder.data(note.id);
}
/** The way of an app to a route of the copy that is there, or of this one. */
export const inTry = (d: Pick<WholeDaemon, 'root'>, path: string, id?: string): string =>
  `/try/on/${id ?? new TryFolder(d.root).note()?.id ?? NONE}${path}`;
/** A copy that there never was. */
const NONE = '00000000';
export const logOf = (d: WholeDaemon): string => {
  try {
    return readFileSync(join(copyOf(d.root), 'logs', 'try.log'), 'utf8').slice(-4000);
  } catch {
    return 'it wrote no log';
  }
};
/** Until it is up. What it has said of itself is in the error when it does not come. */
export async function tryIsOn(d: WholeDaemon, phone = d.phone): Promise<TryStatus> {
  const end = performance.now() + 90_000;
  for (;;) {
    const now = await tryStatus(phone);
    if (now.state === 'on') return now;
    if (now.state !== 'making' || performance.now() > end)
      throw new Error(`${JSON.stringify(now)}\n${logOf(d)}\n${d.lines.slice(-10).join('')}`);
    await setTimeout(50);
  }
}
/** The owner makes a try-out in an app. The bots of a new installation come a moment after the way in, and are in the copy. */
export async function tryOut(d: WholeDaemon, model = false, version?: string): Promise<TryStatus> {
  await until('the bots', () => d.rows("SELECT 1 FROM meta WHERE key = 'home_commit'").length > 0);
  const more = version === undefined ? {} : { version };
  const said = (await d.phone.change('POST', '/try', { model, ...more })) as unknown as TryStatus;
  assert.equal(said.state, 'making');
  return tryIsOn(d);
}

/** Until nobody is told of one any more, also not that it is being removed. */
export async function tryIsGone(d: WholeDaemon, phone = d.phone): Promise<TryStatus> {
  const end = performance.now() + 30_000;
  for (;;) {
    const now = await tryStatus(phone);
    if (now.state === 'none') return now;
    if (performance.now() > end) throw new Error(`${JSON.stringify(now)}\n${d.lines.slice(-10).join('')}`);
    await setTimeout(20);
  }
}

/** That this is refused with this code, and for this reason. */
export async function refused(asked: Promise<unknown>, code: string, reason?: string): Promise<void> {
  await assert.rejects(asked, (e) => {
    assert.ok(e instanceof Refused, String(e));
    assert.equal(e.code, code, e.message);
    if (reason !== undefined) assert.match(e.message, new RegExp(`"${reason}"`));
    return true;
  });
}
