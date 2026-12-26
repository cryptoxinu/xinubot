import assert from 'node:assert/strict';
import { test } from 'node:test';
import { join } from '../../src/shipped/join.ts';
import { turnOf } from '../../src/shipped/turn.ts';

const SOUL = 'Travel finds the way.\nTrains first.\nPlanes last.\nIt names one offer.\n';
const NEWER = SOUL.replace('one offer', 'three offers');

test('shipped.join: what only we changed comes in, and what the owner changed stays', () => {
  const of = (given: string | null, now: string | null, ships: string | null) =>
    join('SOUL.md', { given, now, ships });
  assert.deepEqual(of(SOUL, SOUL, NEWER), { text: NEWER });
  assert.deepEqual(of(SOUL, `${SOUL}Mine.\n`, SOUL), {}, 'nothing of ours is new');
  assert.deepEqual(of(SOUL, NEWER, NEWER), {}, 'it stands there already');
  assert.deepEqual(of(SOUL, SOUL.replace('Trains', 'Boats'), NEWER), {
    text: NEWER.replace('Trains', 'Boats'),
  });
  assert.deepEqual(of(SOUL, SOUL.replace('one offer', 'no offer'), NEWER), { offer: NEWER });
});

test('shipped.join: a file comes, goes and stays away', () => {
  const of = (given: string | null, now: string | null, ships: string | null) =>
    join('skills/packing/SKILL.md', { given, now, ships });
  assert.deepEqual(of(null, null, 'new\n'), { text: 'new\n' });
  assert.deepEqual(of(null, 'theirs\n', 'new\n'), { offer: 'new\n' });
  assert.deepEqual(of('old\n', null, 'new\n'), {}, 'what the owner has taken out does not come back');
  assert.deepEqual(of('old\n', 'old\n', null), { text: null });
  assert.deepEqual(of('old\n', 'theirs\n', null), {}, 'what the owner has made theirs does not go');
});

test('shipped.join: a skill that ships no more goes only as we gave it, also when the owner took one file out', () => {
  const given = new Map([
    ['skills/packing/SKILL.md', 'Shoes first.\n'],
    ['skills/packing/list.md', 'Shoes, socks.\n'],
  ]);
  const goes = (now: Map<string, string>): string[] => [
    ...turnOf({ given, now, ships: new Map(), signed: new Set(), check: () => undefined }).writes.keys(),
  ];
  assert.deepEqual(goes(new Map(given)), [...given.keys()]);
  assert.deepEqual(goes(new Map([...given].slice(0, 1))), []);
});

test('shipped.join: of BOT.yaml only what we say of the bot, field by field, and no right', () => {
  const bot = (role: string, more = ''): string =>
    `# mine\nname: Rio\nrole: ${role}\nmode: ask\nallow: [files]\n${more}`;
  const of = (given: string, now: string, ships: string) => join('BOT.yaml', { given, now, ships });
  const wider = bot('Plans trips').replace('mode: ask', 'mode: auto').replace('[files]', '[files, shell]');
  assert.deepEqual(of(bot('Plans trips'), bot('Plans trips'), wider), {}, 'a right came in by itself');
  assert.deepEqual(of(bot('Plans trips'), bot('Plans trips', 'look: green\n'), bot('Plans journeys')), {
    text: bot('Plans journeys', 'look: green\n').replace('allow: [files]', 'allow: [ files ]'),
  });
  const { text, offer } = of(
    bot('Plans trips', 'attention: {quiet: low}\n'),
    bot('Books boats', 'attention: {quiet: low}\n'),
    bot('Plans journeys', 'attention: {quiet: high}\n'),
  );
  assert.match(text ?? '', /role: Books boats\n[^]*quiet: high/, 'the field that nobody touched is new');
  assert.match(offer ?? '', /role: Plans journeys\n[^]*quiet: high/);
});

test('shipped.join: an offer has what the owner changed in other places', () => {
  const now = `Mine.\n${SOUL.replace('Trains', 'Boats').replace('one offer', 'no offer')}`;
  assert.deepEqual(join('SOUL.md', { given: SOUL, now, ships: NEWER }), {
    offer: `Mine.\n${NEWER.replace('Trains', 'Boats')}`,
  });
});

test('shipped.join: an automation goes key by key, whatever the order of its keys', () => {
  const text = (v: object): string => `${JSON.stringify(v, null, 2)}\n`;
  const given = { budget: { perDayMicro: 3, perRunMicro: 1 }, prompt: 'Look.', trigger: { at: '07:00' } };
  const of = (now: object, ships: object) =>
    join('automations/morning/automation.json', { given: text(given), now: text(now), ships: text(ships) });
  const { prompt, budget } = given;
  const later = { trigger: { at: '08:30' }, prompt, budget };
  assert.deepEqual(of(later, given), {}, 'nothing of ours is new');
  assert.deepEqual(of(later, { ...given, prompt: 'Look twice.' }), {
    text: text({ ...later, prompt: 'Look twice.' }),
  });
  assert.deepEqual(of(later, { ...given, prompt: 'Look twice.', trigger: { at: '06:00' } }), {
    text: text({ ...later, prompt: 'Look twice.' }),
    offer: text({ trigger: { at: '06:00' }, prompt: 'Look twice.', budget }),
  });
  assert.deepEqual(
    join('automations/morning/automation.json', { given: text(given), now: '{', ships: text(later) }),
    { offer: text(later) },
  );
});
