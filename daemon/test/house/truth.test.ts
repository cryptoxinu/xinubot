import assert from 'node:assert/strict';
import { test } from 'node:test';
import { codeIs } from '../support/temp-store.ts';
import { chatHouse } from './support/chat.ts';
import { type FakeDriver, dev, prt } from './support/fake-house.ts';

// What a card says of the house, and what "Undo" makes of it: only what the devices said after the act.

const NEVER = () => new Promise<never>(() => undefined);
const acts = (d: FakeDriver): string[] => d.asked.filter((a) => a.startsWith('act'));
const light = (name: string, told: object = { power: 'on', level: 80 }) =>
  ({ name, kind: 'light', told }) as const;

test('house.truth: a card says "done" of nothing but what a device said after the act', async (t) => {
  const h = await chatHouse(t, (d) => d.has(1, light('Desk lamp', { power: 'off' })));
  // The row says off, from before. The lamp was switched on at the wall and nobody heard it.
  h.driver.answers.set(prt(1), NEVER);
  assert.equal(h.says('turn off the desk lamp'), true);
  assert.equal(h.last().body.line, '“Desk lamp”: off, sent and not confirmed yet.');
  await h.clock.advance(2_000);
  assert.deepEqual(acts(h.driver), ['act power "off"'], 'it is asked');
  assert.equal(h.last().body.line, '“Desk lamp”: off, sent and not confirmed yet.');
  await h.clock.advance(1_000);
  assert.equal(h.last().body.line, '“Desk lamp” did not answer.');
});

test('house.truth: a late word still counts for what the device had taken, for a lamp after 3 seconds and for a lock after 30', async (t) => {
  const h = await chatHouse(t, (d) =>
    d
      .has(1, light('Desk lamp', { power: 'off' }))
      .has(2, { name: 'Front door', kind: 'lock', told: { lock: 'unlocked' } }),
  );
  h.driver.answers.set(prt(1), () => Promise.resolve('sent'));
  h.says('turn on the desk lamp');
  await h.clock.advance(3_000);
  const lamp = h.last();
  assert.equal(lamp.body.line, '“Desk lamp” did not answer.');

  h.driver.answers.set(prt(2), () => Promise.resolve('sent'));
  h.says('lock the front door');
  await h.clock.advance(20_000);
  assert.equal(h.last().body.line, 'Locking “Front door” ...');

  h.driver.tells(1, 'power', 'on');
  await h.clock.advance(1);
  const mended = h.cards().find((c) => c.id === lamp.id)?.body;
  assert.equal(mended?.line, '“Desk lamp”: on.');
  assert.deepEqual(mended?.undo?.before, [{ part: prt(1), ability: 'power', value: 'off' }]);
  assert.equal(h.part(1)?.reach, 'ok');

  await h.clock.advance(10_000);
  assert.equal(h.last().body.line, '“Front door” did not say that it is locked.');
  h.driver.tells(2, 'lock', 'locked');
  await h.clock.advance(1);
  assert.equal(h.last().body.line, '“Front door”: locked.');
});

test('house.truth: what a lamp says later does not make an act done that it never took', async (t) => {
  const h = await chatHouse(t, (d) => d.has(1, light('Desk lamp', { power: 'off' })));
  h.driver.answers.set(prt(1), NEVER);
  h.says('turn on the desk lamp');
  await h.clock.advance(3_000);
  assert.equal(h.part(1)?.reach, 'no_answer');
  await h.clock.advance(17_000);
  // Somebody at the wall does the same.
  h.driver.tells(1, 'power', 'on');
  await h.clock.advance(1);
  const power = h.part(1)?.state.find((s) => s.ability === 'power');
  assert.deepEqual([power?.value, power?.source, h.part(1)?.reach], ['on', 'told', 'ok']);
  assert.equal(h.last().body.line, '“Desk lamp” did not answer.');
});

test('house.truth: a long blind is on its way for as long as it moves', async (t) => {
  const h = await chatHouse(t, (d) =>
    d.has(1, { name: 'Study blind', kind: 'blind', told: { cover: { position: 100, moving: false } } }),
  );
  h.driver.answers.set(prt(1), () => Promise.resolve('sent'));
  h.says('close the study blind');
  for (const position of [80, 50, 20]) {
    await h.clock.advance(25_000);
    h.driver.tells(1, 'cover', { position, moving: true });
  }
  await h.clock.advance(25_000);
  assert.match(h.last().body.line, /sent and not confirmed yet/);
  h.driver.tells(1, 'cover', { position: 0, moving: false });
  await h.clock.advance(1);
  assert.equal(h.last().body.line, '“Study blind”: closed.');
});

