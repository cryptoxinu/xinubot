import assert from 'node:assert/strict';
import { test } from 'node:test';
import { automationApp } from '../support/automation-app.ts';
import { FakePush, PUSH_SECRET, PhoneBox } from '../support/fake-push.ts';
import { until } from '../support/model-lab.ts';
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
  assert.deepEqual(x.rows('SELECT id FROM pushes WHERE subject = ?', `card:${String(ids[0]?.['id'])}`), []);
  const clear = JSON.stringify(apple.alerts.map((p) => p.payload['aps']));
  assert.ok(!clear.includes('cat'), 'Apple reads that something is there, and no word of it');
});
