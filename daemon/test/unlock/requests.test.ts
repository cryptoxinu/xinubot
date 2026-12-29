import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { shownTo } from '../../src/memory/purge/shown.ts';
import { digests } from '../../src/memory/tombstones.ts';
import { laterEnd } from '../../src/engine/registry.ts';
import { readAction } from '../../src/engine/rows.ts';
import type { EngineSignals } from '../../src/engine/types.ts';
import type { Tx } from '../../src/store/index.ts';
import { triesModule } from '../../src/tries/module.ts';
import { unlockModule } from '../../src/unlock/module.ts';
import { putAction } from '../support/cards.ts';
import { fakeModule } from '../support/fake-start.ts';
import { OpenApp, isMine } from '../support/open-app.ts';
import { type Paired, paired } from '../support/paired.ts';

// R-704: what is asked while the app is closed waits on its sheet, and one notice says who, by which way and what.

const HOUR = 60 * 60_000;
/** Nothing tells the lock of what a test has written past the engine, so it finds that at its next look. */
const LOOK = 5 * 60_000;
const DECISION = { answer: 'ask', rules: [{ step: 5, ruleId: 'while_closed' }] };

interface Lab extends Paired {
  app: OpenApp;
  /** The sheets that were taken away. */
  ended: string[];
  /** Somebody asks with the app closed, and the work comes to an act that has a sheet. */
  asks: (
    words: string,
    thread?: string,
    root?: string,
  ) => Promise<{ id: string; run: string; act: string; thread: string }>;
  waiting: (device?: Paired['phone']) => Promise<JsonObject[]>;
  notices: (code: string) => { text: string; state: string }[];
  end: (act: string, state: string) => void;
}
async function lab(t: TestContext): Promise<Lab> {
  const ended: string[] = [];
  const engine = fakeModule('signals', {
    wire: (h) => {
      h.provide('signals', {
        replaced: (_t: Tx, id: string) => ended.push(id),
        goOn: (_t: Tx, id: string) => {
          ended.push(id);
          return { runId: 'continued' };
        },
      } as unknown as EngineSignals);
    },
  });
  const p = await paired(t, { modules: [engine, triesModule(), unlockModule()] });
  const { g } = p;
  await new OpenApp(p.phone, () => g.clock.now()).open();
  return {
    ...{ ...p, ended },
    app: new OpenApp(p.phone, () => g.clock.now()),
    async asks(words, thread = g.thread(), root) {
      const { messageId, runId } = await p.phone.send(thread, words, { way: 'siri' });
      g.host.store.tx((x) => {
        x.prepare('UPDATE messages SET run_id = ? WHERE id = ?').run([runId as string, messageId as string]);
        x.prepare("UPDATE runs SET state = 'needs_owner', root_id = coalesce(?, root_id) WHERE id = ?").run([
          root ?? null,
          runId as string,
        ]);
      });
      const { actionId } = putAction(g, thread, runId as string, { decision: DECISION, at: g.clock.now() });
      await g.clock.advance(0);
      return { id: messageId as string, run: runId as string, act: actionId, thread };
    },
    waiting: async (device = p.phone) =>
      (await device.call('GET', '/lock/requests'))['requests'] as JsonObject[],
    notices: (code) =>
      g
        .rows("SELECT body, state FROM cards WHERE json_extract(body, '$.code') = ? ORDER BY id", code)
        .map((r) => ({
          text: (JSON.parse(String(r['body'])) as JsonObject)['text'] as string,
          state: String(r['state']),
        })),
    end: (act, state) => {
      g.host.store.tx((x) => x.prepare('UPDATE actions SET state = ? WHERE id = ?').run([state, act]));
    },
  };
}

test('unlock.requests: one notice says who, how and what, and “It was me” is proved over the very words', async (t) => {
  const { app, asks, waiting, notices, end, g } = await lab(t);
  const q = await asks('pay the plumber');
  assert.match(notices('while_closed')[0]?.text ?? '', /asked by Siri: “pay the plumber”/);
  const [shown] = await waiting();
  assert.deepEqual([shown?.['id'], shown?.['asks'], shown?.['actions']], [q.id, 'pay the plumber', [q.act]]);
  await assert.rejects(app.mine(q.id, 'pay the plumber'), { code: 'needs_approval' });
  await app.open();
  await assert.rejects(app.mine(q.id, 'pay the painter'), { code: 'bad_signature' });
  assert.deepEqual(await app.mine(q.id, 'pay the plumber'), { threadId: q.thread });
  const [m, ...more] = g.rows("SELECT proof FROM messages WHERE role = 'owner'");
  assert.equal(m?.['proof'], `held:${app.id}:siri`);
  assert.equal(more.length, 0, 'its sheet still waits, so nothing begins anew');
  // Until that is signed it stands here, whatever became of the app that said yes.
  assert.deepEqual((await waiting())[0]?.['actions'], [q.act]);
  assert.equal(notices('while_closed')[0]?.state, 'open');
  assert.deepEqual(await app.mine(q.id, 'pay the plumber'), { threadId: q.thread });
  end(q.act, 'approved');
  assert.deepEqual(await waiting(), []);
  await g.clock.advance(LOOK);
  assert.equal(notices('while_closed')[0]?.state, 'resolved');
  await assert.rejects(app.mine(q.id, 'pay the plumber'), { code: 'conflict' }, 'it is settled');
});

