import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import type { HouseFrame, HouseLookAnswer, HousePart, JsonObject } from '@xinu/proto';
import { FakeHass } from '../../../fakes/house/index.ts';
import { dataDir } from '../../src/store/datadir.ts';
import { finds, says, uses } from '../kept/talk.ts';
import { imagesIn } from '../pictures/support/whole.ts';
import { aJpeg } from '../support/a-jpeg.ts';
import { automationApp } from '../support/automation-app.ts';
import { WHY, automation } from '../support/automations.ts';
import { app } from '../support/connections-journey.ts';
import { until } from '../support/model-lab.ts';
import { type Turn, nothingToKeep } from '../support/scripted-provider/script.ts';
import { cards } from '../support/two-models.ts';
import { nearHere } from './support/near-here.ts';
import { now, withHouse } from './support/with-daemon.ts';

// The cameras of a Home Assistant at home, through the whole daemon (R-726): the owner's look, a bot's, and what is kept.

const TOKEN = 'canary-token-5d20c1';
const TAKEN = 'canary-taken-by-the-yard';
const SEEN = 'A brown parcel lies before the gate.';

async function lab(t: TestContext) {
  const turns: Turn[] = [];
  const orders: string[] = [];
  const script = (seen: Parameters<typeof nothingToKeep>[0]): Turn => {
    const text = seen.blocks.map((b) => b.text ?? '').join('\n');
    const id = /id: (\S+) \(new\)/.exec(text)?.[1];
    if (id !== undefined && text.includes('<act>') && text.includes('"operation":"look"')) {
      orders.push(text);
      const keep = text.includes('"keep":true');
      const yes = text.includes('"routine":true')
        ? text.includes('Check the camera for a parcel.')
        : !keep || text.includes('Keep a photo from the yard camera');
      return says(
        JSON.stringify({
          ordered: yes ? 'yes' : 'no',
          time: 'now',
          is_set: false,
          message: id,
          receivers: [],
          agrees_to_bot: false,
        }),
      );
    }
    return nothingToKeep(seen) ?? turns.shift() ?? says('Done.');
  };
  const { d, home } = await withHouse(t, script, nearHere(), { sees: true });
  const thread = await d.thread();
  const ha = new FakeHass();
  t.after(ha.off);
  ha.tokens.add(TOKEN);
  ha.has('camera.yard', 'idle', { friendly_name: 'Yard' });
  const picture = aJpeg(TAKEN);
  ha.stills.set('camera.yard', picture.bytes);

  home.others.add(await ha.on());
  await d.host.port('house').find();
  const candidate = 'home_assistant:Home';
  await until('it is heard', () => now(d).candidates.some((c) => c.key === candidate));
  await d.phone.call('POST', '/house/pair', { clientOpId: randomUUID(), proof: {}, candidate });
  const accounts = app(d.phone);
  const hers = async () => (await accounts.list()).accounts.find((a) => a.service === 'house_maker.hass');
  let account = await hers();
  for (; account === undefined; account = await hers()) await d.waited(0);
  await accounts.enter(account.id, 'key', TOKEN);
  assert.equal((await accounts.check(account.id))['status'], 'connected');
  await until('its camera is in the house', () => now(d).parts.length === 1);
  const yard = (): HousePart => now(d).parts[0] ?? assert.fail('there is no camera');
  await d.phone.change('PATCH', `/house/parts/${yard().id}`, { name: 'Yard' });

  /** The tool results that the model was shown last. */
  const told = (): string => JSON.stringify(d.server.calls().at(-1));
  return {
    ...{ d, ha, thread, turns, picture, yard, told, orders },
    signs: (kind: 'house_camera' | 'house_camera_sound', on: boolean) =>
      d.phone.change('POST', `/house/parts/${yard().id}/camera`, {
        authority: d.phone.own({ kind, part: yard().id, name: 'Yard', on }) as unknown as JsonObject,
      }),
    asks: async (words: string, ...played: Turn[]): Promise<void> => {
      turns.splice(0, turns.length, ...played);
      assert.equal(await d.ask(thread, words), 'succeeded', d.lines.slice(-8).join(''));
      assert.deepEqual(turns, [], `all of it was asked: ${told().slice(-900)}`);
    },
    looks: (more: JsonObject = {}): Turn => finds('house', 'look', { part: yard().id, ...more }),
    /** Whatever this daemon has written, in its folder and in its log. */
    written: (): string =>
      [
        ...readdirSync(d.root, { recursive: true, withFileTypes: true })
          .filter((f) => f.isFile())
          .map((f) => readFileSync(join(f.parentPath, f.name), 'latin1')),
        ...d.lines,
      ].join('\n'),
  };
}
type Lab = Awaited<ReturnType<typeof lab>>;
/** No piece of the picture, as it is or as text, and nothing of who took it. */
const isNowhere = ({ written, picture: { bare } }: Lab): void => {
  const all = written();
  const piece = bare.subarray(900, 930);
  for (const mark of [
    piece.toString('latin1'),
    piece.toString('hex'),
    bare.toString('base64').slice(1_200, 1_240),
    TAKEN,
    TOKEN,
  ])
    assert.equal(all.includes(mark), false);
};

