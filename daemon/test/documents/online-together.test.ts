import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { watchFaults } from '../../src/engine/fault.ts';
import type { Called } from '../../src/tools/types.ts';
import { refusedWith } from '../support/core-tools.ts';
import type { AtWork } from '../support/engine-start.ts';
import { type Lab, done, lab, set } from './support/orders.ts';

// Two conversations are at work on one sheet at the same time.

const edit = (
  x: Lab,
  w: AtWork,
  { source = x.source, baseTag }: { source?: JsonObject; baseTag: string },
  change: JsonObject,
): Promise<Called> => x.call(w, 'sheet', { op: 'edit', source, baseTag, changes: [change] });

/**
 * One edit has looked for the last time and is about to go out when another conversation begins with its own. It goes on
 * once the other one waits, or is through. `byOther`: that one has the sheet by another account.
 */
async function crossing(
  t: TestContext,
  [mine, theirs]: [JsonObject, JsonObject],
  { byOther = false } = {},
): Promise<{ x: Lab; first: Called; second: Called; waited: number }> {
  const x = await lab(t);
  const w = await x.p.atWork({ mode: 'ask' });
  const account = byOther ? x.account('google', { use: 'read_write', label: 'Sam once more' }) : null;
  const source = account === null ? x.source : { ...x.source, account };
  const [tag, theirTag] = [await x.tag(x.w, x.source), await x.tag(w, source)];
  const waits = Promise.withResolvers<void>();
  let waited = 0;
  watchFaults((point) => {
    if (point !== 'online_waits') return;
    waited += 1;
    waits.resolve();
  });
  t.after(() => watchFaults(null));
  const at: { second: Promise<Called> | null } = { second: null };
  x.turns = async () => {
    const last = x.web.asked.at(-1);
    if (at.second !== null || last?.method !== 'GET' || !last.path.includes('ranges=')) return;
    at.second = edit(x, w, { source, baseTag: theirTag }, theirs);
    await Promise.race([at.second, waits.promise]);
  };
  const first = await edit(x, x.w, { baseTag: tag }, mine);
  return { x, first, second: await (at.second ?? assert.fail('it never went out')), waited };
}

test('online.together: of two edits of one cell the later one sees what the earlier one has written', async (t) => {
  const { x, first, second, waited } = await crossing(t, [
    set(['C3', { n: '12' }]),
    set(['C3', { n: '21' }]),
  ]);
  assert.equal(done(first)['state'], 'done');
  refusedWith(second, 'conflict', /C3 held "10" and holds "12"/);
  assert.deepEqual([x.s.at('C3'), x.sent()], [12, 1]);
  assert.ok(waited > 0);
});

test('online.together: two accounts of one sheet take their turns as one does', async (t) => {
  const changes: [JsonObject, JsonObject] = [set(['C3', { n: '12' }]), set(['C3', { n: '21' }])];
  const { x, first, second, waited } = await crossing(t, changes, { byOther: true });
  assert.equal(done(first)['state'], 'done');
  refusedWith(second, 'conflict', /C3 held "10" and holds "12"/);
  assert.deepEqual([x.s.at('C3'), x.sent()], [12, 1]);
  assert.ok(waited > 0);
});

test('online.together: two edits of different cells are both done, one after the other', async (t) => {
  const { x, first, second } = await crossing(t, [set(['C3', { n: '12' }]), set(['C4', { n: '21' }])]);
  assert.deepEqual([done(first)['state'], done(second)['state']], ['done', 'done']);
  assert.deepEqual([x.s.at('C3'), x.s.at('C4'), x.sent()], [12, 21, 2]);
});
