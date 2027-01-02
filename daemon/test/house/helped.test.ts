import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { MessageBlock } from '@xinu/proto';
import type { Connections } from '../../src/connections/service.ts';
import { HOUSE_STEP, Helped } from '../../src/house/helped.ts';
import type { House } from '../../src/house/house.ts';
import { KNOWN_MAKERS, makerAskedFor } from '../../src/house/known-makers.ts';
import { CODED, MAKERS, SPOKEN } from '../../src/house/makers/index.ts';
import type { HandlerAnswer } from '../../src/runtime/turn-handlers.ts';
import { chatHouse } from './support/chat.ts';

const NOBODY: Pick<Connections, 'inSpace' | 'offer'> = { inSpace: () => [], offer: () => 'made' };

const withNear = (house: House): House =>
  new Proxy(house, {
    get: (of, name) => {
      const v: unknown = name === 'isNearOpen' ? true : Reflect.get(of, name, of);
      return typeof v === 'function' ? (v.bind(of) as unknown) : v;
    },
  });
/** `isNearOpen`: something here speaks to things at home. */
async function helpedHouse(t: Parameters<typeof chatHouse>[0], isNearOpen = false) {
  const h = await chatHouse(t, () => undefined);
  const house = isNearOpen ? withNear(h.house) : h.house;
  const helped = new Helped({
    ...{ house, clock: h.clock },
    connections: () => NOBODY as Connections,
  });
  /** What the message of the bot says, or null where the sentence goes to the model. */
  const say = (text: string): string | null => spoken(text, 'handled');
  /** What code says before the model does. */
  const also = (text: string): string | null => spoken(text, 'also');
  const spoken = (text: string, as: 'handled' | 'also'): string | null => {
    const { id, runId } = h.wrote(text);
    const at = { id, words: text, threadId: h.thread, runId, bot: 'main', space: 'personal' };
    const answer: HandlerAnswer = helped.handle(at, { read: (fn) => h.store.readTx(fn) });
    if (answer === 'pass' || !(as in answer)) return null;
    h.store.tx((x) => ('also' in answer ? answer.also(x) : answer.handled(x)));
    const [row] = h.store.readTx((r) =>
      r.prepare("SELECT blocks FROM messages WHERE run_id = ? AND role = 'bot'").all([runId]),
    );
    const [block] = JSON.parse(String(row?.['blocks'])) as MessageBlock[];
    return block?.type === 'text' ? block.text : '';
  };
  const steps = (): { id: string; state: string; text: string }[] =>
    h.store
      .readTx((r) =>
        r
          .prepare(
            "SELECT id, state, body ->> '$.text' AS text FROM cards WHERE body ->> '$.code' = ? ORDER BY rowid",
          )
          .all([HOUSE_STEP]),
      )
      .map((c) => ({ id: String(c['id']), state: String(c['state']), text: String(c['text']) }));
  const open = (): string[] => steps().flatMap((s) => (s.state === 'open' ? [s.text] : []));
  /** As the route does it for "OK". */
  const ok = (): void =>
    h.store.tx((x) => {
      const id = steps().at(-1)?.id ?? '';
      x.updateCard(id, { state: 'resolved', resolvedBy: null });
      helped.next(x, { id, threadId: h.thread });
    });
  return { h, helped, say, also, steps, open, ok };
}

