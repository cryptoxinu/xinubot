import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { VaultItem, VaultItemAnswer } from '@xinu/proto';
import { readRun } from '../../src/engine/rows.ts';
import { openOf } from '../../src/store/index.ts';
import { readItem } from '../../src/vault/list.ts';
import { tellOfMany } from '../../src/vault/use/module.ts';
import { loginFor, stillMay } from '../../src/vault/use/plan.ts';
import {
  type KnownWay,
  endLeftUses,
  endUse,
  holdsValues,
  insertUse,
  moveUse,
  noteWay,
  wasSent,
} from '../../src/vault/use/rows.ts';
import { until } from '../support/model-lab.ts';
import { SHOP, onlyIn, says, signsIn, useLab } from '../support/vault-use-lab.ts';

const NOTHING_CLOSED = (): boolean => false;
/** One use of an item at the shop by this run. */
const used = (item: string, run: string) => ({
  ...{ item, version: 1, bot: 'primary', run, root: run, origin: 'owner' as const, account: null },
  ...{ place: { kind: 'site' as const, origin: SHOP }, under: 'always' as const },
});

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

test('always.another_person: a login that nobody has confirmed is not used by itself after another one has signed in', async (t) => {
  const x = await useLab(t, [signsIn(), says('Hello.')]);
  const item = await x.keep();
  await x.owner.choose(item, 'always', { places: [{ kind: 'site', origin: SHOP }] });
  x.page.showsWho = false;
  const first = (await x.d.phone.send(await x.d.thread(), `Sign in to ${SHOP}.`))['runId'] as string;
  assert.equal(await x.d.settled(first), 'needs_owner');
  const handOver = t.mock.method(x.d.host.port('signInBrowser'), 'bySignIn');
  await x.allow();
  await until('the login is typed', () => x.uses()[0]?.['outcome'] === 'to_confirm');
  await until('the owner gets the page', () => handOver.mock.callCount() > 0);
  const run = (await x.d.phone.send(await x.d.thread(), 'Hello.'))['runId'] as string;
  await x.d.settled(run);

  const { store, host } = x.d;
  const { sites } = host.port('signInBrowser');
  const [row] = x.d.rows("SELECT id FROM accounts WHERE kind = 'site'");
  const account = String(row?.['id']);
  const now = () => {
    const [its] = x.d.rows('SELECT binding, config FROM accounts WHERE id = ?', account);
    const { tried } = JSON.parse(String(its?.['config'])) as { tried?: KnownWay & { attempt: string } };
    return { binding: Number(its?.['binding']), tried };
  };
  const isAlways = (): boolean | undefined =>
    store.readTx((r) => loginFor(r, { runId: run, account, site: SHOP }, NOTHING_CLOSED))?.isAlways;
  const signsInBy = (attempt: string | undefined, same: boolean): void => {
    const of = attempt === undefined ? {} : { attempt };
    const seen = { account, binding: now().binding, who: null, same, ...of };
    store.tx((tx) => assert.notEqual(sites.claim(tx, seen), null));
  };
  const tried = now().tried ?? assert.fail('nothing was noted');
  assert.equal(tried.item, item);
  // Asked of the tab as the owner got it: here nobody makes their card, so the run may have ended and closed it since.
  const [tab] = handOver.mock.calls[0]?.arguments ?? assert.fail('the owner got no page');
  assert.deepEqual(
    [tab.typed, x.uses()[0]?.['id'], handOver.mock.callCount()],
    [tried.attempt, tried.attempt, 1],
    'the tab knows whose word it waits for',
  );
  assert.equal(isAlways(), false, 'nobody has said yet that it is them');
  signsInBy(undefined, false);
  assert.equal(isAlways(), false, 'the owner signed in elsewhere, perhaps as somebody else');
  assert.equal(now().tried, undefined);

  // The same login once more, and now they say it of this very use.
  const { binding } = now();
  store.tx((tx) => {
    noteWay(tx, account, 'tried', { ...tried, binding });
  });
  signsInBy(tried.attempt, true);
  assert.equal(isAlways(), true, 'confirmed there');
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
    store.readTx((r) => holdsValues(r, { id: run, rootId: run })),
    false,
    'nothing was asked for',
  );
  store.tx((tx) => {
    moveUse(tx, 'act_1', 'released');
  });
  assert.equal(
    store.readTx((r) => holdsValues(r, { id: run, rootId: run })),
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

test('private.sign_in: a login that only one talk may show is typed for no other, nor is it named there', async (t) => {
  const x = await useLab(t, [says('Hello.'), says('Hello.')]);
  const item = await x.keep();
  const own = await x.d.thread();
  const runIn = async (thread: string): Promise<string> => {
    const run = (await x.d.phone.send(thread, 'Hello.'))['runId'] as string;
    await x.d.settled(run);
    return run;
  };
  const [here, there] = [await runIn(own), await runIn(await x.d.thread())];
  const { store } = x.d;
  const look = (run: string): string | undefined =>
    store.readTx((r) => loginFor(r, { runId: run, account: null, site: SHOP }, NOTHING_CLOSED))?.item;
  const may = (run: string): boolean =>
    store.readTx((r) => stillMay(r, { item, version: 1 }, readRun(r, run), false));
  assert.deepEqual([look(here), look(there), may(there)], [item, item, true], 'one that every device sees');
  onlyIn(x, item, own);
  assert.deepEqual([look(here), may(here)], [item, true]);
  assert.deepEqual([look(there), may(there)], [undefined, false]);

  store.tx((tx) => {
    for (let n = 0; n < 11; n++) insertUse(tx, { ...used(item, here), id: `act_${n}` }, x.d.host.clock.now());
    tellOfMany(tx, item, x.d.host.clock.now());
  });
  assert.deepEqual(
    x.d
      .rows("SELECT thread_id FROM cards WHERE json_extract(body, '$.code') = 'vault_many_uses'")
      .map((r) => r['thread_id']),
    [own],
  );
});

test('log.shown: the page of an item says how often and where last, and names no talk of another device', async (t) => {
  const x = await useLab(t, [says('Hello.'), says('Hello.')]);
  const item = await x.keep();
  const mine = await x.d.thread();
  const first = (await x.d.phone.send(mine, 'Hello.'))['runId'] as string;
  await x.d.settled(first);
  const page = async () =>
    (await x.d.phone.call('GET', `/vault/items/${item}`)) as unknown as VaultItemAnswer;
  const before = await page();
  assert.deepEqual([before.item.uses, before.item.lastUse, before.log], [0, undefined, []]);
  x.d.store.tx((tx) => {
    const ends = ['ok', 'unconfirmed', 'rejected', 'refused'];
    for (const [n, end] of ends.entries()) {
      insertUse(tx, { ...used(item, first), id: `act_${n}` }, 100 + n);
      moveUse(tx, `act_${n}`, 'released');
      endUse(tx, `act_${n}`, end, 200);
    }
    insertUse(tx, { ...used(item, first), id: 'act_asked' }, 300);
  });
  const { item: now, log } = await page();
  const line = (at: number, end: string) => ({ at, bot: 'primary', place: 'shop.example.com', end });
  assert.deepEqual(log, [line(102, 'failed'), line(101, 'not_known'), line(100, 'done')]);
  assert.deepEqual([now.uses, now.lastUse], [3, log[0]], 'what gave nothing is no use');
  const [listed] = (await x.d.phone.call('GET', '/vault/items'))['items'] as unknown as VaultItem[];
  assert.deepEqual([listed?.uses, listed?.lastUse], [3, log[0]]);
  // The talk belongs to another device from here on: how often stays, where and when does not.
  const seen = x.d.store.readTx((r) => readItem(r, item, () => false));
  assert.deepEqual([seen.item.uses, seen.item.lastUse, seen.log], [3, undefined, []]);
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
