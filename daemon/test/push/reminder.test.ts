import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import type { CardRecord } from '@xinu/proto';
import { noticeOf } from '../../src/gateway/push/words.ts';
import { cardRecord } from '../../src/store/index.ts';
import { automationApp } from '../support/automation-app.ts';
import { FakePush, PUSH_SECRET, PhoneBox } from '../support/fake-push.ts';
import { until } from '../support/model-lab.ts';
import { itIsMine, letIn } from '../support/strangers.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';

const MINUTE = 60_000;

test('push: a reminder rings on a closed phone, with its words sealed, and not where the phone rings by itself', async (t) => {
  const apple = await new FakePush().open(t);
  const x = await wholeDaemon(t, [], { apple: apple.options, secrets: { 'push.apns': PUSH_SECRET } });
  assert.equal(await x.host.need('scheduler'), 'ready', x.lines.slice(-8).join(''));
  const box = new PhoneBox();
  await x.phone.change('POST', '/push/register', {
    ...{ kind: 'alert', token: 'the-phone', environment: 'production', topic: 'bot.xinu.test' },
    pushKey: box.pushKey,
  });
  const app = automationApp(x.phone);
  await app.remind({ text: 'Water the plants', at: '20m' });
  await app.remind({ text: 'Feed the cat', at: '20m' });
  const firing = async (text: string) => {
    const { firingId, rev } = (await app.upcoming()).find((f) => f.text === text) ?? assert.fail(text);
    return { firingId, rev };
  };
  // What it holds for the cat has another text or time, so the daemon rings.
  const held = [await firing('Water the plants'), { ...(await firing('Feed the cat')), rev: 'an-older-one' }];
  await x.phone.change('POST', '/reminders/held', { deviceId: x.phone.id, held });

  x.later(21 * MINUTE);
  // It wakes the scheduler, as the timers of this daemon stand where they were.
  await app.remind({ text: 'Later', at: '20d' });
  await until('both have come', () => x.rows("SELECT id FROM cards WHERE kind = 'reminder'").length === 2);
  const rang = async () =>
    (await Promise.all(apple.alerts.map((p) => box.open(x.phone.id, p.payload)))).filter(
      (b) => b.kind === 'reminder',
    );
  await until('the phone rings', () => apple.alerts.length > 0);
  assert.deepEqual(
    (await rang()).map((b) => [b.title, b.body]),
    [['A reminder', 'Feed the cat']],
  );
  const ids = x.rows(
    "SELECT id FROM cards WHERE kind = 'reminder' AND json_extract(body, '$.text') LIKE 'Water%'",
  );
  assert.deepEqual(
    x
      .rows('SELECT state FROM pushes WHERE subject = ?', `card:${String(ids[0]?.['id'])}`)
      .map((r) => r['state']),
    ['waiting'],
    'in case the phone has lost it',
  );
  const clear = JSON.stringify(apple.alerts.map((p) => p.payload['aps']));
  assert.ok(!clear.includes('cat'), 'Apple reads that something is there, and no word of it');

  // The notice stands under the firing, as the phone's own would, and says which one it is for its three answers.
  const cardOf = (text: string): CardRecord =>
    x.store.readTx((r) => {
      const row = r.prepare("SELECT * FROM cards WHERE json_extract(body, '$.text') = ?").get([text]);
      return cardRecord(row ?? assert.fail(text));
    });
  const [cat, plants] = [cardOf('Feed the cat'), cardOf('Water the plants')];
  assert.ok(cat.kind === 'reminder' && plants.kind === 'reminder');
  const rung = apple.alerts.find((p) => p.headers['apns-collapse-id'] === noticeOf(cat));
  assert.ok(rung !== undefined, 'under its firing');
  const link = new URL((await box.open(x.phone.id, rung.payload)).url);
  assert.equal(link.searchParams.get('firing'), cat.body.firingId);
  assert.equal(link.searchParams.get('reminder'), `${cat.body.bot}/${cat.body.slug}`);

  // Both are done on the Mac. The phone's own notice goes as well, of which there is no row here.
  const mac = await letIn(x, x.phone);
  await itIsMine(x, mac);
  for (const { body } of [cat, plants])
    await mac.change('POST', `/reminders/${body.bot}/${body.slug}/state`, {
      ...{ state: 'done', firingId: body.firingId },
    });
  const wanted = [noticeOf(cat), noticeOf(plants)].sort();
  const gone = async () =>
    (await Promise.all(apple.quiet.map((p) => box.open(x.phone.id, p.payload))))
      .flatMap((b) => b.ids ?? [])
      // The question whose the Mac is has its answer as well.
      .filter((id) => id.startsWith('rem_'));
  // They are gathered for a second before they go out together.
  await x.waited(1000);
  for (let n = 0; n < 200 && (await gone()).length < wanted.length; n++) await sleep(50);
  assert.deepEqual([...new Set(await gone())].sort(), wanted);
});

test('push: the notice of a firing has one short id, the same in the daemon and in the app', () => {
  const card = (firingId: string): CardRecord =>
    ({
      ...{ id: 'crd_1', threadId: 'thr_1', kind: 'reminder', state: 'open' },
      body: { bot: 'atlas', slug: 'r-water', firingId, text: 'Water the plants', dueAt: 1 },
    }) as unknown as CardRecord;
  // The app's test `FiringNoticeTests` holds the same two.
  assert.equal(noticeOf(card('rem:atlas/r-water:t:1800000000000')), 'rem_435d20c50f0ab2a7cc0c7fa222c9b08b');
  const long = noticeOf(card(`rem:atlas/r-water:z:${'x'.repeat(280)}:1`));
  assert.ok(Buffer.byteLength(long) <= 64, 'Apple takes 64 bytes');
  assert.equal(noticeOf({ ...card('any'), kind: 'question' } as unknown as CardRecord), 'crd_1');
});
