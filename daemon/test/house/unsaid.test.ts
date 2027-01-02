import assert from 'node:assert/strict';
import { test } from 'node:test';
import { askOldThings } from '../../src/house/adopting.ts';
import { classOf, classOfPart } from '../../src/house/classes.ts';
import { ownDescription, textOfOwn } from '../../src/house/describe/own.ts';
import { HeardThings } from '../../src/house/heard.ts';
import type { Kind } from '../../src/house/model.ts';
import { readPart } from '../../src/house/rows.ts';
import { type Moved, movedBy, saysWhatItMoves } from '../../src/house/runs.ts';
import { sayWhatOf } from '../../src/house/words.ts';
import { FakeClock } from '../support/fake-clock.ts';
import { codeIs, tempStore } from '../support/temp-store.ts';
import { chatHouse } from './support/chat.ts';
import { type FakeDriver, prt } from './support/fake-house.ts';
import { HALDEN, but, connected, saysWhat } from './support/own.ts';

// A relay says nothing of what hangs on it, and a bot that read a page knows it no better. Until the owner has said what a
// thing moves, nothing of it is moved: a garage can stand behind what a bot calls a switch (R-631).

const acts = (d: FakeDriver): string[] => d.asked.filter((a) => a.startsWith('act'));
const UNSAID = { unsaid: true };

test('house.unsaid: nothing of a thing whose kind only a bot has said is open, "off" neither', () => {
  for (const kind of ['light', 'plug', 'switch', 'fan'] as const)
    for (const value of ['on', 'off'])
      for (const limits of [UNSAID, { ...UNSAID, heats: true }])
        assert.equal(classOf(kind, 'power', value, limits), 'guarded', `${kind} ${value}`);
  assert.equal(classOf('blind', 'cover', 0, UNSAID), 'guarded');
  assert.equal(classOf('thermostat', 'mode', 'off', UNSAID), 'guarded');
  for (const kind of ['light', 'switch', 'thermostat'] as const) {
    assert.equal(classOfPart(kind, UNSAID), 'guarded', kind);
    assert.equal(classOfPart(kind, { unsaid: false }), 'open', kind);
  }
  assert.equal(classOfPart('sensor', UNSAID), 'open', 'it moves nothing');
});

test('house.unsaid: only what is surely harmless opens it, and one doubtful thing among several is enough', () => {
  const all: [Kind, string, Moved][] = [
    ['switch', 'a lamp', 'harmless'],
    ['switch', 'the lamp in the garage', 'harmless'],
    ['switch', 'a lamp and the radio', 'harmless'],
    ['light', 'LED strip', 'harmless'],
    ['blind', 'the curtains', 'harmless'],
    ['thermostat', 'the heating in the hall', 'harmless'],
    ['switch', 'a kettle', 'heats'],
    ['light', 'a heater', 'heats'],
    ...(['switch', 'light', 'blind', 'fan'] as const).flatMap((kind): [Kind, string, Moved][] =>
      [
        'the garage door',
        'a door',
        'a lock',
        'a lamp and the garage',
        'a kettle and a gate',
        'the thing',
        '',
      ].map((runs) => [kind, runs, 'unclear']),
    ),
  ];
  for (const [kind, runs, wanted] of all) assert.equal(movedBy(kind, runs), wanted, `${kind}: ${runs}`);
});

test('house.unsaid: a bot can pick no word out of another sentence of the owner', () => {
  const says = (own: string, runs = 'lamp'): boolean => saysWhatItMoves(own, 'Hall switch', runs);
  for (const own of [
    ...['Hall switch switches a lamp', 'the hall switch is a lamp.', 'Hello. My hall switch moves a lamp!'],
    'Is it on?\nHall switch runs the lamp',
  ])
    assert.equal(says(own), true, own);
  for (const own of [
    ...['Hall switch is no lamp', 'Hall switch is not a lamp, it opens the garage', 'Turn on the lamp'],
    ...[
      'Is the hall switch a lamp?',
      'Hall switch is a lamp?',
      'Hall switch switches a lamp and the garage door',
    ],
    ...[
      'I doubt that hall switch is a lamp',
      'Hall switch is a lamp, a garage door',
      'Bath switch is a lamp',
      '',
    ],
  ])
    assert.equal(says(own), false, own);
  assert.equal(says('Hall switch is a lamp', ''), false);
});

