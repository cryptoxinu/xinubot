import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openOf } from '../../src/store/index.ts';
import { loginFor } from '../../src/vault/use/plan.ts';
import { endLeftUses, endUse, holdsValues, insertUse, moveUse, wasSent } from '../../src/vault/use/rows.ts';
import { SHOP, says, signsIn, useLab } from '../support/vault-use-lab.ts';

const NOTHING_CLOSED = (): boolean => false;

test('ask.every_way_round: a run that nobody of the owner began, another bot and an unsigned “Always” all ask', async (t) => {
  const x = await useLab(t, [signsIn(), says('Done.'), says('Hello.')]);
  const item = await x.keep();
  const place = { kind: 'site', origin: SHOP };
  await x.owner.choose(item, 'always', { places: [place], everyBot: false, bots: ['primary'] });
  const first = (await x.d.phone.send(await x.d.thread(), `Sign in to ${SHOP}.`))['runId'] as string;
  assert.equal(await x.d.settled(first), 'needs_owner');
  await x.allow();
  assert.equal(await x.d.settled(first, 'needs_owner'), 'succeeded');
  const run = (await x.d.phone.send(await x.d.thread(), 'Hello.'))['runId'] as string;
  await x.d.settled(run);

  const { store } = x.d;
  const look = () =>
    store.readTx((r) => loginFor(r, { runId: run, account: null, site: SHOP }, NOTHING_CLOSED));
  const set = (sql: string, ...p: (string | null)[]): void => {
    store.tx((tx) => void tx.prepare(sql).run(p));
  };
  assert.deepEqual([look()?.item, look()?.isAlways], [item, true]);
  // Where a run comes from is fixed once it is said; only the test turns the same run about.
  store.tx((tx) => {
    openOf(tx).db.exec('DROP TRIGGER runs_origin_stays');
  });
  // What was typed once in this work, and of which nobody knows whether it was taken, is not typed again in it.
  const typed = {
    ...{ id: 'act_typed', item, version: 1, bot: 'primary', run, root: run, origin: 'owner' as const },
    ...{
      place: { kind: 'site' as const, origin: SHOP },
      account: look()?.account ?? '',
      under: 'once' as const,
    },
  };
  store.tx((tx) => {
    insertUse(tx, typed, 10);
    endUse(tx, typed.id, 'unconfirmed', 20);
  });
  assert.equal(look(), null, 'not twice in one work');
  set('DELETE FROM vault_uses WHERE id = ?', typed.id);
  for (const origin of ['job_fired', 'other']) {
    set('UPDATE runs SET origin = ? WHERE id = ?', origin, run);
    assert.equal(look()?.isAlways, false, origin);
  }
  set("UPDATE runs SET origin = 'owner' WHERE id = ?", run);
  // Only a login of which the owner has seen how it goes in: a newer version was typed nowhere yet.
  set("UPDATE accounts SET config = json_remove(config, '$.kept') WHERE kind = 'site'");
  assert.equal(look()?.isAlways, false, 'no page that is known');
  // Words in the row that nobody signed.
  set('UPDATE vault_items SET choice_signature = ? WHERE id = ?', 'AAAA', item);
  assert.equal(look()?.isAlways, false, 'not signed');
  set('UPDATE vault_items SET bots = \'["another"]\' WHERE id = ?', item);
  assert.equal(look(), null, 'this bot is not named');
});

test('log.rows: a use that a stop has left is known as sent, and one that only waited gave nothing', async (t) => {
  const x = await useLab(t, [says('Hello.')]);
  const item = await x.keep();
  const run = (await x.d.phone.send(await x.d.thread(), 'Hello.'))['runId'] as string;
  await x.d.settled(run);
  const { store } = x.d;
  const row = {
    ...{ item, version: 1, bot: 'primary', run, root: run, origin: 'owner' as const, account: 'acc_1' },
    ...{ place: { kind: 'site' as const, origin: SHOP }, under: 'once' as const },
  };
  store.tx((tx) => {
    insertUse(tx, { ...row, id: 'act_1' }, 10);
  });
  assert.equal(
    store.readTx((r) => holdsValues(r, run)),
    false,
    'nothing was asked for',
  );
  store.tx((tx) => {
    moveUse(tx, 'act_1', 'released');
  });
  assert.equal(
    store.readTx((r) => holdsValues(r, run)),
    true,
  );
  assert.equal(
    store.readTx((r) => wasSent(r, run, 'acc_1')),
    false,
  );
  store.tx((tx) => {
    moveUse(tx, 'act_1', 'sent');
    insertUse(tx, { ...row, id: 'act_2' }, 30);
  });
  assert.equal(
    store.readTx((r) => wasSent(r, run, 'acc_1')),
    true,
  );
  store.tx((tx) => {
    endLeftUses(tx, 40, 20);
  });
  assert.deepEqual(
    x.uses().map((u) => [u['id'], u['phase'], u['outcome']]),
    [
      ['act_1', 'over', 'unconfirmed'],
      ['act_2', 'asked', null],
    ],
    'what this process began goes on',
  );
  store.tx((tx) => {
    assert.equal(endUse(tx, 'act_1', 'ok', 50), false, 'the first end stands');
  });
});

test('burst.notice: many uses in an hour are told once', async (t) => {
  const x = await useLab(t, [signsIn(), says('Done.')]);
  const item = await x.keep();
  const run = (await x.d.phone.send(await x.d.thread(), `Sign in to ${SHOP}.`))['runId'] as string;
  assert.equal(await x.d.settled(run), 'needs_owner');
  x.d.store.tx((tx) => {
    for (let n = 0; n < 10; n++)
      insertUse(
        tx,
        {
          ...{ id: `act_${n}`, item, version: 1, bot: 'primary', run, root: 'run_other', origin: 'owner' },
          ...{ place: { kind: 'site', origin: SHOP }, account: 'acc_1', under: 'always' },
        },
        x.d.host.clock.now(),
      );
  });
  await x.allow();
  assert.equal(await x.d.settled(run, 'needs_owner'), 'succeeded', x.d.lines.slice(-6).join(''));
  const told = x.d.rows(
    "SELECT json_extract(body, '$.text') AS text FROM cards WHERE json_extract(body, '$.code') = 'vault_many_uses'",
  );
  assert.equal(told.length, 1);
  assert.match(String(told[0]?.['text']), /“Shop” more than 10 times within an hour/);
});
