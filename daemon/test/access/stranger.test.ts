import assert from 'node:assert/strict';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Json, JsonObject } from '@xinu/proto';
import { ownerRoot } from '../support/folders.ts';
import { onOneDisk, openFolder } from '../support/open-folder.ts';
import type { ScriptedDevice } from '../support/scripted-client.ts';
import type { Seen, Turn } from '../support/scripted-provider/script.ts';
import {
  SAY_FIRST,
  askFor,
  itIsMine,
  notMe,
  says,
  setting,
  signs,
  withPaired,
  withStranger,
} from '../support/strangers.ts';
import type { WholeDaemon } from '../support/whole-daemon.ts';

interface FullAccess {
  manifest: string;
  every: { holds: string };
}
const fullAccess = async (d: WholeDaemon): Promise<FullAccess> =>
  ((await d.phone.call('GET', '/policy')) as unknown as { fullAccess: FullAccess }).fullAccess;
const holds = async (d: WholeDaemon): Promise<string> => (await fullAccess(d)).every.holds;
const choice = async (d: WholeDaemon, key = 'full_access'): Promise<JsonObject> =>
  setting(key, { choice: 'on', manifest: (await fullAccess(d)).manifest });
const rowsOf = (d: WholeDaemon): Json =>
  d.rows(
    "SELECT key, value, confirmed_by FROM policy_items WHERE key LIKE '%full_access' ORDER BY key",
  ) as Json;

test('access.asked_about: a device that the owner is still asked about turns no full access on, and may take it back', async (t) => {
  const { d, mac } = await withStranger(t, []);
  await assert.rejects(signs(d, mac, await choice(d)), SAY_FIRST);
  assert.deepEqual([await holds(d), rowsOf(d)], ['none', []]);
  // Xinu Host looks for itself, also when this process would pass such a signature on.
  assert.equal(JSON.stringify(d.mac.memory.known().rules).includes('full_access'), false);

  await signs(d, d.phone, await choice(d));
  assert.equal(await holds(d), 'full');
  // One tap that only makes things safer counts from any device.
  assert.equal((await askFor(mac, setting('full_access', 'ask_first')))['inForce'], true);
  assert.equal(await holds(d), 'ask_first');

  await itIsMine(d, mac);
  await signs(d, mac, await choice(d));
  assert.equal(await holds(d), 'full');
});

test('access.disowned: full access that a stranger signed ends with "This was not me", and what the owner said is there again', async (t) => {
  for (const before of ['nothing', 'ask_first', 'full'] as const)
    await t.test(`the owner had said: ${before}`, async (t) => {
      // A phone that was paired at Xinu Host is held up by nothing until the owner has answered.
      const { d, other } = await withPaired(t, []);
      if (before === 'ask_first') await askFor(d.phone, setting('full_access', 'ask_first'));
      if (before === 'full') await signs(d, d.phone, await choice(d));
      const was = rowsOf(d);
      await signs(d, other, await choice(d));
      assert.equal(await holds(d), 'full');

      await notMe(d, other);
      assert.deepEqual(rowsOf(d), was);
      assert.notEqual(await holds(d), 'full', 'Xinu Host knows a newer signature, so the owner signs again');
      await signs(d, d.phone, await choice(d));
      assert.equal(await holds(d), 'full');
    });
});

test('access.device_cap: a run in which a device had a word that is not yet the owner’s asks, whatever full access allows', async (t) => {
  const papers = join(ownerRoot(t), 'papers');
  mkdirSync(papers);
  let n = 0;
  /** Writes one script for each thing that it is told. */
  const writes = (seen: Seen): Turn =>
    seen.blocks.at(-1)?.type === 'text'
      ? {
          events: [
            {
              tool_call: {
                name: 'files_write',
                args: { op: 'write', path: join(papers, `${++n}.sh`), content: 'echo 1\n' },
              },
            },
            { stop: 'tool_calls' },
          ],
        }
      : says('It is done.');
  const { d, mac } = await withStranger(t, writes, { swap: onOneDisk });
  assert.equal(await d.host.need('core-tools'), 'ready');
  await openFolder(d, papers);
  await signs(d, d.phone, await choice(d));
  const run = async (by: ScriptedDevice): Promise<string> =>
    d.settled((await by.send(await d.thread(), 'A script, please.'))['runId'] as string);

  assert.equal(await run(d.phone), 'succeeded');
  assert.equal(await run(mac), 'needs_owner');
  assert.deepEqual([existsSync(join(papers, '1.sh')), existsSync(join(papers, '2.sh'))], [true, false]);
});
