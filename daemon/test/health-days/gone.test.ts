import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { everythingIn } from '../support/everything-in.ts';
import { until } from '../support/model-lab.ts';
import { purges } from '../support/strangers.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';
import {
  HOME,
  STEPS,
  atHome,
  isIn,
  plus,
  report,
  sendDays,
  shown,
  switchOn,
  walks,
  withSteps,
} from './support/lab.ts';

const ALL = 'from:health';
const ASKS = 'How many steps did I walk?';
const isOver = (d: WholeDaemon, id: string): boolean =>
  d.rows("SELECT 1 FROM memory_audit WHERE op = 'purge_done' AND target = ?", id).length === 1;

test('health.purged, health.late_upload, health.no_reimport: the days and the answers go, what was read before comes too late, and only a signature brings older days back', async (t) => {
  const d = await wholeDaemon(t, walks(), { signIns: [HOME] });
  await atHome(t, d);
  const { today } = await withSteps(d);
  const thread = await d.thread();
  await d.ask(thread, ASKS);
  const older = [1, 2, 3].map((n) => ({ kind: 'steps' as const, day: plus(today, -n), value: STEPS }));
  // One that is on its way, and one of another phone that has no network now.
  const [sent, waits] = [await report(d, older), { clientOpId: 'offline-1', ...(await report(d, older)) }];
  const other = d.device('phone');
  await other.pair(d.host.port('pairing').begin().qr);

  const card = (await d.phone.call('GET', `/memory/search?places=1&refs=${ALL}`)) as JsonObject;
  assert.match(JSON.stringify(card), /apple_health/, 'the card says what it does not reach');
  const { revision } = (await shown(d)).state;
  const { tombstoneId } = await purges(d.phone, ALL);
  await assert.rejects(d.phone.change('POST', '/health-days', sent), { code: 'conflict' });
  await until('the purge', () => isOver(d, String(tombstoneId)));
  await assert.rejects(other.call('POST', '/health-days', waits), { code: 'conflict' });

  const now = await shown(d);
  assert.deepEqual([now.state.revision > revision, now.state.first], [true, plus(today, 1)]);
  assert.deepEqual([now.days, now.state.holds, now.state.kinds], [[], false, ['steps']]);
  // Read anew under the switch of now, the days from before stay away all the same.
  await sendDays(d, older);
  assert.deepEqual(d.rows('SELECT day FROM health_days'), []);
  const talk = JSON.stringify((await d.phone.snapshot()).messages);
  assert.ok(!isIn(talk) && talk.includes(ASKS), talk);

  await switchOn(d, ['steps'], plus(today, -2));
  await sendDays(d, older);
  assert.deepEqual(
    d.rows('SELECT day FROM health_days ORDER BY day').map((x) => x['day']),
    [plus(today, -2), plus(today, -1)],
    'the owner has asked for these',
  );
  await d.stop();
});

test('health.purged: a purge that is killed in the middle is done again at the next start, and the number is nowhere on the host', async (t) => {
  const d = await wholeDaemon(t, walks(), { signIns: [HOME] });
  await atHome(t, d);
  const { today } = await withSteps(d);
  await d.ask(await d.thread(), ASKS);
  const late = await report(d, [{ kind: 'steps', day: plus(today, -1), value: STEPS }]);
  const doomed = await d.asProcess({ XINU_FAULT: 'purge_after_ledger:1' });
  await purges(d.phone, ALL).catch(() => undefined);
  assert.equal((await doomed.ended).signal, 'SIGKILL');
  assert.ok(isIn(everythingIn(d.root)), 'it was killed before anything had gone');

  const next = await d.asProcess();
  await assert.rejects(d.phone.change('POST', '/health-days', late), { code: 'conflict' });
  for (let n = 0; n < 300 && (await shown(d)).state.holds; n++) await new Promise((go) => setTimeout(go, 20));
  assert.deepEqual((await shown(d)).days, []);
  next.child.kill('SIGTERM');
  await next.ended;
  assert.equal(d.rows("SELECT 1 FROM memory_audit WHERE op = 'purge_done'").length, 1);
  assert.ok(!isIn(everythingIn(d.root)), 'the number is in no file of the host');
});