test('house.truth: of a blind that says nothing nobody says that it did not close', async (t) => {
  const h = await chatHouse(t, (d) =>
    d.has(1, { name: 'Study blind', kind: 'blind', told: { cover: { position: 100, moving: false } } }),
  );
  h.driver.answers.set(prt(1), NEVER);
  h.says('close the study blind');
  await h.clock.advance(30_000);
  assert.equal(h.last().body.line, '“Study blind” did not say that it is closed.');
});

test('house.truth: "Undo" sets back all that could be seen, and nothing lights up on the way', async (t) => {
  const red = { hue: 0, saturation: 100 };
  const h = await chatHouse(t, (d) =>
    d
      .has(1, light('Dark lamp', { power: 'off', level: 20, white: 2700 }))
      .has(2, light('Red lamp', { power: 'on', level: 30, colour: red })),
  );
  const undone = async (words: string): Promise<string[]> => {
    assert.equal(h.says(words), true, words);
    await h.clock.advance(10);
    const from = acts(h.driver).length;
    h.taps(h.last().id, { action: 'undo' });
    await h.clock.advance(10);
    assert.equal(h.last().body.line, 'Set back as it was.');
    return acts(h.driver).slice(from);
  };
  // It was off: off first, and the rest only in the dark.
  const back = await undone('set the dark lamp to 90%');
  assert.equal(back[0], 'act power "off"');
  assert.deepEqual(back.slice(1).toSorted(), ['act level 20 quiet', 'act white 2700 quiet']);
  // It was on: its colour and its level before its light.
  const lit = await undone('turn off the red lamp');
  assert.equal(lit.at(-1), 'act power "on"');
  assert.deepEqual(lit.slice(0, -1).toSorted(), [
    `act colour ${JSON.stringify(red)} quiet`,
    'act level 30 quiet',
  ]);
});

test('house.truth: a crash in the middle of an act leaves a card that says what is not known, without "Undo"', async (t) => {
  const h = await chatHouse(t, (d) => d.has(1, light('Desk lamp')).has(2, light('Shelf lamp')));
  h.driver.answers.set(prt(2), NEVER);
  h.says('turn off the desk lamp and the shelf lamp');
  await h.clock.advance(10);
  const { id, body } = h.last();
  assert.match(body.line, /“Shelf lamp”: off, sent and not confirmed yet/);
  // Another daemon on the same store, as after a crash.
  const again = h.make();
  await again.begin();
  const mended = h.cards().find((c) => c.id === id)?.body;
  assert.match(mended?.line ?? '', /^“Desk lamp”: off\. .*“Shelf lamp”/);
  assert.doesNotMatch(mended?.line ?? '', /not confirmed yet/);
  assert.equal(mended?.undo, undefined);
  await again.end();
});

test('house.truth: a sentence works in every space of his, and its card belongs there', async (t) => {
  const h = await chatHouse(t, (d) => d.has(1, light('Desk lamp')));
  const work = `thr_${'0'.repeat(25)}7`;
  h.opens(work, 'work');
  const at = h.wrote('turn off the desk lamp', undefined, work);
  assert.equal(h.says('turn off the desk lamp', { at, space: 'work' }), true);
  await h.clock.advance(10);
  assert.deepEqual([h.last().body.line, h.last().labels.spaces], ['“Desk lamp”: off.', ['work']]);
});

test('house.truth: a sentence that waited for more than two minutes is asked about first', async (t) => {
  const h = await chatHouse(t, (d) => d.has(1, light('Desk lamp')).has(2, light('Shelf lamp')));
  const wrote = async (words: string, waitMs: number): Promise<boolean> => {
    const at = h.wrote(words);
    await h.clock.advance(waitMs);
    return h.says(words, { at });
  };
  assert.equal(await wrote('turn off the desk lamp', 119_000), true);
  await h.clock.advance(10);
  assert.equal(acts(h.driver).length, 1);
  assert.equal(await wrote('turn off the shelf lamp and dim the desk lamp to 10', 6 * 3_600_000), true);
  await h.clock.advance(10);
  assert.equal(acts(h.driver).length, 1, 'nothing is done');
  const { id, body } = h.last();
  assert.match(body.line, /Still do it\?$/);
  assert.equal(body.ask?.steps?.length, 2);
  h.taps(id, { action: 'do' });
  await h.clock.advance(10);
  assert.deepEqual(acts(h.driver).slice(1), ['act power "off"', 'act level 10']);
});

