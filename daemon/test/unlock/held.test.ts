import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { unlockModule } from '../../src/unlock/module.ts';
import { OpenApp, typed } from '../support/open-app.ts';
import { type Paired, paired } from '../support/paired.ts';

const HOUR = 60 * 60_000;

interface Lab extends Paired {
  app: OpenApp;
  hold: (text: string, address?: string) => string | null;
  waiting: () => Promise<JsonObject[]>;
  notices: (code: string) => { text: string; state: string }[];
}
async function lab(t: TestContext): Promise<Lab> {
  const p = await paired(t, { modules: [unlockModule()] });
  p.g.thread();
  return {
    ...p,
    app: new OpenApp(p.phone, () => p.g.clock.now()),
    hold: (text, address = '+12125550101') =>
      p.g.host.store.tx((x) =>
        p.g.host.port('heldRequests').hold(x, {
          ...{ way: 'text', who: 'You, by text', address, bot: 'primary', space: 'work' },
          blocks: typed(text),
        }),
      ),
    waiting: async () => (await p.phone.call('GET', '/lock/held'))['held'] as JsonObject[],
    notices: (code) =>
      p.g
        .rows("SELECT body, state FROM cards WHERE json_extract(body, '$.code') = ? ORDER BY id", code)
        .map((r) => ({
          text: (JSON.parse(String(r['body'])) as JsonObject)['text'] as string,
          state: String(r['state']),
        })),
  };
}

test('unlock.held: what comes with the app closed waits, with one notice that says who, how and what', async (t) => {
  const { app, hold, waiting, notices, g } = await lab(t);
  const id = hold('pay the plumber') ?? '';
  assert.equal(g.rows("SELECT id FROM messages WHERE role = 'owner'").length, 0, 'nothing begins');
  const [one] = notices('held_request');
  assert.match(one?.text ?? '', /You, by text asked by text message: “pay the plumber”/);
  const [shown] = await waiting();
  assert.equal(shown?.['asks'], 'pay the plumber');
  assert.equal(shown?.['who'], 'You, by text (+12125550101)');
  // The yes is a proof out of an open app, over the words that the owner read.
  await assert.rejects(app.carry(id, 'pay the plumber'), { code: 'needs_approval' });
  await app.open();
  await assert.rejects(app.carry(id, 'pay the painter'), { code: 'bad_signature' });
  const { threadId } = await app.carry(id, 'pay the plumber');
  const [m] = g.rows("SELECT thread_id, proof, blocks FROM messages WHERE role = 'owner'");
  assert.equal(m?.['thread_id'], threadId);
  assert.equal(m?.['proof'], `held:${id}`);
  assert.ok(g.engine.told.includes(`notify ${threadId as string}`));
  await assert.rejects(app.carry(id, 'pay the plumber'), { code: 'conflict' }, 'once');
  assert.equal(notices('held_request')[0]?.state, 'resolved');
  assert.equal(g.rows('SELECT blocks FROM held_requests')[0]?.['blocks'], '[]', 'its words are gone');
});

test('unlock.held: many share one notice; “Not me” throws one away, and a day ends the rest', async (t) => {
  const { hold, waiting, notices, phone, g } = await lab(t);
  const ids = ['one', 'two', 'three'].map((w) => hold(w));
  assert.equal(notices('held_request').length, 1);
  assert.match(notices('held_request')[0]?.text ?? '', /^3 requests came/);
  await phone.change('POST', `/lock/held/${ids[0] ?? ''}/not-me`);
  assert.equal((await waiting()).length, 2);
  await g.clock.advance(24 * HOUR + 1);
  assert.deepEqual(await waiting(), []);
  assert.equal(notices('held_request')[0]?.state, 'resolved');
  const { attempts } = (await phone.call('GET', '/lock/attempts')) as { attempts: JsonObject[] };
  const done = attempts.map((a) => a['done'] as string);
  assert.equal(done.filter((d) => d.includes('24 hours')).length, 2);
  assert.equal(done.filter((d) => d.includes('not you')).length, 1);
});

test('unlock.held: a blocked address is neither held nor told any more, and can be opened again', async (t) => {
  const { hold, waiting, notices, phone } = await lab(t);
  hold('hello');
  const list = async (): Promise<JsonObject[]> =>
    (await phone.call('GET', '/lock/attempts'))['attempts'] as JsonObject[];
  const [seen] = await list();
  assert.deepEqual(seen?.['next'], ['block', 'stop']);
  const block = (blocked: boolean): Promise<JsonObject> =>
    phone.change('POST', `/lock/attempts/${seen?.['id'] as string}/block`, { blocked });
  await block(true);
  assert.equal(hold('hello again'), null);
  assert.equal((await waiting()).length, 1);
  assert.equal(notices('held_request').length, 1);
  assert.equal(notices('who_tried').length, 0);
  assert.ok((await list()).some((a) => a['kind'] === 'blocked'));
  await block(false);
  assert.notEqual(hold('and again'), null);
});

test('unlock.attempts: tries that are alike are one line, all share one notice, and a new device is named', async (t) => {
  const { add, notices, phone, g } = await lab(t);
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
  const { attempts } = (await phone.call('GET', '/lock/attempts')) as { attempts: JsonObject[] };
  const fresh = attempts.find((a) => a['kind'] === 'new_device');
  assert.equal(fresh?.['deviceId'], mac.id);
  assert.deepEqual(fresh?.['next'], ['revoke', 'stop']);
  assert.equal(attempts.find((a) => (a['who'] as string).startsWith('a '))?.['count'], 2);
});
