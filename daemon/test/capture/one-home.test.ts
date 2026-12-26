import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fitting } from '../../src/capture/fitting.ts';
import LOOK_ALIKES from '../../src/capture/look-alikes.json' with { type: 'json' };
import { hasOtherHome } from '../../src/capture/one-home.ts';
import { readings } from '../../src/capture/patterns.ts';
import { wishOf } from '../../src/capture/words.ts';
import { read as readModel } from '../../src/model-control/words.ts';
import { usualParts } from '../../src/reminders/dayparts.ts';
import { grammar } from '../../src/reminders/grammar.ts';
import { shippedTemplates } from '../../src/trackers/templates.ts';
import { RUNS, captureLab, today } from './support/lab.ts';

/** Which code answers a sentence. `none`: a model does, which teaches, remembers and writes the wiki. */
type Home = 'tracker' | 'reminder' | 'model' | 'none';
const SENTENCES: readonly (readonly [string, Home])[] = [
  ['ran 5k', 'tracker'],
  ['I ran five k this morning', 'tracker'],
  ['Jogged 7.5 km yesterday', 'tracker'],
  ['ran 3 km 2 days ago', 'tracker'],
  ['coffee 4,20', 'tracker'],
  ['a coffee for 3 euros', 'tracker'],
  ['paid the plumber 240 euros', 'tracker'],
  ['spent 12.50 euros on lunch', 'tracker'],
  ['bought shoes for 89 euros', 'tracker'],
  ['bezahlt 30 euro für parken', 'tracker'],
  ['stop tracking runs', 'tracker'],
  ['stop logging my coffees', 'tracker'],
  ['Remind me tomorrow at 7 to run 5k', 'reminder'],
  ['Remind me in 20 minutes to pay the plumber', 'reminder'],
  ['Remind me on 24 January at 9:00 to buy coffee', 'reminder'],
  ['Remind me that I ran 5k', 'none'],
  ['ran 5k, and always log my runs like this', 'none'],
  ['From now on I run 5k', 'none'],
  ['Always write my runs down', 'none'],
  ['Every morning I run 5k', 'none'],
  ['remember that I ran 5k', 'none'],
  ['Remember that the plumber costs 240 euros', 'none'],
  ['forget that I ran 5k', 'none'],
  ['Forget the plumber', 'none'],
  ['add ran 5k to the wiki', 'none'],
  ['Add this to the wiki: coffee 4,20', 'none'],
  ['start a page on running', 'none'],
  ['5k is also called parkrun', 'none'],
  ['How far did I run this week?', 'none'],
  ['show me my runs', 'none'],
  ['what did I pay the plumber', 'none'],
  ['how many coffees did I have', 'none'],
  ['Ran 5k with Tom and he paid 20 euros', 'none'],
  ['I want to run 5k', 'none'],
  ['Pay the plumber 240 euros', 'none'],
  ['Book a table for 5', 'none'],
  ['switch to another model', 'model'],
  ['use another model for this talk', 'model'],
  ['No, 6', 'none'],
  ['Thanks, that was 5k well spent', 'none'],
];
const COFFEES = RUNS.replace('ran|run|jogged', 'coffee|coffees')
  .replace('type: number }', 'type: money }')
  .replace('type: number, unit: km', 'type: money, unit: EUR');

test('capture.one_home: of 40 sentences none is answered by two readers, and each has the home that is meant', async (t) => {
  assert.equal(SENTENCES.length, 40);
  const x = await captureLab(t);
  x.tracker('runs', RUNS);
  x.tracker('coffees', COFFEES);
  const templates = x.port('trackers').templates();
  const at = x.clock.now();
  const homesOf = (words: string): Home[] => {
    const said = grammar.read(words, at, 'Europe/Berlin', usualParts(), 'work');
    // "No, 6" is about a reminder only while the line of one stands right above, and here there is none.
    const isOfLast = said !== null && 'ref' in said && 'last' in said.ref;
    const fits = x.store.readTx((r) => fitting(r, { words, space: 'work', at, templates }));
    const isEntry = !hasOtherHome(words) && fits !== null && fits.length > 0;
    return [
      ...(said !== null && !('held' in said) && !isOfLast ? (['reminder'] as const) : []),
      ...(readModel(words) !== null ? (['model'] as const) : []),
      ...(isEntry || wishOf(words) !== null ? (['tracker'] as const) : []),
    ];
  };
  const wrong = SENTENCES.flatMap(([words, home]) => {
    const found = homesOf(words);
    const isRight = home === 'none' ? found.length === 0 : found.length === 1 && found[0] === home;
    return isRight ? [] : [`${words}: ${found.join(' and ') || 'none'}`];
  });
  assert.deepEqual(wrong, []);
});

test('capture.one_home: no sentence that only sounds like an entry is one of the trackers that ship', async (t) => {
  const x = await captureLab(t);
  const how = (fields: Parameters<typeof readings>[2]['fields']) => ({
    ...{ fields, today: today(x), currencies: new Set(['EUR']) },
  });
  const found = shippedTemplates().flatMap(({ slug, fields, capture = [] }) =>
    capture.flatMap((p) =>
      LOOK_ALIKES.filter((s) => readings(p, s, how(fields)).length > 0).map((s) => `${slug}: ${s}`),
    ),
  );
  assert.deepEqual(found, []);
});