test('daemon.house_stills: a bot sees through a camera once the owner has switched it on, and nothing of the picture stays', async (t) => {
  const l = await lab(t);
  const { d, ha, picture, asks, looks } = l;
  assert.deepEqual(l.yard().look, { rev: 0, picture: false, sound: false, silent: true });
  await asks('What does the yard camera show?', looks(), says('It is off.'));
  assert.match(l.told(), /is off, and nobody has looked/);
  assert.deepEqual(ha.looks, []);

  await l.signs('house_camera', true);
  await asks('And now?', looks({ question: 'Is there a parcel?' }), says(SEEN), says('A parcel is there.'));
  assert.deepEqual(ha.looks, ['camera.yard']);
  assert.ok(l.told().includes(SEEN), 'the bot is told what the model saw');
  assert.deepEqual(
    d.script.seen.flatMap(imagesIn),
    [picture.bare.toString('base64')],
    'one request has it, without what the camera wrote beside it',
  );
  assert.deepEqual(d.rows("SELECT kind FROM cards WHERE kind IN ('approval', 'file')"), []);
  isNowhere(l);

  // One that shows nothing just now takes nothing from the account.
  ha.stills.clear();
  await asks('Look at the yard camera again', looks(), says('It shows nothing.'));
  assert.match(l.told(), /the camera gave no picture/);
  assert.equal((await app(d.phone).list()).accounts[0]?.words, 'working');

  await l.signs('house_camera', false);
  const { length } = ha.looks;
  await asks('Once more', looks(), says('It is off.'));
  assert.equal(ha.looks.length, length);
});

test('daemon.house_stills_keep: a picture is in the chat when the owner has asked for it, and only then', async (t) => {
  const l = await lab(t);
  const { d, picture, asks, looks } = l;
  await l.signs('house_camera', true);
  await asks('What does the yard camera show?', looks({ keep: true }), says('I did not look.'));
  assert.match(l.told(), /has not said that the picture is to be kept/);
  assert.deepEqual(cards(d, 'file'), []);
  await asks("Look at the yard camera, but don't save a picture", looks({ keep: true }), says('No photo.'));
  assert.deepEqual(l.ha.looks, []);
  assert.deepEqual(cards(d, 'file'), []);
  await asks('Keep a photo from the yard camera', looks({ keep: true }), says(SEEN), says('It is here.'));
  const [file, ...more] = cards(d, 'file');
  const blob = file?.body['blob'];
  assert.ok(typeof blob === 'string');
  assert.deepEqual([file?.body['name'], more], ['Yard.jpg', []]);
  assert.deepEqual(
    readFileSync(join(dataDir(d.root).blobs, blob)),
    picture.bare,
    'and it does not say who took it',
  );
});