test('unlock.requests: many share one notice, “Not me” ends one, and it stands on “Who tried”', async (t) => {
  const { asks, waiting, notices, phone, g, ended } = await lab(t);
  const one = await asks('one');
  await asks('two');
  await asks('three');
  assert.equal(notices('while_closed').length, 1);
  assert.match(notices('while_closed')[0]?.text ?? '', /^3 requests came/);
  await phone.change('POST', `/lock/requests/${one.id}`, { isMine: false });
  assert.equal((await waiting()).length, 2);
  assert.match(notices('while_closed')[0]?.text ?? '', /^2 requests came/);
  assert.equal(g.rows('SELECT proof FROM messages WHERE id = ?', one.id)[0]?.['proof'], 'denied:siri');
  assert.deepEqual(ended, [one.act]);
  assert.ok(g.engine.told.some((x) => x.startsWith(`cancel ${one.run}`)));
  const { attempts } = (await phone.call('GET', '/lock/attempts')) as { attempts: JsonObject[] };
  const [tried] = attempts.filter((a) => a['kind'] === 'while_closed');
  assert.equal(tried?.['asked'], 'one');
  assert.match(tried['done'] as string, /not you/);
});

test('unlock.requests: nothing is lost when its sheet has ended, and a late yes has the same words read again', async (t) => {
  const { app, asks, waiting, notices, end, g } = await lab(t);
  const q = await asks('send Anna the times');
  end(q.act, 'expired');
  await g.clock.advance(25 * HOUR);
  const all = notices('while_closed');
  assert.deepEqual(
    all.map((n) => n.state),
    ['resolved', 'open'],
    'heard once more after a day',
  );
  assert.match(all[1]?.text ?? '', /still waits/);
  await g.clock.advance(25 * HOUR);
  assert.equal(notices('while_closed').length, 2, 'and not each day');
  assert.deepEqual((await waiting())[0]?.['actions'], []);
  await g.clock.advance(8 * 24 * HOUR);
  assert.equal((await waiting())[0]?.['id'], q.id, 'also a week later');
  await app.open();
  await app.mine(q.id, 'send Anna the times');
  const said = g.rows("SELECT id, proof, run_id, read_before FROM messages WHERE role = 'owner'");
  assert.deepEqual(said, [{ id: q.id, proof: `held:${app.id}:siri`, run_id: null, read_before: null }]);
  const told = g.rows("SELECT blocks FROM messages WHERE role = 'system' AND thread_id = ?", q.thread);
  assert.match(String(told.at(-1)?.['blocks']), /what is done already stays done/);
  assert.ok(g.engine.told.includes(`notify ${q.thread}`));
  assert.deepEqual(await waiting(), []);
});

test('unlock.requests: a late yes continues the original order with its completed steps', async (t) => {
  const { app, asks, end, g, ended, waiting } = await lab(t);
  const q = await asks('make both tickets');
  end(q.act, 'expired');
  g.host.store.tx((x) => x.prepare("UPDATE runs SET state = 'cancelled' WHERE id = ?").run([q.run]));
  await app.open();
  await app.mine(q.id, 'make both tickets');
  assert.deepEqual(ended, [q.run]);
  assert.equal(g.rows('SELECT run_id FROM messages WHERE id = ?', q.id)[0]?.['run_id'], q.run);
  assert.deepEqual(await waiting(), []);
});

test('unlock.requests: a sheet lasts as long as its request, and no other sheet does', async (t) => {
  const { app, asks, g, end, waiting } = await lab(t);
  const q = await asks('send Anna the times');
  const later = (id: string): number | null => g.host.store.tx((x) => laterEnd(x, readAction(x, id)));
  assert.equal(later(q.act), g.clock.now() + 24 * HOUR);
  await app.open();
  await app.mine(q.id, 'send Anna the times');
  assert.equal(later(q.act), g.clock.now() + 24 * HOUR, 'also while the app signs it');
  const { actionId } = putAction(g, q.thread, q.run, { decision: { answer: 'ask', rules: [] } });
  assert.equal(later(actionId), null);
  end(q.act, 'approved');
  end(actionId, 'expired');
  assert.deepEqual(await waiting(), []);
});

test('unlock.requests: “Got it” covers all requests shown until something new waits', async (t) => {
  const { asks, notices, phone, g } = await lab(t);
  await asks('one');
  await g.clock.advance(LOOK);
  await asks('also shown');
  await g.clock.advance(LOOK);
  const open = (): number => notices('while_closed').filter((n) => n.state === 'open').length;
  const gotIt = async (): Promise<void> => {
    const [card] = g.rows("SELECT id FROM cards WHERE kind = 'notice' AND state = 'open'");
    await phone.change('POST', `/cards/${String(card?.['id'])}/answer`, { answer: { action: 'ack' } });
  };
  await gotIt();
  await g.clock.advance(5 * 60_000);
  assert.equal(open(), 0);
  await asks('two');
  await g.clock.advance(LOOK);
  assert.equal(open(), 1, 'a new one is told');
  await gotIt();
  await g.clock.advance(23 * HOUR);
  assert.equal(open(), 0);
  await g.clock.advance(2 * HOUR);
  assert.equal(open(), 0, 'even after a day');
});

