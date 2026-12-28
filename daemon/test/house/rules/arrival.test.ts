import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { NoticeCard } from '@xinu/proto';
import type { HouseRule } from '../../../src/house/rules/types.ts';
import { until } from '../../support/engine-start.ts';
import { MINUTE } from '../../support/scheduler-lab.ts';
import { NO_LABELS, codeIs } from '../../support/temp-store.ts';
import { type FakeDriver, prt } from '../support/fake-house.ts';
import { rulesLab } from '../support/rules-lab.ts';

// Rule 60: a rule opens the door for the owner who arrives, and for nobody else.

const [DOOR, HALL] = [1, 2] as const;
const things = (d: FakeDriver): unknown =>
  d
    .has(DOOR, { name: 'Front door', kind: 'lock', told: { lock: 'locked' } })
    .has(HALL, { name: 'Hall light', kind: 'light', told: { power: 'off' } });
const UNLOCK: HouseRule = {
  when: { presence: 'i_arrive' },
  do: [
    { part: prt(DOOR), ability: 'lock', value: 'unlocked' },
    { part: prt(HALL), ability: 'power', value: 'on' },
  ],
};

async function lab(t: TestContext) {
  const l = await rulesLab(t, things);
  l.tellsKeys();
  const phone = l.enrolled('My phone');
  const says = async (state: 'home' | 'away', at = l.b.clock.now()): Promise<void> => {
    await l.b.route('POST /house/presence', { body: { clientOpId: `op-${l.b.clock.now()}`, state, at } }, {
      ...l.b.context(),
      deviceId: phone,
      kind: 'phone',
    } as never);
    await l.passes(2_000, 500);
  };
  return { ...l, says, opened: () => l.acts().filter((a) => a.startsWith('act lock "unlocked"')) };
}

test('house.rules.arrival: a rule that opens takes one signature, on itself, and then opens as its owner comes home and tells them', async (t) => {
  const l = await lab(t);
  const { id, shown } = l.wishes('Coming home', UNLOCK);
  assert.equal(shown.isTapEnough, false);
  await assert.rejects(l.b.accept(id, { plain: true }), codeIs('needs_approval'));
  await l.b.accept(id);
  await l.says('away');
  await l.passes(MINUTE);
  await l.says('home');
  assert.deepEqual([l.opened(), l.is(DOOR, 'lock')], [['act lock "unlocked" signed'], 'unlocked']);
  const told = l.notices().filter((n) => n.code === 'house_opened') as unknown as NoticeCard[];
  assert.deepEqual(
    told.map((n) => [n.text, n.actions, n.other]),
    [
      [
        'The front door is unlocked. “Coming home” did it because you arrived.',
        ['other', 'ack'],
        { label: 'Lock', about: prt(DOOR) },
      ],
    ],
  );
});

test('house.rules.arrival: an old word of the phone, or none, opens nothing, and the rest of the rule is done', async (t) => {
  const l = await lab(t);
  await l.b.accept(l.wishes('Coming home', UNLOCK).id);
  await l.says('away');
  await l.passes(10 * MINUTE, MINUTE);
  // It says now that it came home five minutes ago. Whoever was in front of the door then need not be there now.
  await l.says('home', l.b.clock.now() - 5 * MINUTE);
  assert.deepEqual(l.opened(), []);
  assert.deepEqual([l.is(DOOR, 'lock'), l.is(HALL, 'power')], ['locked', 'on']);
  const last = l.houseCards().at(-1);
  assert.equal(last?.line, '“Coming home” did not unlock: I could not be sure it was you.');
  assert.equal(last.ask, undefined, 'words, and no button');
});

test('house.rules.arrival: a key that is out of force opens nothing any more, and says so', async (t) => {
  const l = await lab(t);
  await l.b.accept(l.wishes('Coming home', UNLOCK).id);
  l.b.tx((x) =>
    x
      .prepare(
        `UPDATE approval_keys SET state = 'retired' WHERE key_id IN
           (SELECT value ->> '$.authority.keyId' FROM meta WHERE key GLOB 'house_rule:*')`,
      )
      .run([]),
  );
  await l.says('away');
  await l.passes(MINUTE);
  await l.says('home');
  assert.deepEqual([l.opened(), l.is(DOOR, 'lock'), l.is(HALL, 'power')], [[], 'locked', 'on']);
  assert.match(l.houseCards().at(-1)?.line ?? '', /Only you unlock it/);
});

test('house.rules.arrival: what the owner takes back holds for the rule that they signed before', async (t) => {
  const l = await lab(t);
  await l.b.accept(l.wishes('Coming home', UNLOCK).id);
  l.b.tx((x) => l.b.port('house').edits.patchPart(x, prt(DOOR), { choice: 'never' }));
  await l.says('away');
  await l.passes(MINUTE);
  await l.says('home');
  assert.deepEqual([l.opened(), l.is(DOOR, 'lock')], [[], 'locked']);
});

test('house.rules.arrival: beside text from outside a rule that opens takes the owner’s own order, and one that closes none', async (t) => {
  const l = await lab(t);
  const make = (rule: HouseRule, runId?: string) =>
    l.b.tx((x) =>
      l.b.port('houseRules').make(
        x,
        { name: rule === UNLOCK ? 'Coming home' : 'Leaving', rule },
        {
          ...{ bot: 'primary', space: 'personal', threadId: l.thread, provenance: 'bot' as const },
          ...(runId === undefined ? {} : { runId }),
          labels: { ...NO_LABELS, untrusted: true },
        },
      ),
    );
  /** A message is one of its run once that has taken it in, and only then a bot can act on it. */
  const said = async (words: string): Promise<string> => {
    const runId = l.b.say(l.thread, words);
    const taken = (): boolean =>
      l.b.read((r) => r.prepare('SELECT 1 AS n FROM messages WHERE run_id = ?').get([runId])) !== undefined;
    await until('the run has the message', taken);
    await until('the run is over', () => !['queued', 'running'].includes(l.b.run(runId).state));
    return runId;
  };
  assert.throws(() => make(UNLOCK), codeIs('house_refused'));
  // The same rule in a mail that the owner only had read.
  const mail = await said('read my mail');
  assert.throws(() => make(UNLOCK, mail), codeIs('house_refused'));
  assert.deepEqual(l.b.proposals('automation'), []);
  const lock: HouseRule = {
    when: { presence: 'i_leave' },
    do: [{ part: prt(DOOR), ability: 'lock', value: 'locked' }],
  };
  assert.equal('faults' in make(lock), false);
  // Their own order counts, whatever was read beside it (R-709), and they can take it.
  const before = l.b.proposals('automation').length;
  const order = await said('Unlock the front door when I come home');
  make(UNLOCK, order);
  const all = l.b.proposals('automation');
  assert.equal(all.length, before + 1);
  await l.b.accept(all.at(-1)?.id ?? '');
});
