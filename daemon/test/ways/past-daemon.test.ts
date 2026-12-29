import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject, WaysAnswer } from '@xinu/proto';
import { handleFrom } from '../../src/memory/people-handles.ts';
import { sam } from '../support/fake-auth/profiles.ts';
import { textOf } from '../support/loop-lab.ts';
import { mailDaemon } from '../support/mail-daemon.ts';
import { until } from '../support/model-lab.ts';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const DANA = 'dana@firm.example';
const WORDS = 'the heron flies at noon';

test('daemon.ways_past: a look at past mail that the owner starts shows whom they answer at once, and keeps no word', async (t) => {
  const x = await mailDaemon(t, () => ({ events: [{ text: 'Fine.' }, { stop: 'end' }] }));
  const { d } = x;
  assert.equal(await d.host.need('ways'), 'ready', d.lines.slice(-8).join(''));
  const page = async (): Promise<WaysAnswer> =>
    (await d.phone.call('GET', '/ways?space=personal')) as unknown as WaysAnswer;
  const act = (body: JsonObject): Promise<JsonObject> =>
    d.phone.change('POST', '/ways', { space: 'personal', ...body });
  const isLooked = (): boolean => d.rows("SELECT 1 FROM way_marks WHERE state = 'looked'").length > 0;
  assert.equal((await page()).past, 'none');

  const box = x.mails.box(sam);
  for (let i = 1; i <= 6; i += 1) {
    const [thread, at] = [`talk-${i}`, Date.now() - i * 4 * DAY];
    box.put({ thread, at, subject: WORDS, text: WORDS });
    box.sent({ thread, at: at + 20 * MINUTE, subject: WORDS, text: WORDS });
  }
  d.store.tx((tx) =>
    d.host.port('people').ensure(tx, { space: 'personal' }, handleFrom(DANA), 'Dana Reed', 'owner'),
  );
  const { mail } = await x.connect('google', sam);
  const before = await page();
  assert.equal(before.past, 'new');
  assert.ok(!before.ways.some((w) => w.key.startsWith('speed')), 'nothing is read before the owner says so');

  assert.equal((await act({ act: 'past' }))['past'], 'running');
  await until('the look is over', isLooked);
  const { past, ways } = await page();
  assert.equal(past, 'done');
  const speed = ways.find((w) => w.key.startsWith('speed')) ?? assert.fail(JSON.stringify(ways));
  assert.deepEqual([speed.text, speed.area], ['You answer Dana Reed within the hour.', 'priorities']);
  assert.ok(!JSON.stringify(d.rows('SELECT * FROM way_past')).includes('heron'));
  assert.equal(d.rows('SELECT DISTINCT account_id AS a FROM way_past')[0]?.['a'], mail);

  // It reaches the run that names that person, and no other one.
  const told = async (words: string): Promise<string> => {
    assert.equal(await d.ask(await d.thread(), words), 'succeeded', d.lines.slice(-8).join(''));
    return textOf(d.script.seen.at(-1));
  };
  assert.match(
    await told('Which mails should I answer first? Dana wrote too.'),
    /They answer Dana Reed within the hour/,
  );
  assert.doesNotMatch(await told('Which mails should I answer first?'), /Dana Reed within/);
});