test('house.truth: the words for one and for many read like sentences', async (t) => {
  const h = await chatHouse(t, (d) => {
    d.has(1, { name: 'Coffee corner', kind: 'plug', told: { power: 'off' } });
    d.has(2, { name: 'Radio', kind: 'plug', told: { power: 'off' } });
    d.has(3, { name: 'Study blind', kind: 'blind', told: { cover: { position: 0, moving: false } } });
    for (let n = 4; n < 13; n++) d.has(n, light(`Lamp ${'abcdefghi'[n - 4]}`, { power: 'off', level: 5 }));
  });
  const asked = async (parts: number[], ability: string, value: unknown): Promise<string> => {
    await h.calls('act', { parts: parts.map(prt), ability, value }, { said: 'I am home', reads: 'web' });
    return h.last().body.line;
  };
  assert.equal(await asked([1], 'power', 'on'), 'Turn on “Coffee corner”?');
  assert.equal(await asked([1, 2], 'power', 'on'), 'Turn on “Coffee corner” and “Radio”?');
  assert.equal(await asked([4, 5, 6, 7], 'power', 'on'), 'Turn on 4 lights?');
  assert.equal(await asked([1, 2, 4, 5], 'power', 'on'), 'Turn on 4 things?');
  assert.equal(await asked([4], 'level', 40), 'Set “Lamp a” to 40%?');
  assert.equal(await asked([4, 5, 6, 7], 'level', 40), 'Set 4 lights to 40%?');
  assert.equal(await asked([3], 'cover', 100), 'Open “Study blind”?');

  const line = async (words: string): Promise<string> => {
    assert.equal(h.says(words), true, words);
    await h.clock.advance(10);
    return h.last().body.line;
  };
  assert.equal(await line('turn on the radio'), '“Radio”: on.');
  assert.equal(await line('set lamp a to 40%'), '“Lamp a”: 40%.');
  assert.equal(await line('open the study blind'), '“Study blind”: open.');
  h.driver.tells(1, 'power', 'on');
  await h.clock.advance(1);
  h.driver.answers.set(prt(1), () => Promise.resolve('no_answer'));
  h.driver.answers.set(prt(2), () => Promise.resolve('no_answer'));
  assert.equal(await line('turn off all the plugs'), '“Coffee corner” and “Radio” did not answer.');
});

test('house.truth: a card says which text from outside led a bot to it', async (t) => {
  const h = await chatHouse(t, (d) => d.has(1, light('Desk lamp')));
  const off = { parts: [prt(1)], ability: 'power', value: 'off' };
  await h.calls('act', off, { said: 'read that page' });
  assert.equal(h.last().body.taintSource, undefined);
  await h.calls('act', off, { said: 'read that page', reads: 'web.fetch' });
  const { id, body, labels } = h.last();
  assert.match(body.taintSource ?? '', /web\.fetch/);
  assert.equal(labels.untrusted, true);
  // It stays there when he has said yes to it.
  h.taps(id, { action: 'do' });
  await h.clock.advance(10);
  assert.match(h.last().body.taintSource ?? '', /web\.fetch/);
});

test('house.truth: what he says a plug runs decides, and in doubt it needs a signature (R-476)', async (t) => {
  const plugs = ['Corner', 'Shelf', 'Sill', 'Bench', 'Bed', 'Hall', 'Desk', 'Attic'];
  const h = await chatHouse(t, (d) =>
    plugs.forEach((name, i) => d.has(i + 1, { name, kind: 'plug', told: { power: 'off' } })),
  );
  const runs = ['the fish tank light', 'a space heater', 'iron', 'the pump', 'my cpap', 'the big thing'];
  const classes: unknown[] = [];
  for (const [i, what] of runs.entries()) {
    const { json } = await h.calls(
      'runs',
      { part: prt(i + 1), runs: what },
      { said: `that plug runs ${what}` },
    );
    classes.push([h.part(i + 1)?.class, typeof json['tell']]);
  }
  const guarded = ['guarded', 'string'];
  assert.deepEqual(classes, [['open', 'undefined'], guarded, guarded, guarded, guarded, guarded]);
  assert.equal(h.says('turn on the shelf plug'), true);
  assert.equal(h.last().body.ask?.kind, 'sign');
  const shelf = { parts: [prt(2)], ability: 'power', value: 'on' };
  assert.equal((await h.calls('act', shelf, { said: 'turn on shelf' })).json['asked'], true);
  assert.equal(h.last().body.ask?.kind, 'sign');
  // His words, not those of a page.
  await assert.rejects(
    h.calls('runs', { part: prt(7), runs: 'a radio' }, { said: 'what is there?' }),
    codeIs('policy_blocked'),
  );
  assert.deepEqual(acts(h.driver), []);
  assert.equal(h.part(7)?.device, dev(7));
});

