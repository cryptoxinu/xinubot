import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { MandateView } from '@xinu/proto';
import type { RestoreReport } from '../../src/restore/report.ts';
import { automationApp } from '../support/automation-app.ts';
import { automation } from '../support/automations.ts';
import { mandateApp } from '../support/mandate-app.ts';
import { until } from '../support/model-lab.ts';
import { newMac } from '../support/new-mac.ts';
import { onNewMac, pairAgain, postTool, resume, usedDaemon } from '../support/used-daemon.ts';
import type { WholeDaemon } from '../support/whole-daemon.ts';

const HOUR = 60 * 60_000;
const DOLLAR = 1_000_000;
const balance = { modelDayMicro: DOLLAR, modelMonthMicro: 5 * DOLLAR };
const term = { tool: 'shell', operation: 'run', subject: { kind: 'command', prefix: ['date'] }, perDay: 3 };
const PURPOSES = ['Stopped later.', 'Made smaller later.', 'Looks after the board.'];
const byPurpose = (all: MandateView[]): Map<string, MandateView> => new Map(all.map((m) => [m.purpose, m]));

async function made(d: WholeDaemon): Promise<void> {
  const mandates = mandateApp(d, d.phone);
  for (const purpose of PURPOSES)
    await mandates.confirm(mandates.sign(await mandates.stage({ purpose, balance, add: [{ ...term }] })));
  const app = automationApp(d.phone);
  await app.put(automation());
  await app.put(automation({ slug: 'off', name: 'Off' }));
  await app.state('off', 'disable');
  await app.remind({ text: 'Water the plants', at: '2h' });
  await app.remind({ text: 'Take out the bins', every: 'day', at: '08:00' });
}
async function changed(d: WholeDaemon): Promise<void> {
  const mandates = mandateApp(d, d.phone);
  const those = byPurpose((await mandates.all()).mandates);
  const [stopped, reduced] = PURPOSES.map((p) => those.get(p) ?? assert.fail(p));
  await mandates.stop(stopped ?? assert.fail());
  await mandates.shrink(reduced ?? assert.fail(), { awayDays: 1 });
}

test('restore.unasked: no mandate and nothing that begins by itself goes on before the owner says so, and what was stopped since stays so', async (t) => {
  const { d: old, key, disk, set } = await usedDaemon(t, { before: made, after: changed });
  const mac = newMac(t, { disk, key, set });
  const d = await onNewMac(t, mac, [], [postTool()]);
  const phone = await pairAgain(d, old.phone);
  const [mandates, app] = [mandateApp(d, phone), automationApp(phone)];
  const status = (await d.mac.call('daemon.restore_status', {})) as unknown as { report: RestoreReport };
  const slugs = d.rows('SELECT slug FROM automations ORDER BY slug').map((a) => String(a['slug']));
  assert.equal(status.report.automationsHeld, slugs.length);

  const states = async () => {
    const those = byPurpose((await mandates.all()).mandates);
    return PURPOSES.map((p) => [those.get(p)?.state, those.get(p)?.why]);
  };
  assert.deepEqual(await states(), [
    ['stopped', 'owner'],
    ['stopped', 'reduced_since'],
    ['suspended', 'restore'],
  ]);
  await resume(phone);
  await until('the offer', () => d.rows("SELECT id FROM mandate_drafts WHERE state = 'open'").length === 1);
  assert.equal((await states())[2]?.[0], 'suspended', 'to go on gives nothing its force');
  const [offer] = (await mandates.all()).waiting;
  assert.deepEqual([offer?.why, offer?.sheet.purpose], ['restore', PURPOSES[2]]);
  await mandates.confirm(mandates.sign(offer ?? assert.fail()));
  assert.equal((await states())[2]?.[0], 'in_force');

  // Three hours on, nothing has come by itself.
  await d.waited(3 * HOUR);
  const fired = () => d.rows('SELECT automation FROM occurrences').map((o) => String(o['automation']));
  const holds = () =>
    d.rows('SELECT slug, holds, enabled, next_due_at AS due FROM automations ORDER BY slug').map((a) => ({
      slug: String(a['slug']),
      causes: (JSON.parse(String(a['holds'])) as { cause: string }[]).map((h) => h.cause),
      due: a['enabled'] === 1 ? a['due'] : null,
    }));
  assert.ok(holds().every((a) => a.due === null && a.causes.join() === 'restore'));
  assert.deepEqual([fired(), await app.upcoming()], [[], []]);
  // One list has what one signature puts back: the reminders too, and what was switched off, which stays so.
  const { resting = [] } = await app.list();
  const starters = ['morning-brief', 'week-ahead'];
  const allowed = slugs.filter((x) => !starters.includes(x));
  assert.deepEqual(
    resting.map((x) => x.ref.slug).sort(),
    allowed,
    'and what nobody has allowed yet is not in it',
  );
  assert.ok(resting.some((x) => x.text.includes('Take out the bins')));
  await assert.rejects(app.restore({ ...(resting[0]?.ref ?? assert.fail()), digest: 'f'.repeat(64) }));
  await app.restore(...resting.map((x) => x.ref));
  assert.equal((await app.list()).resting, undefined);
  assert.deepEqual(
    holds()
      .filter((a) => a.causes.length > 0)
      .map((a) => [a.slug, a.causes]),
    starters.map((slug) => [slug, ['restore']]),
  );
  const plants = resting.find((x) => x.text.includes('Water the plants'))?.ref.slug ?? assert.fail();
  const next = holds().filter((a) => a.due !== null);
  assert.deepEqual(
    next.map((a) => a.slug),
    allowed.filter((x) => x !== plants && x !== 'off'),
    'nobody knows whether the one of two hours came on the old Mac, so it does not come again',
  );
  assert.ok(next.every((a) => Number(a.due) > d.host.clock.now()));
  assert.deepEqual(fired(), [], 'nothing is made up for');
  await d.waited(24 * HOUR);
  await until('the next day', () => new Set(fired()).size === 2);
  assert.equal(d.script.seen.length, 0, 'no model');
});
