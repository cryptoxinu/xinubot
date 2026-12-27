import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import type { XinuError } from '../../../src/errors.ts';
import type { HouseRule } from '../../../src/house/rules/types.ts';
import { MINUTE } from '../../support/scheduler-lab.ts';
import { codeIs } from '../../support/temp-store.ts';
import { chatHouse } from '../support/chat.ts';
import { prt } from '../support/fake-house.ts';
import { rulesLab } from '../support/rules-lab.ts';

// A rule that was asked for in a private talk is nobody else's to see, to change or to try (R-333, rule 34 of L07).

const [HALL, SENSOR] = [1, 2] as const;
const RULE: HouseRule = {
  when: { sensor: prt(SENSOR), what: 'motion', value: true },
  do: [{ part: prt(HALL), ability: 'power', value: 'on' }],
};
const NAME = 'Surprise party';

async function lab(t: TestContext) {
  const l = await rulesLab(t, (d) => {
    d.has(HALL, { name: 'Hall light', kind: 'light', told: { power: 'off', level: 80 } });
    d.has(SENSOR, { name: 'Hall sensor', kind: 'sensor', told: { sensor: { motion: false } } });
  });
  const mine = l.b.phone.deviceId;
  const other = l.enrolled('The other phone');
  const talk = l.privateTalk(mine);
  const as = (deviceId: string) => ({ ...l.b.context(), deviceId, kind: 'phone' }) as never;
  return {
    ...{ l, mine, other, talk },
    patch: (deviceId: string, slug: string, version: number, value = 40) =>
      l.b.route(
        'PATCH /house/rules/{bot}/{slug}',
        {
          params: { bot: 'primary', slug },
          body: {
            ...{ clientOpId: `op-${deviceId}-${version}-${value}`, version, field: 'do.0' },
            value: { ability: 'level', value },
          },
        },
        as(deviceId),
      ),
    tries: (deviceId: string, slug: string, version: number) =>
      l.b.route(
        'POST /house/rules/{bot}/{slug}/try',
        {
          params: { bot: 'primary', slug },
          body: { clientOpId: `op-try-${deviceId}-${version}`, version },
        },
        as(deviceId),
      ),
  };
}

test('house.rules.private: a rule of a private talk is named in that talk alone, and is “another rule” everywhere else', async (t) => {
  const { l, talk } = await lab(t);
  const slug = await l.on(NAME, RULE, undefined, talk);
  await l.tells(SENSOR, 'sensor', { motion: true });
  const why = 'why is the hall light on?';
  assert.match(l.asks(why, talk)?.line ?? '', /because “Surprise party” ran when Hall sensor sees motion\.$/);
  assert.match(l.asks(why)?.line ?? '', /went on at \d\d:\d\d because another rule ran\.$/);
  const occurrence = l.lab.all(slug)[0]?.id ?? '';
  assert.equal(
    l.b.read((r) => l.b.port('houseRules').ranBy(r, occurrence, 'space')),
    'hidden',
  );

  const second: HouseRule = { ...RULE, when: { state: prt(HALL), ability: 'power', is: 'off' } };
  const shared = l.wishes('Always on', second).shown;
  assert.deepEqual(shared.overlaps, ['This also sets Hall light, which another rule sets, too.']);
  assert.equal(JSON.stringify(shared).includes('Surprise'), false);
  const own = l.wishes('Always on here', second, undefined, talk).shown;
  assert.ok(own.overlaps.some((x) => x.includes('Surprise party sets when Hall sensor sees motion')));
});

test('house.rules.private: a wish with the name of a private rule is a rule of its own, and its card shows nothing of that one', async (t) => {
  const { l, talk } = await lab(t);
  const slug = await l.on(NAME, RULE, undefined, talk);
  const second = l.wishes(NAME, { ...RULE, do: [{ part: prt(HALL), ability: 'power', value: 'off' }] });
  assert.notEqual(second.slug, slug);
  assert.doesNotMatch(l.b.proposals('automation').at(-1)?.diff ?? '', /^-/m);
  assert.equal(l.wishes(NAME, RULE, undefined, talk).slug, slug, 'in its own talk it is made anew');
});

