import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import type { JsonObject, TryStatus } from '@xinu/proto';
import { TryFolder, type TryNote } from '../../src/try/folder.ts';
import type { TryOut } from '../../src/try/out.ts';
import { until } from './model-lab.ts';
import { TRIES, inTry, refused, tryIsGone, tryOut, tryStatus } from './try-out.ts';
import { says } from './used-daemon.ts';
import { type WholeDaemon, wholeDaemon } from './whole-daemon.ts';

/** Said in the try-out alone. */
export const WORD = 'zanzibar-by-balloon';

/** Every file below the data folder that holds the word. */
export const holding = (root: string): string[] =>
  readdirSync(root, { recursive: true, encoding: 'utf8' }).filter((name) => {
    const s = statSync(join(root, name), { throwIfNoEntry: false });
    return s?.isFile() === true && readFileSync(join(root, name)).includes(WORD);
  });

/** One with something in it. */
export async function used(t: TestContext, o: Parameters<typeof wholeDaemon>[2] = {}): Promise<WholeDaemon> {
  const d = await wholeDaemon(t, () => says('Yes.'), { tries: TRIES, ...o });
  await tryOut(d);
  await markCopy(d);
  return d;
}
export async function markCopy(d: WholeDaemon): Promise<void> {
  const { thread } = (await d.phone.change('POST', inTry(d, '/threads'), {
    ...{ bot: 'primary', space: 'personal' },
  })) as { thread: { id: string } };
  await d.phone.change('POST', inTry(d, `/threads/${thread.id}/messages`), {
    blocks: [{ type: 'text', text: WORD, inputKind: 'typed' }],
  });
  assert.ok(holding(d.root).length > 0);
}
/** Nothing of it is there: no file, no row, no line of the log. */
export async function gone(d: WholeDaemon, phone = d.phone): Promise<void> {
  // Removal unlinks the folder and then creates it again. An empty directory alone is not the end.
  await tryIsGone(d, phone);
  assert.equal(new TryFolder(d.root).note(), null);
  assert.deepEqual(readdirSync(join(d.root, 'try')), []);
  assert.deepEqual(holding(d.root), []);
  assert.ok(!d.lines.join('').includes(WORD));
  await refused(phone.call('GET', inTry(d, '/snapshot')), 'not_found', 'no_try');
}
/** As a try-out leaves its folder when its daemon is killed. It returns whether nothing is left there. */
export function leavesTryOut(root: string): () => boolean {
  const copy = join(root, 'try', '0a1b2c3d');
  mkdirSync(join(copy, 'home'), { recursive: true });
  for (const name of ['xinu.db', 'home/one.md']) writeFileSync(join(copy, name), WORD);
  chmodSync(join(copy, 'home'), 0);
  return () => readdirSync(join(root, 'try')).length === 0;
}
/** The next start. Its parts begin one after another, and that of the try-out is the one that is waited for here. */
export async function again(
  t: TestContext,
  d: WholeDaemon,
  more: Parameters<typeof wholeDaemon>[2] = {},
): Promise<WholeDaemon> {
  const next = await wholeDaemon(t, () => says('Yes.'), {
    ...{ tries: TRIES, again: { root: d.root, secrets: Object.fromEntries(d.mac.secrets) }, ...more },
  });
  assert.equal(await next.host.need('try'), 'ready');
  return asPhone(next, d);
}
export const asPhone = (next: WholeDaemon, d: WholeDaemon): WholeDaemon => {
  const { id, sign, approve, epoch, daemonPub } = d.phone;
  Object.assign(next.phone, { id, sign, approve, epoch, daemonPub });
  return next;
};
export const noteOf = (d: WholeDaemon): TryNote =>
  new TryFolder(d.root).note() ?? assert.fail('there is no copy');
/** Once nothing is under way any more. */
export async function rests(d: WholeDaemon): Promise<TryStatus> {
  for (const end = performance.now() + 60_000; performance.now() < end;) {
    const now = await tryStatus(d.phone);
    if (now.state !== 'making' && now.state !== 'removing') return now;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return assert.fail('it does not come to rest');
}
export const deleted = (d: WholeDaemon, body: JsonObject = {}, by = d.phone): Promise<JsonObject> =>
  by.change('DELETE', '/try', body);
/** The host needed the memory. It is free again, but only the owner can start this copy again. */
export async function stoppedCopy(d: WholeDaemon, id: string): Promise<TryStatus> {
  const own = d.host.port('tryOut') as TryOut;
  own.short();
  await until('the copy has stopped', () => own.status().fault === 'no_memory');
  const stopped = await tryStatus(d.phone);
  assert.deepEqual([stopped.id, stopped.state, stopped.fault], [id, 'stopped', 'no_memory']);
  return stopped;
}
