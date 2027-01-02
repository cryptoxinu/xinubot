import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { TestContext } from 'node:test';
import { ownerRoot } from '../../../daemon/test/support/folders.ts';
import type { JsonObject } from '../../../proto/gen/ts/index.ts';
import { says } from './story.ts';
import { type World, newWorld } from './world.ts';

/** How often it is asked whether an import has ended. */
const LOOK_MS = 200;

/** A folder of the owner with so many files, each made when it is written. */
export function folderOf(
  t: TestContext,
  count: number,
  file: (n: number) => { path: string; text: string },
): string {
  const root = ownerRoot(t);
  for (let n = 0; n < count; n++) {
    const { path, text } = file(n);
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

/** A daemon with a phone, whose model says hello and is asked nothing else. */
export const importWorld = (t: TestContext): Promise<World> =>
  newWorld(t, { mac: false, start: { importer: true }, turns: [says('Good morning.')] });

/** So many bytes the daemon has written until now, wherever they went. Only Linux counts them. */
export function writtenBy(w: World): number | null {
  if (process.platform !== 'linux') return null;
  const io = readFileSync(`/proc/${String(w.daemon.child.pid)}/io`, 'utf8');
  return Number(/^wchar: (\d+)$/m.exec(io)?.[1]);
}

export async function begins(w: World, path: string, body: JsonObject): Promise<string> {
  return (await w.phone.change('POST', path, body))['importId'] as string;
}

/**
 * Waits for the end of an import, and asks something in a chat while it is under way. Gives its report and how long it
 * took, both in milliseconds.
 */
export async function endsBesideAChat(
  w: World,
  id: string,
  o: { mostMs: number; chat: boolean },
): Promise<{ report: JsonObject; tookMs: number; answerMs: number }> {
  const began = performance.now();
  const state = async (): Promise<JsonObject> => await w.phone.call('GET', `/imports/${id}`);
  let answerMs = 0;
  if (o.chat) {
    await w.runIs(await w.ask('Good morning?'), 'succeeded');
    answerMs = performance.now() - began;
    assert.equal((await state())['state'], 'reading', 'the import was over before the chat had its answer');
  }
  for (;;) {
    const now = await state();
    const tookMs = performance.now() - began;
    if (now['state'] !== 'reading') {
      assert.equal(now['state'], 'ready', JSON.stringify(now['report']).slice(0, 2_000));
      return { report: now['report'] as JsonObject, tookMs, answerMs };
    }
    assert.ok(tookMs < o.mostMs, `the import still runs after ${Math.round(tookMs / 1000)} s`);
    await new Promise((resolve) => setTimeout(resolve, LOOK_MS));
  }
}