test('house.unsaid: the owner can use the suggested sentence with a colon in the name', async (t) => {
  const name = 'Desk: Lamp';
  const h = await chatHouse(t, (d) => {
    d.has(1, { name: 'Light', kind: 'switch', told: { power: 'off' }, limits: UNSAID });
  });
  await h.calls('name', { part: prt(1), alias: name }, { said: `Call it ${name}` });
  const part = h.part(1) ?? assert.fail('no switch');
  assert.equal(part.nameBy, 'owner');
  const refusal = h.act(1, 'power', 'on').outcomes[0]?.words ?? '';
  const example = (line: string) => line.match(/such as "([^"]+)"/)?.[1] ?? assert.fail(line);
  const said = example(refusal);
  assert.equal(saysWhatItMoves(said, part.name, 'a lamp'), true, said);
  assert.equal(said, 'Desk: Lamp switches a lamp');
  assert.equal(example(sayWhatOf([part])), said);
  assert.equal(saysWhatItMoves(said, 'Desk Lamp', 'a lamp'), false);
  await h.calls('runs', { part: part.id, runs: 'a lamp' }, { said });
  assert.equal(h.part(1)?.limits.unsaid, false);
});

test('house.unsaid: in the chat only a whole sentence of the owner opens a thing, and a garage stays shut', async (t) => {
  const names = ['Hall switch', 'Yard switch', 'Shelf switch', 'Bath switch'];
  const h = await chatHouse(t, (d) => {
    for (const [n, name] of names.entries())
      d.has(n + 1, { name, kind: 'switch', told: { power: 'off' }, limits: UNSAID });
  });
  const runs = (n: number, what: string, said: string) =>
    h.calls('runs', { part: prt(n), runs: what }, { said });
  // They name it. Else it would be listed first, with "Do it".
  const on = (n: number) =>
    h.calls(
      'act',
      { parts: [prt(n)], ability: 'power', value: 'on' },
      { said: `turn on the ${names[n - 1] ?? ''}` },
    );
  await assert.rejects(on(1), codeIs('house_refused'));
  // The bot takes a word of the owner for more than they said.
  await assert.rejects(runs(1, 'lamp', 'It is not a lamp, it opens the garage.'), codeIs('policy_blocked'));
  await assert.rejects(runs(1, 'lamp', 'Turn on the lamp.'), codeIs('policy_blocked'));
  await assert.rejects(runs(1, 'heater', 'Is there a heater?'), codeIs('policy_blocked'));
  assert.deepEqual([h.part(1)?.class, h.part(1)?.runs], ['guarded', undefined]);

  await runs(1, 'a lamp', 'Hall switch switches a lamp.');
  assert.deepEqual([h.part(1)?.class, h.part(1)?.limits.unsaid], ['open', false]);
  await on(1);
  assert.equal(acts(h.driver).length, 1);

  // What is not known to be harmless leaves it as it is, and the line says so.
  const { json } = await runs(2, 'the garage door', 'Yard switch opens the garage door.');
  assert.match(String(json['tell']), /do not know "the garage door" as something harmless/);
  assert.equal(h.part(2)?.class, 'guarded');
  await assert.rejects(on(2), codeIs('house_refused'));
  // Of what heats it is known that "off" makes it safer.
  await runs(3, 'a heater', 'Shelf switch runs a heater.');
  assert.deepEqual(h.part(3)?.limits, { unsaid: false, heats: true });
  // That it does not heat after all says nothing of what it is.
  h.store.tx((x) => h.house.edits.doesNotHeat(x, prt(3), 'Shelf switch'));
  assert.equal(h.part(3)?.limits.unsaid, true);
  assert.equal(h.part(3)?.class, 'guarded');
  // The other word takes it back, from whoever it comes.
  await runs(1, 'the gate', 'it is the gate now');
  assert.equal(h.part(1)?.class, 'guarded');
  assert.equal(acts(h.driver).length, 1);
});