test('house.rules.private: another device cannot change it, try it or hear that it is held', async (t) => {
  const { l, talk, mine, other, patch, tries } = await lab(t);
  const slug = await l.on(NAME, RULE, undefined, talk);
  await assert.rejects(patch(other, slug, 1), codeIs('not_found'));
  await assert.rejects(tries(other, slug, 1), codeIs('not_found'));
  await l.passes(2_000, 500);
  assert.deepEqual([l.acts(), l.b.proposals('automation')], [[], []]);

  await l.moves('elsewhere');
  await l.passes(MINUTE, 10_000);
  const held = (device?: string) => l.b.read((r) => l.b.port('house').view(r, device)).held?.rules;
  assert.deepEqual([held(mine), held(other), held()], [1, undefined, undefined]);
  await l.moves('home');
  await l.passes(MINUTE, 10_000);

  await tries(mine, slug, 1);
  await l.passes(2_000, 500);
  assert.deepEqual(l.acts(), ['act power "on"']);
});

test('house.rules.private: of a shared rule another device changes and tries what it sees, and not what waits in a private talk', async (t) => {
  const { l, talk, other, tries } = await lab(t);
  const slug = await l.on('Hall', RULE);
  const off: HouseRule = { ...RULE, do: [{ part: prt(HALL), ability: 'power', value: 'off' }] };
  assert.equal(l.wishes('Hall', off, undefined, talk).slug, slug);
  assert.deepEqual([l.lab.stored(slug).version, l.lab.stored(slug).approvedVersion], [2, 1]);
  await assert.rejects(tries(other, slug, 2), codeIs('conflict'));
  await tries(other, slug, 1);
  await l.passes(2_000, 500);
  assert.deepEqual(l.acts(), ['act power "on"']);
});

test('house.rules.version: a pill and a try are of the version that the app shows, and any other is refused with the one that is there', async (t) => {
  const { l, mine, patch, tries } = await lab(t);
  const first = l.wishes('Hall', RULE);
  assert.equal(first.shown.version, 1);
  const off: HouseRule = { ...RULE, do: [{ part: prt(HALL), ability: 'power', value: 'off' }] };
  const second = l.wishes('Hall', off);
  assert.deepEqual([second.slug, second.shown.version], [first.slug, 2]);
  const isChanged = (e: XinuError): boolean => {
    assert.equal(e.code, 'conflict');
    assert.match(e.message, /changed since/);
    assert.deepEqual(e.details as JsonObject, { reason: 'changed', version: 2 });
    return true;
  };
  await assert.rejects(tries(mine, first.slug, 1), isChanged);
  await assert.rejects(patch(mine, first.slug, 1), isChanged);
  await l.passes(2_000, 500);
  assert.deepEqual([l.acts(), l.lab.stored(first.slug).version], [[], 2]);
  await tries(mine, first.slug, 2);
  await l.passes(2_000, 500);
  assert.deepEqual(l.acts(), ['act power "off"']);
  await patch(mine, first.slug, 2);
  assert.equal(l.lab.stored(first.slug).version, 3);
});

test('house.rules.private: a bot that explains what changed is told “another rule”, by the talk that it works for', async (t) => {
  const h = await chatHouse(t, (d) =>
    d.has(HALL, { name: 'Hall light', kind: 'light', told: { power: 'on' } }),
  );
  h.act(HALL, 'power', 'off');
  await h.clock.advance(2_000);
  h.store.tx((x) => x.prepare("UPDATE house_log SET cause = 'rule:occ_1'").run([]));
  const by = async (): Promise<unknown> =>
    ((await h.calls('explain', { part: prt(HALL) })).json['changes'] as JsonObject[])[0];
  const known = (await by()) as JsonObject;
  assert.deepEqual([known['by'], known['rule']], ['a rule', 'Evening']);
  h.rules.hides = true;
  const hidden = (await by()) as JsonObject;
  assert.deepEqual([hidden['by'], hidden['rule'], hidden['ran']], ['another rule', undefined, undefined]);
  assert.deepEqual([...new Set(h.rules.heardBy)], ['space']);
});
