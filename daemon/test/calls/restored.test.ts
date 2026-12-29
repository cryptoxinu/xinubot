import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openDataDir } from '../../src/store/datadir.ts';
import { openOf } from '../../src/store/index.ts';
import { finds, plays, says } from '../kept/talk.ts';
import { backupLab } from '../support/backup-lab.ts';
import { startFixtureWeb } from '../support/fixture-web.ts';
import { until } from '../support/model-lab.ts';
import { newMac, step3 } from '../support/new-mac.ts';
import { tempStore } from '../support/temp-store.ts';
import { onNewMac, pairAgain, resume, usedDaemon } from '../support/used-daemon.ts';
import type { WholeDaemon } from '../support/whole-daemon.ts';
import { callOf, without0292 } from './support/before-0292.ts';
import { SERVICE, VOICE, startLine } from './support/fake-line.ts';
import { HOST, ORDER, PATH, page, signLine, wish } from './support/office.ts';

async function prices(d: WholeDaemon): Promise<void> {
  const put = (provider: string, model: string, units: Record<string, number>) =>
    d.phone.change('POST', '/prices', { entry: { kind: 'price', provider, model, units } });
  await put(SERVICE.provider, SERVICE.model, { call_minute: 20_000, number_lookup: 5_000 });
  await put(VOICE.provider, VOICE.model, { second: 1_000 });
}
const cardOf = (d: WholeDaemon): { id: string; state: string; step: unknown } | undefined => {
  const [c] = d.rows("SELECT id, state, body ->> 'step' AS step FROM cards WHERE kind = 'call'");
  return c === undefined ? undefined : { id: String(c['id']), state: String(c['state']), step: c['step'] };
};

test('call.stop_restored: a wish that is younger than the backup is kept, and a sheet out of the backup dials nothing', async (t) => {
  const web = await startFixtureWeb(t);
  web.set(`${HOST}${PATH}`, page());
  const line = await startLine(t);
  const calls = { web, phone: line.phone };
  const order = finds('call', 'propose', wish(Date.now()));
  const {
    d: old,
    key,
    disk,
    set,
  } = await usedDaemon(t, {
    ...{ calls, turns: [order, says('It is with you now.')] },
    async before(d) {
      assert.equal(await d.host.need('calls'), 'ready');
      await prices(d);
      await signLine(d);
      await d.ask(await d.thread(), ORDER);
      assert.deepEqual(cardOf(d)?.step, 'number');
    },
    // Only after the set was made the owner says that they are never to be called.
    async after(d) {
      await d.phone.answer(cardOf(d)?.id ?? assert.fail(), { kind: 'never' });
      assert.equal(d.rows('SELECT salt FROM call_stops').length, 1);
    },
  });
  const lookUps = line.lookUps.length;

  const mac = newMac(t, { disk, key, set });
  const talk = plays({ [ORDER]: [order, says('It is not done.')] });
  const d = await onNewMac(t, mac, talk, [], calls);
  assert.equal(d.rows('SELECT salt FROM call_stops').length, 1, 'the ledger beside the set knows it');
  d.phone.sign = old.phone.sign;
  const phone = await pairAgain(d, old.phone);
  Object.assign(d.phone, { id: phone.id, epoch: phone.epoch, daemonPub: phone.daemonPub });
  assert.equal(await d.host.need('calls'), 'ready');
  await until('the sheet of before is closed', () => {
    const [call] = d.rows('SELECT state FROM calls');
    return call?.['state'] === 'closed';
  });

  await resume(phone);
  d.phone.approve = phone.approve;
  d.signIn();
  const { thread } = await phone.change('POST', '/threads', { bot: 'primary', space: 'personal' });
  const { runId } = await phone.send((thread as { id: string }).id, ORDER);
  assert.equal(await d.settled(runId as string), 'succeeded', d.lines.slice(-8).join(''));
  const told = d.script.seen.flatMap((s) =>
    s.blocks.flatMap((b) => (b.type === 'tool_result' ? [b.body] : [])),
  );
  assert.match(told.join('\n'), /do not want to be called/);
  assert.deepEqual([line.lookUps.length, line.dials], [lookUps, []]);
});

test('calls.restored_from_before: a set of a home that had not the two new ends yet is put back with its calls', async (t) => {
  const CALLS = 'SELECT * FROM calls ORDER BY action_id';
  const HAD = "SELECT key FROM meta WHERE key = 'migration:292'";
  const lab = await backupLab(t);
  const thread = lab.store.readTx((r) => String(r.prepare('SELECT id FROM threads').get()?.['id']));
  const before = lab.store.tx((tx) => {
    const { db } = openOf(tx);
    for (const [n, state, outcome] of [
      [1, 'done', 'done'],
      [2, 'failed', 'busy'],
    ] as const) {
      const { sql, values } = callOf(n, { thread, state, outcome, dialled: true });
      db.prepare(sql).run(values);
    }
    without0292(tx);
    assert.equal(db.prepare(HAD).get(), undefined);
    assert.throws(() => db.exec("UPDATE calls SET outcome = 'voicemail'"), /CHECK/);
    return db.prepare(CALLS).all();
  });
  assert.equal(before.length, 2);
  await lab.runner.run('nightly');

  const mac = newMac(t, { disk: lab.to.root, key: lab.key, set: lab.sets()[0] ?? '' });
  await step3(mac);
  assert.equal(mac.files.journal()?.step, 'placed');
  tempStore(t, { dir: openDataDir(mac.root) }).raw((db) => {
    assert.ok(db.prepare(HAD).get());
    assert.deepEqual(
      db
        .prepare(CALLS)
        .all()
        .map((r) => ({ ...r })),
      before.map((r) => ({ ...r })),
    );
    assert.throws(() => db.exec('UPDATE calls SET dialling_at = NULL'), /was dialled/);
    db.exec("UPDATE calls SET outcome = 'voicemail' WHERE outcome = 'busy'");
  });
});