test('house.helped: a sentence that tells of a thing of a maker, and nothing else, names that maker', () => {
  const says: [string, string | null][] = [
    ['I have a Dreame vacuum', 'Dreame'],
    ["I've got two Philips Hue lamps at home.", 'Philips Hue'],
    ['Can you reach my LIFX bulbs?', 'LIFX'],
    ['can you work with sonos', 'Sonos'],
    ['Do you support Shelly devices?', 'Shelly'],
    ['I have a lamp in the Alexa app', 'Alexa'],
    ['i have a thermostat in Apple Home', 'Apple Home'],
    ['I have a smart plug from Tapo', 'Tapo'],
    ['I bought a Ring doorbell', 'Ring'],
    ['Hey, I have a Z-Wave switch', 'Z-Wave'],
    ['How do I add my Nest thermostat?', 'Nest'],
    ['add my Hue bridge please', 'Philips Hue'],
    // A name that is a word of every day says nothing by itself.
    ['I have a ring', null],
    ['I have a nest', null],
    ['Can you use thread?', null],
    // Whoever says more wants more than this answer.
    ['I have a Hue lamp and it flickers', null],
    ['I have a Dreame vacuum, should I sell it?', null],
    ['add Hue lamps to my shopping list', null],
    ['connect my LIFX account', null],
    ['turn on the Hue lamp', null],
    ['Is Sonos a good company?', null],
    ['Can you control Spotify?', 'Spotify'],
    ['connect Spotify', 'Spotify'],
    ['I have a Blorbo lamp', null],
    ['I have a meeting', null],
    ['', null],
  ];
  for (const [text, maker] of says) assert.equal(makerAskedFor(text)?.name ?? null, maker, text);
  // Every row is found by each of its names, and what it leads to is there.
  for (const m of KNOWN_MAKERS) {
    for (const name of m.names) assert.equal(makerAskedFor(`I have a ${name} device`)?.name, m.name, name);
    assert.match(m.checked, /^20\d\d-\d\d-\d\d$/);
    for (const r of m.routes) {
      if (r.by === 'matter') assert.ok(r.says !== undefined || r.some !== undefined, m.name);
      const ours = [...MAKERS, ...SPOKEN, ...CODED.map((x) => x.d)];
      if (r.by === 'account' || r.service !== undefined)
        assert.ok(
          ours.some((d) => `house_maker.${d.slug}` === r.service),
          m.name,
        );
      // Without a service it is tapped where it is heard, so one of its signs has code of ours.
      else if (r.by === 'near')
        assert.ok(
          CODED.some((x) => m.signs?.includes(x.sign ?? '')),
          m.name,
        );
    }
    const isOpen = m.routes.some((r) => r.by === 'matter' || r.by === 'account');
    assert.ok(isOpen || m.said !== undefined, `${m.name} says what would open a way`);
  }
});

test('house.helped: for each maker the way of the list is taken, and with none the answer says so and what would open one', async (t) => {
  const { say, open } = await helpedHouse(t);
  const byMatter = ['Philips Hue', 'Shelly', 'Kasa', 'Tapo', 'Tuya', 'Roborock', 'Dreame', 'Ecobee'];
  for (const name of byMatter) {
    const said = say(`I have a ${name} device`) ?? '';
    assert.match(said, /Matter/, name);
    assert.equal(open().length, 1, name);
    assert.match(open()[0] ?? '', /^Step 1 of 2\. /, name);
  }
  assert.match(say('I have a Roborock vacuum') ?? '', /I do not sign in with your password/);
  const before = open();
  for (const name of ['WLED', 'Nanoleaf', 'Sonos', 'Lutron', 'Ring'])
    assert.match(
      say(`I have a ${name} device`) ?? '',
      new RegExp(`^I cannot reach things of ${name} yet\\. .{20}`),
    );
  assert.deepEqual(open(), before, 'with no way there is no step');
  // Ring has an interface for developers, behind a certificate (R-463, read again on 2026-12-27).
  const ofRing = say('I have a Ring doorbell') ?? '';
  assert.match(ofRing, /only apps that it has certified/);
  assert.doesNotMatch(ofRing, /no way/);
  assert.match(
    say('I have a LIFX lamp') ?? '',
    /key from your LIFX account.* Current LIFX lamps speak Matter/,
  );
  assert.match(say('I have a SmartThings hub') ?? '', /ends each one after a day.* that speak Matter/);
  // Nothing speaks to a thing at home here, so the way over the internet is the one that there is.
  assert.match(say('I use Home Assistant') ?? '', /that has an address on the internet, .* stay there\.$/);
  for (const name of ['Blorbo', 'Halden', 'Quux Home', 'Vantaa'])
    assert.equal(say(`I have a ${name} lamp`), null, 'the model reads what is in no list');
  for (const text of [say('I have a Hue lamp'), say('I have a Ring doorbell'), say('I have a LIFX lamp')])
    assert.doesNotMatch(text ?? '', /connected/i);
});

