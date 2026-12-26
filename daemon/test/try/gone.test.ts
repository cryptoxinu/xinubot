import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { setTimeout } from 'node:timers/promises';
import type { JsonObject } from '@xinu/proto';
import { TRY_MS, TryFolder } from '../../src/try/folder.ts';
import type { TryOut } from '../../src/try/out.ts';
import { TRIES, refused, tryOut, tryStatus } from '../support/try-out.ts';
import { says } from '../support/used-daemon.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';

/** Said in the try-out alone. */
const WORD = 'zanzibar-by-balloon';
const HOUR = 60 * 60_000;

/** Every file below the data folder that holds the word. */
const holding = (root: string): string[] =>
  readdirSync(root, { recursive: true, encoding: 'utf8' }).filter((name) => {
    const s = statSync(join(root, name), { throwIfNoEntry: false });
    return s?.isFile() === true && readFileSync(join(root, name)).includes(WORD);
  });

/** One with something in it. */
async function used(t: TestContext, o: Parameters<typeof wholeDaemon>[2] = {}): Promise<WholeDaemon> {
  const d = await wholeDaemon(t, () => says('Yes.'), { tries: TRIES, ...o });
  await tryOut(d);
  const { thread } = (await d.phone.change('POST', '/try/on/threads', {
    ...{ bot: 'primary', space: 'personal' },
  })) as { thread: { id: string } };
  await d.phone.change('POST', `/try/on/threads/${thread.id}/messages`, {
    blocks: [{ type: 'text', text: WORD, inputKind: 'typed' }],
  });
  assert.ok(holding(d.root).length > 0);
  return d;
}
/** Nothing of it is there: no file, no row, no line of the log. */
async function gone(d: WholeDaemon, phone = d.phone): Promise<void> {
  const end = performance.now() + 20_000;
  while (new TryFolder(d.root).note() !== null || readdirSync(join(d.root, 'try')).length > 0) {
    if (performance.now() > end) assert.fail(`it is still there: ${d.lines.slice(-10).join('')}`);
    await setTimeout(20);
  }
  assert.deepEqual(holding(d.root), []);
  assert.ok(!d.lines.join('').includes(WORD));
  await refused(phone.call('GET', '/try/on/snapshot'), 'not_found', 'no_try');
}
/** The next start. Its parts begin one after another, and that of the try-out is the one that is waited for here. */
async function again(t: TestContext, d: WholeDaemon, appVersion: string): Promise<WholeDaemon> {
  const next = await wholeDaemon(t, () => says('Yes.'), {
    ...{ tries: TRIES, again: { root: d.root, secrets: Object.fromEntries(d.mac.secrets) }, appVersion },
  });
  assert.equal(await next.host.need('try'), 'ready');
  return next;
}
const asPhone = (next: WholeDaemon, d: WholeDaemon): WholeDaemon => {
  const { id, sign, approve, epoch, daemonPub } = d.phone;
  Object.assign(next.phone, { id, sign, approve, epoch, daemonPub });
  return next;
};

test('try.gone: "Delete" leaves nothing, and the next one is a new copy', async (t) => {
  const d = await used(t);
  assert.deepEqual(await d.phone.change('DELETE', '/try'), { deleted: true });
  await gone(d);
  assert.equal((await tryStatus(d.phone)).state, 'none');
  await tryOut(d);
  assert.deepEqual(holding(d.root), []);
});

test('try.gone: "Delete" while it is being made, and a new one at once', async (t) => {
  const d = await wholeDaemon(t, () => says('Yes.'), { tries: TRIES });
  await d.phone.change('POST', '/try', { model: false });
  await d.phone.change('DELETE', '/try');
  await gone(d);
  const { at } = await tryOut(d, true);
  assert.ok(at !== undefined);
});

test('try.gone: after 7 days it goes by itself', async (t) => {
  const d = await used(t);
  await d.waited(TRY_MS - HOUR);
  assert.notEqual(new TryFolder(d.root).note(), null);
  await d.waited(HOUR);
  await gone(d);
});

test('try.gone: with an update, and with a restore', async (t) => {
  const d = await used(t);
  await d.stop();
  const next = asPhone(await again(t, d, '9.9.9'), d);
  await gone(next);
  await tryOut(next);
  await next.stop();
  // After a restore the data is of another epoch, also when the build is the same.
  const folder = new TryFolder(d.root);
  const note = folder.note();
  assert.ok(note !== null);
  folder.write({ ...note, epoch: note.epoch - 1 });
  await gone(asPhone(await again(t, d, '9.9.9'), d));
});

test('try.gone: a purge does not end before it is gone', async (t) => {
  const d = await used(t);
  const { id } = (await d.phone.change('POST', '/memory/facts', {
    ...{ space: 'personal', bot: 'primary', text: 'The umbrella is behind the door.', to: 'all' },
  })) as { id: string };
  const authority = d.phone.own({ kind: 'purge', refs: [id] }) as unknown as JsonObject;
  await d.phone.change('POST', '/memory/purge', { refs: [id], authority });
  await d.host.port('purger').idle();
  assert.deepEqual(d.rows('SELECT 1 FROM facts'), []);
  assert.deepEqual(readdirSync(join(d.root, 'try')), []);
  await gone(d);
});

test('try.gone: when the disk is short, and the owner sees why', async (t) => {
  let free = 200 * 1024 ** 3;
  const d = await used(t, { tries: { ...TRIES, free: () => Promise.resolve(free) } });
  const own = d.host.port('tryOut') as TryOut;
  await own.tidy();
  assert.equal((await tryStatus(d.phone)).state, 'on');
  free = 1024 ** 3;
  await own.tidy();
  await gone(d);
  assert.equal((await tryStatus(d.phone)).fault, 'no_room');
  await refused(d.phone.change('POST', '/try', { model: false }), 'conflict', 'no_room');
});

test('try.gone: one that falls says so, and starts again with what was in it', async (t) => {
  const d = await used(t);
  // Its folder stands in its arguments, and in those of no other program.
  execFileSync('pkill', ['-KILL', '-f', `data .*${join(d.root, 'try', 'data')}`]);
  for (const end = performance.now() + 10_000; (await tryStatus(d.phone)).state !== 'stopped';)
    if (performance.now() > end) assert.fail('nobody has seen it fall');
  assert.equal((await tryStatus(d.phone)).fault, 'fell');
  await tryOut(d);
  assert.ok(holding(d.root).length > 0);
});