test('house.scene: "Save this as a scene called ..." keeps what is there, by a sentence and by the tool, and its name brings it back', async (t) => {
  const h = await chatHouse(t, (d) =>
    d
      .has(1, light('Desk lamp', { power: 'on', level: 30, white: 2700 }))
      .has(2, light('Shelf lamp', { power: 'off', level: 80 }))
      .has(3, { name: 'Study blind', kind: 'blind', told: { cover: { position: 100, moving: false } } })
      .has(4, { name: 'Oven', kind: 'cooker', told: { power: 'on' } })
      .has(5, { name: 'Front door', kind: 'lock', told: { lock: 'locked' } }),
  );
  assert.equal(h.says('save this as a scene called cosy evening'), true);
  assert.equal(
    h.last().body.line,
    'Saved: cosy evening, with “Desk lamp”, “Shelf lamp” and “Study blind” as they are now.',
  );
  assert.deepEqual(acts(h.driver), []);
  for (const words of ['turn off the desk lamp', 'turn on the shelf lamp', 'close the study blind'])
    assert.equal(h.says(words), true, words);
  await h.clock.advance(10);
  const from = acts(h.driver).length;
  assert.equal(h.says('cosy evening'), true);
  await h.clock.advance(10);
  assert.equal(h.last().body.line, 'cosy evening: done.');
  const mine = acts(h.driver).slice(from);
  assert.deepEqual(mine.toSorted(), [
    'act cover 100',
    'act level 30',
    'act power "off"',
    'act power "on"',
    'act white 2700',
  ]);

  // By the tool, with some of them, in his words and over the one before.
  const { json } = await h.calls(
    'save',
    { name: 'Cosy evening', parts: [prt(1)] },
    { said: 'make cosy evening only the desk lamp' },
  );
  assert.equal(json['tell'], 'Saved anew: Cosy evening, with “Desk lamp” as it is now.');
  assert.deepEqual(
    h.view().groups.map((g) => [g.kind, g.members.map((m) => m.part)]),
    [['scene', [prt(1)]]],
  );
  await assert.rejects(h.calls('save', { name: 'Party' }, { said: 'hm' }), codeIs('policy_blocked'));
  await assert.rejects(
    h.calls('save', { name: 'Desk lamp' }, { said: 'save it as desk lamp' }),
    codeIs('conflict'),
  );
});

test('house.truth: a garage door is shown, and closing it is not offered (R-476)', async (t) => {
  const h = await chatHouse(t, (d) =>
    d.has(1, {
      ...{ name: 'Garage door', kind: 'garage', told: { cover: { position: 100, moving: false } } },
      limits: { tellsOnly: ['cover'] },
    }),
  );
  assert.deepEqual(h.part(1)?.limits, { tellsOnly: ['cover'] });
  assert.equal(h.says('close the garage door'), false);
  await assert.rejects(
    h.calls('act', { parts: [prt(1)], ability: 'cover', value: 0 }, { said: 'close the garage door' }),
    (e: Error) => /garage/.test(e.message) && !/open it/.test(e.message),
  );
  assert.deepEqual(acts(h.driver), []);
});

test('house.scene: "Undo" gives a lamp that was on its old light back, and is not there when nothing changed', async (t) => {
  const h = await chatHouse(t, (d) => d.has(1, light('Desk lamp', { power: 'on', level: 80 })));
  h.scene('Evening', [
    {
      part: prt(1),
      set: [
        { ability: 'level', value: 30 },
        { ability: 'power', value: 'on' },
      ],
    },
  ]);
  const is = () => Object.fromEntries((h.part(1)?.state ?? []).map((s) => [s.ability, s.value]));
  assert.equal(h.says('evening'), true);
  await h.clock.advance(10);
  assert.deepEqual(is(), { power: 'on', level: 30 });
  const { id, body } = h.last();
  assert.deepEqual(body.undo?.before.map((b) => [b.ability, b.value]).sort(), [
    ['level', 80],
    ['power', 'on'],
  ]);
  h.taps(id, { action: 'undo' });
  await h.clock.advance(10);
  assert.deepEqual(is(), { power: 'on', level: 80 });

  h.says('evening');
  await h.clock.advance(10);
  h.says('evening');
  await h.clock.advance(10);
  assert.deepEqual([is(), h.last().body.undo], [{ power: 'on', level: 30 }, undefined]);
});