test('unlock.requests: one whose talk was put away goes from the list, and one line says so', async (t) => {
  const { asks, waiting, notices, end, g } = await lab(t);
  const q = await asks('send Anna the times');
  end(q.act, 'superseded');
  g.host.store.tx((x) => x.prepare('UPDATE threads SET archived_at = 1 WHERE id = ?').run([q.thread]));
  await g.clock.advance(LOOK);
  assert.deepEqual(await waiting(), []);
  const [line, ...more] = notices('closed_request_over');
  assert.equal(more.length, 0);
  assert.match(line?.text ?? '', /“send Anna the times”.*You have put that talk away/);
  assert.equal(g.rows('SELECT proof FROM messages WHERE id = ?', q.id)[0]?.['proof'], 'over:siri');
});

test('unlock.requests: with no talk that every device shows, the notice begins one', async (t) => {
  const { asks, phone, notices, g } = await lab(t);
  g.host.store.tx((x) => x.prepare('UPDATE threads SET archived_at = 1').run());
  await asks('mail the clinic', g.thread({ privateTo: phone.id }));
  assert.equal(notices('while_closed')[0]?.state, 'open');
  const [talk] = g.rows(
    `SELECT h.private_to, h.archived_at FROM cards c JOIN threads h ON h.id = c.thread_id
     WHERE json_extract(c.body, '$.code') = 'while_closed'`,
  );
  assert.deepEqual(talk, { private_to: null, archived_at: null });
});

test('unlock.requests: switching the lock off takes its notices away and leaves the sheets', async (t) => {
  const { asks, notices, phone, g } = await lab(t);
  const q = await asks('pay the plumber');
  const authority = phone.own({
    ...{ kind: 'lock', rev: 0, isOn: false, idleMinutes: 15, pausesStanding: false },
  }) as unknown as JsonObject;
  await phone.change('POST', '/lock/settings', { authority });
  await g.clock.advance(LOOK);
  assert.deepEqual(
    notices('while_closed').map((n) => n.state),
    ['resolved'],
  );
  assert.equal(g.rows('SELECT state FROM actions WHERE id = ?', q.act)[0]?.['state'], 'proposed');
  assert.equal(g.rows('SELECT state FROM cards WHERE action_id = ?', q.act)[0]?.['state'], 'open');
  assert.match(notices('lock_changed')[0]?.text ?? '', /switched off on “/);
});

test('unlock.requests: a shared talk that continues private work keeps its request private', async (t) => {
  const { add, app, asks, waiting, phone, g, notices } = await lab(t);
  const mac = await add('mac');
  isMine({ g }, mac);
  await app.open();
  const parent = await app.say(g.thread({ privateTo: phone.id }), 'private work');
  const root = parent['runId'];
  assert.ok(typeof root === 'string');
  const q = await asks('continue it', g.thread(), root);
  assert.deepEqual(
    (await waiting()).map((item) => item['id']),
    [q.id],
  );
  assert.deepEqual(await waiting(mac), []);
  await assert.rejects(mac.change('POST', '/lock/requests/' + q.id, { isMine: false }), { code: 'conflict' });
  const notice = notices('while_closed')[0];
  assert.ok(notice);
  assert.doesNotMatch(notice.text, /private work|continue it/);
});

test('unlock.requests: a private talk shows its request to its own device alone, and no words of it in the notice', async (t) => {
  const { add, asks, waiting, notices, phone, g } = await lab(t);
  const mac = await add('mac');
  isMine({ g }, mac);
  const q = await asks('mail the clinic', g.thread({ privateTo: phone.id }));
  assert.equal((await waiting()).length, 1);
  assert.deepEqual(await waiting(mac), []);
  await assert.rejects(mac.change('POST', `/lock/requests/${q.id}`, { isMine: false }), { code: 'conflict' });
  assert.ok(!(notices('while_closed')[0]?.text ?? 'clinic').includes('clinic'));
  await phone.change('POST', '/lock/requests/' + q.id, { isMine: false });
  const mine = await phone.call('GET', '/lock/attempts');
  assert.match(JSON.stringify(mine), /mail the clinic/);
  assert.doesNotMatch(JSON.stringify(await mac.call('GET', '/lock/attempts')), /mail the clinic/);
  const row = g.rows('SELECT id FROM owner_attempts WHERE message_id = ?', q.id)[0];
  assert.ok(row);
  const { store } = g.host;
  const shown = (deviceId: string) =>
    store.readTx((r) =>
      shownTo(r, { store, root: g.dir.root, deviceId, now: g.clock.now(), digest: digests(r) })(
        String(row['id']),
      ),
    );
  assert.deepEqual([shown(phone.id), shown(mac.id)], [true, false]);
});
