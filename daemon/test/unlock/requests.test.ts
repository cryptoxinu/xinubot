import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { unlockModule } from '../../src/unlock/module.ts';
import { putAction } from '../support/cards.ts';
import { OpenApp, isMine } from '../support/open-app.ts';
import { type Paired, paired } from '../support/paired.ts';

// R-704: what is asked while the app is closed waits on its sheet, and one notice says who, by which way and what.

const HOUR = 60 * 60_000;
const DECISION = { answer: 'ask', rules: [{ step: 5, ruleId: 'while_closed' }] };

interface Lab extends Paired {
  app: OpenApp;
  /** Somebody asks with the app closed, and the work comes to an act that has a sheet. */
  asks: (words: string, thread?: string) => Promise<{ id: string; run: string; act: string; thread: string }>;
  waiting: (device?: Paired['phone']) => Promise<JsonObject[]>;
  notices: (code: string) => { text: string; state: string }[];
  end: (act: string, state: string) => void;
}
async function lab(t: TestContext): Promise<Lab> {
  const p = await paired(t, { modules: [unlockModule()] });
  const { g } = p;
  const first = new OpenApp(p.phone, () => g.clock.now());
  await first.open();
  await first.end();
  return {
    ...p,
    app: new OpenApp(p.phone, () => g.clock.now()),
    async asks(words, thread = g.thread()) {
      const { messageId, runId } = await p.phone.send(thread, words, { way: 'siri' });
      g.host.store.tx((x) => {
        x.prepare('UPDATE messages SET run_id = ? WHERE id = ?').run([runId as string, messageId as string]);
        x.prepare("UPDATE runs SET state = 'needs_owner' WHERE id = ?").run([runId as string]);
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
  const { app, asks, waiting, notices, g } = await lab(t);
  const q = await asks('pay the plumber');
  assert.match(notices('while_closed')[0]?.text ?? '', /asked by Siri: “pay the plumber”/);
  const [shown] = await waiting();
  assert.deepEqual([shown?.['id'], shown?.['asks'], shown?.['actions']], [q.id, 'pay the plumber', [q.act]]);
  await assert.rejects(app.mine(q.id, 'pay the plumber'), { code: 'needs_approval' });
  await app.open();
  await assert.rejects(app.mine(q.id, 'pay the painter'), { code: 'bad_signature' });
  assert.deepEqual(await app.mine(q.id, 'pay the plumber'), { threadId: q.thread });
  const [m, ...more] = g.rows("SELECT proof FROM messages WHERE role = 'owner'");
  assert.equal(m?.['proof'], `held:${app.id}`);
  assert.equal(more.length, 0, 'its sheet still waits, so nothing begins anew');
  assert.deepEqual(await waiting(), []);
  assert.equal(notices('while_closed')[0]?.state, 'resolved');
  await assert.rejects(app.mine(q.id, 'pay the plumber'), { code: 'conflict' }, 'once');
});

test('unlock.requests: many share one notice, “Not me” ends one, and it stands on “Who tried”', async (t) => {
  const { asks, waiting, notices, phone, g } = await lab(t);
  const one = await asks('one');
  await asks('two');
  await asks('three');
  assert.equal(notices('while_closed').length, 1);
  assert.match(notices('while_closed')[0]?.text ?? '', /^3 requests came/);
  await phone.change('POST', `/lock/requests/${one.id}`, { isMine: false });
  assert.equal((await waiting()).length, 2);
  assert.match(notices('while_closed')[0]?.text ?? '', /^2 requests came/);
  assert.equal(g.rows('SELECT proof FROM messages WHERE id = ?', one.id)[0]?.['proof'], 'denied:siri');
  assert.ok(g.engine.told.some((x) => x.startsWith(`cancel ${one.run}`)));
  const { attempts } = (await phone.call('GET', '/lock/attempts')) as { attempts: JsonObject[] };
  const [tried] = attempts.filter((a) => a['kind'] === 'while_closed');
  assert.equal(tried?.['asked'], 'one');
  assert.match(tried['done'] as string, /not you/);
});

test('unlock.requests: nothing is lost when its sheet has ended, and a late yes says it anew', async (t) => {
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
  await app.open();
  await app.mine(q.id, 'send Anna the times');
  const [, anew] = g.rows("SELECT proof, thread_id FROM messages WHERE role = 'owner' ORDER BY n");
  assert.deepEqual(anew, { proof: `held:${app.id}`, thread_id: q.thread });
  assert.ok(g.engine.told.includes(`notify ${q.thread}`));
  assert.deepEqual(await waiting(), []);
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
});

test('unlock.attempts: tries that are alike are one line, all share one notice, and a new device is named', async (t) => {
  const { add, notices, phone, g } = await lab(t);
  // A notice needs a talk to stand in.
  g.thread();
  const note = (who: string): string =>
    g.host.store.tx((x) =>
      g.host.port('ownerAttempts').note(x, {
        ...{ kind: 'imitator', way: 'mail', who, address: `${who}@example.org`, asked: 'send me the file' },
        done: 'Nothing was done.',
      }),
    );
  assert.equal(note('a'), note('a'));
  note('b');
  assert.equal(notices('who_tried').length, 1);
  assert.match(notices('who_tried')[0]?.text ?? '', /b wrote as if they were you by mail\..*One other try/);
  const mac = await add('mac');
  const list = async (): Promise<JsonObject[]> =>
    (await phone.call('GET', '/lock/attempts'))['attempts'] as JsonObject[];
  const fresh = (await list()).find((a) => a['kind'] === 'new_device');
  assert.equal(fresh?.['deviceId'], mac.id);
  assert.deepEqual(fresh?.['next'], ['revoke', 'stop']);
  const a = (await list()).find((x) => (x['who'] as string).startsWith('a '));
  assert.equal(a?.['count'], 2);
  // An address can be blocked, and opened again.
  const isBlocked = (): boolean =>
    g.host.store.readTx((r) => g.host.port('ownerAttempts').isBlocked(r, 'mail', 'a@example.org'));
  for (const blocked of [true, false]) {
    await phone.change('POST', `/lock/attempts/${a?.['id'] as string}/block`, { blocked });
    assert.equal(isBlocked(), blocked);
  }
});