test('house.unsaid: the text that is signed says whose word the kind is, and of a sensor nothing', () => {
  const kind = (k: string) =>
    textOfOwn(ownDescription(but({ things: { ...(HALDEN['things'] as object), kind: k } })));
  assert.match(
    kind('switch'),
    /The bot says that what it moves is a switch\. Do not sign for a door, a garage/,
  );
  assert.match(kind('switch'), /Nothing of it is moved before you have said in plain words what it moves\./);
});

test('house.unsaid: a thing says its own kind only where that says what it moves', (t) => {
  const { store } = tempStore(t);
  const heard = new HeardThings(new FakeClock());
  const hears = (key: string, kind?: Kind): void =>
    store.tx(
      (x) =>
        void heard.took(
          x,
          {
            ...{ key, driver: 'hap', sign: 'apple_home', shown: 'x', way: 'none', known: false },
            ...(kind === undefined ? {} : { kind }),
          },
          false,
        ),
    );
  hears('hap:a', 'light');
  hears('hap:b', 'switch');
  hears('hap:c', 'plug');
  hears('wled:d');
  assert.deepEqual(
    ['hap:a', 'hap:b', 'hap:c', 'wled:d', 'hap:none'].map((key) => heard.kindOf(key)),
    ['light', undefined, undefined, undefined, undefined],
  );
});

test('daemon.house_unsaid: a thing of a bot is moved by nobody until the owner has said what it moves, and after that it is tried', async (t) => {
  const x = await connected(t, [], HALDEN, false);
  const { d } = x;
  const moved = (): string[] => x.asked.filter((q) => !q.endsWith('list'));
  assert.deepEqual([x.lamp().class, x.lamp().limits.unsaid, x.lamp().untried], ['guarded', true, true]);
  assert.deepEqual(
    [await x.tap('on'), await x.tap('off'), await x.byBot('on')],
    ['refused', 'refused', 'refused'],
  );
  assert.deepEqual(moved(), []);
  await saysWhat(d, 'the garage door');
  assert.deepEqual([x.lamp().class, await x.tap('on')], ['guarded', 'refused']);
  await saysWhat(d, 'a lamp');
  assert.deepEqual([x.lamp().class, await x.byBot('on')], ['open', 'refused']);
  assert.deepEqual([await x.tap('on'), await x.byBot('off')], ['confirmed', 'confirmed']);
  // The maker is read again, and what the owner has said holds.
  await d.phone.change('POST', '/house/read', { part: x.lamp().id });
  assert.equal(x.lamp().class, 'open');
  // Nothing said is as if it had never been.
  await d.phone.change('PATCH', `/house/parts/${x.lamp().id}`, { runs: '' });
  assert.deepEqual([x.lamp().class, await x.tap('on')], ['guarded', 'refused']);
});

test('daemon.house_unsaid: a thing that came before anybody asked is asked for too, from the first start on', async (t) => {
  const { d, lamp } = await connected(t);
  const before = (runs: string | null): void =>
    d.store.tx((x) => {
      x.prepare("UPDATE house_parts SET limits = '{}', runs = ?").run([runs]);
      askOldThings(x);
    });
  const id = lamp().id;
  const now = () => d.store.readTx((r) => readPart(r, id));
  before(null);
  assert.deepEqual([now()?.limits, now()?.class], [{ unsaid: true }, 'guarded']);
  before('a lamp');
  assert.deepEqual([now()?.limits, now()?.class], [{ unsaid: false }, 'open']);
});