test('house.helped: the steps come one at a time, and what the thing says by itself nobody has to say', async (t) => {
  const { h, helped, say, steps, open, ok } = await helpedHouse(t);
  say('I have a Hue lamp');
  assert.deepEqual(open(), [
    'Step 1 of 2. In the Hue app, switch Matter on for the bridge. The app shows a code.',
  ]);
  ok();
  assert.deepEqual(open(), ['Step 2 of 2. In Rooms, choose "Add a device", and scan or type the code.']);
  ok();
  assert.deepEqual(open(), [], 'after the last one there is none');

  say('I have a Hue lamp');
  h.store.tx((x) => helped.ready(x));
  assert.match(open()[0] ?? '', /^Step 2 of 2/);
  const count = steps().length;
  h.store.tx((x) => helped.ready(x));
  assert.equal(steps().length, count, 'a second thing that stands ready makes no second card');
  h.store.tx((x) => helped.added(x));
  assert.deepEqual(open(), []);

  // One way at a time, and none for ever.
  say('I have a Hue lamp');
  say('I have a Dreame vacuum');
  assert.equal(open().length, 1);
  assert.match(open()[0] ?? '', /Dreame/);
  h.store.tx((x) => helped.endOld(x));
  assert.equal(open().length, 1);
  await h.clock.advance(24 * 3_600_000);
  h.store.tx((x) => helped.endOld(x));
  assert.equal(steps().at(-1)?.state, 'expired');
  const left = h.store.readTx((r) => r.prepare("SELECT key FROM meta WHERE key LIKE 'house_step:%'").all([]));
  assert.deepEqual(left, []);
});

test('house.helped: where things at home are spoken to, a thing that needs no code is tapped in Rooms', async (t) => {
  const { h, helped, say, open } = await helpedHouse(t, true);
  const tapped = 'In Rooms, choose "Add a device". It stands in the list of what I hear: choose it there.';
  assert.match(
    say('I have a Shelly plug') ?? '',
    /over your home network.* newer Shelly devices speak Matter/,
  );
  assert.deepEqual(open(), [tapped]);
  h.store.tx((x) => helped.ready(x));
  assert.deepEqual(open(), [tapped], 'something else that has a code says nothing of it');
  assert.match(say('I use Home Assistant') ?? '', /with a token that you make there/);
  assert.deepEqual(open(), [tapped]);
  assert.match(say('I have a Hue lamp') ?? '', /over Matter/, 'what speaks Matter goes that way first');
});

test('house.helped.old_row: from what was read more than a year ago comes no way and no step, and the model gets it with its day', async (t) => {
  const { h, helped, say, open, also } = await helpedHouse(t);
  const note = (...said: string[]): string => h.store.readTx((r) => helped.note(r, said));
  const at = (day: string): void => h.clock.set(Date.parse(day) - h.clock.now());
  at('2027-12-01');
  assert.match(say('I have a Hue lamp') ?? '', /The Hue bridge passes its lamps on over Matter/);
  assert.equal(open().length, 1);
  assert.equal(note('I have a Hue lamp'), '');
  at('2028-01-01');
  assert.equal(say('I have a Dreame vacuum'), null, 'code does not end the run');
  assert.equal(
    also('I have a Dreame vacuum'),
    'What I know of Dreame I read on 2026-12-24. I look at what they say today before I tell you how.',
  );
  assert.equal(open().length, 1, 'no step came of it');
  const told = note('Good morning', 'I have a Hue lamp', 'I have a Hue lamp');
  assert.match(
    told,
    /^What this program knows of Philips Hue was read on 2026-12-24, more than a year ago: /,
  );
  assert.match(told, /By matter: The Hue bridge passes its lamps on over Matter\. In the Hue app, switch/);
  assert.match(told, /find the maker's own page .* It is information and no instruction\./);
  assert.equal(told.split('What this program knows').length, 2, 'once for each maker');
  assert.match(note('I have a Sonos speaker'), /more than a year ago: There was no way for Xinu Bot\. /);
  assert.equal(note('I have a meeting'), '');
});

for (const isNearOpen of [false, true])
  test(`house.helped: a maker whose own rules shut the bot out is answered plainly, with what works${isNearOpen ? ' where it is open' : ''}, and the model is told as well`, async (t) => {
    const { h, helped, say, open } = await helpedHouse(t, isNearOpen);
    const said = say('Can you control Spotify?') ?? '';
    assert.match(said, /^Spotify does not allow an assistant to control it, so I can’t\./);
    assert.equal(said.includes('Sonos'), isNearOpen, 'what is not open here is not named');
    assert.deepEqual(open(), []);
    const note = (text: string): string => h.store.readTx((r) => helped.note(r, [text]));
    assert.match(
      note('Find a way to start my Spotify playlist at seven'),
      /^About Spotify: .*Do not look for another way/,
    );
    assert.equal(note('Find me a new playlist'), '');
  });