test('daemon.house_stills_routine: a routine can ask for the only camera without its full name', async (t) => {
  const l = await lab(t);
  const { d, ha, turns, looks } = l;
  await l.signs('house_camera', true);
  await d.host.need('scheduler');
  const routines = automationApp(d.phone);
  const runs = async (slug: string, prompt: string, ...played: Turn[]): Promise<string> => {
    turns.splice(0, turns.length, ...played);
    const at = d.host.clock.now() + 5_000;
    await routines.on(
      automation({
        slug,
        name: 'Look through the Yard camera and keep a photo',
        prompt,
        why: WHY,
        tools: ['house'],
        trigger: { kind: 'once', at },
      }),
    );
    await d.waited(5_000);
    const run = () => d.rows('SELECT id FROM runs WHERE automation = ?', slug)[0]?.['id'];
    await until(`${slug} has a run`, () => run() !== undefined);
    const state = await d.settled(String(run()));
    assert.deepEqual(turns, [], l.told().slice(-900));
    return state;
  };
  // A routine that sends no card has nothing for the owner to read.
  const news = await runs('news', 'Tell me what is new.', looks(), says('I did not look.'));
  assert.equal(news, 'nothing_to_do', d.lines.slice(-12).join(''));
  assert.match(l.told(), /the task of this routine names no camera/);
  assert.deepEqual(ha.looks, []);
  assert.deepEqual(cards(d, 'text'), []);
  const other = await runs('garden', 'Look at the Garden camera.', looks(), says('No look.'));
  assert.equal(other, 'nothing_to_do');
  assert.deepEqual(ha.looks, []);
  const parcels = await runs(
    'parcels',
    'Check the camera for a parcel.',
    looks(),
    says(SEEN),
    uses('send_card', { op: 'text', markdown: SEEN }),
    says('Done.'),
  );
  assert.equal(parcels, 'succeeded', d.lines.slice(-12).join(''));
  assert.equal(l.orders.length, 3);
  assert.match(l.orders[2] ?? '', /Check the camera for a parcel/);
  assert.doesNotMatch(l.orders.join(' '), /This work began|keep a photo/);
  assert.deepEqual(ha.looks, ['camera.yard']);
  assert.deepEqual(d.script.seen.flatMap(imagesIn), [l.picture.bare.toString('base64')]);
  assert.deepEqual(
    cards(d, 'text').map((c) => c.body['markdown']),
    [SEEN],
  );
  isNowhere(l);
});

test('daemon.house_stills_owner: the owner sees one still after the other, without sound, until the picture is switched off', async (t) => {
  const l = await lab(t);
  const { d, ha, picture, yard } = l;
  await l.signs('house_camera', true);
  await assert.rejects(l.signs('house_camera_sound', true), /house_refused/);
  const screen = () =>
    d.phone.frames('ping').findLast(({ frame }) => typeof frame['lookScreen'] === 'string')?.frame[
      'lookScreen'
    ];
  await d.phone.sync();
  await d.phone.connect();
  d.phone.presence('active');
  await until('the app is in front', () => screen() !== undefined);
  const { id } = (await d.phone.call('POST', '/house/look', {
    ...{ requestId: randomUUID(), part: yard().id, partRev: yard().look?.rev ?? 0, view: 'view_1' },
    ...{ at: d.host.clock.now(), lookScreen: screen() ?? null },
  })) as unknown as HouseLookAnswer;
  assert.ok(id !== undefined);
  const frames = (): HouseFrame[] =>
    d.phone.frames('house.frame').map((f) => f.frame['payload'] as unknown as HouseFrame);
  await until('the first picture is there', () => frames().length > 0);
  await d.phone.call('POST', `/house/look/${id}/open`);
  await until('the next one is there', () => frames().length > 1);
  assert.deepEqual(
    frames()
      .slice(0, 2)
      .map((f) => [f.look, f.n, f.picture]),
    [1, 2].map((n) => [id, n, picture.bare.toString('base64')]),
  );
  await l.signs('house_camera', false);
  await until('it is over', () => frames().at(-1)?.over !== undefined);
  assert.equal(frames().at(-1)?.over, 'changed');
  assert.ok(ha.looks.length >= 2);
  isNowhere(l);
});
