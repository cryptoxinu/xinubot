import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { AutomationsAnswer, NoticeCard } from '@xinu/proto';
import { AWAY_MS } from '../../../src/house/rules/presence.ts';
import { readMeta } from '../../../src/gateway/meta.ts';
import type { HouseRule } from '../../../src/house/rules/types.ts';
import type { Versions } from '../../../src/scheduler/versions.ts';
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
  await l.passes(AWAY_MS, 5 * MINUTE);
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
  await l.passes(20 * MINUTE, 5 * MINUTE);
  // It says now that it came home five minutes ago. Whoever was in front of the door then need not be there now.
  await l.says('home', l.b.clock.now() - 5 * MINUTE);
  assert.deepEqual(l.opened(), []);
  assert.deepEqual([l.is(DOOR, 'lock'), l.is(HALL, 'power')], ['locked', 'on']);
  const last = l.houseCards().at(-1);
  assert.equal(last?.line, '“Coming home” did not unlock: I could not be sure it was you.');
  assert.equal(last.ask, undefined, 'words, and no button');
});

test('house.rules.arrival: a phone that was away for a moment only opens nothing, and the light comes on at once', async (t) => {
  const l = await lab(t);
  await l.b.accept(l.wishes('Coming home', UNLOCK).id);
  for (const [away, isOpen] of [
    [AWAY_MS - MINUTE, false],
    [AWAY_MS, true],
  ] as const) {
    await l.says('away');
    await l.passes(away - 3_000, away - 3_000);
    // Said once more in between it is still the same time away.
    await l.says('away');
    await l.passes(1_000);
    await l.tells(HALL, 'power', 'off', 'switch');
    await l.says('home');
    assert.deepEqual([l.is(HALL, 'power'), l.opened().length > 0], ['on', isOpen], String(away));
    await l.passes(MINUTE);
  }
});

test('house.rules.arrival: one that a signature on a list turns on waits for the one on its own card, and after that it opens (R-709)', async (t) => {
  const l = await lab(t);
  const { id, slug } = l.wishes('Coming home', UNLOCK);
  const list = () => l.b.route<AutomationsAnswer>('GET /automations');
  const view = async () =>
    (await list()).automations.find((a) => a.slug === slug) ?? assert.fail('the rule is not on the list');
  const signs = async (purpose: 'enable' | 'restore' = 'enable') => {
    const { waiting, again } = await view();
    const sheet = purpose === 'restore' ? (await list()).resting?.[0] : (waiting ?? again);
    const { ref } = sheet ?? assert.fail('there is nothing to sign');
    const said = await l.b.signedRoute(
      'POST /automations/enable',
      { kind: 'automation', items: [ref], purpose } as never,
      { beside: { clientOpId: `op-${String((n += 1))}` } },
    );
    return said as unknown as { enabled: unknown[]; waits?: { proposalId: string }[] };
  };
  let n = 0;
  assert.equal((await view()).proposal, id);
  await assert.rejects(signs(), codeIs('needs_approval'));
  assert.equal((await view()).enabled, false);
  await l.b.accept(id);
  assert.deepEqual(
    [(await view()).enabled, (await view()).waits, (await view()).again],
    [true, undefined, undefined],
  );

  // Stopped and started again with its own signature still there, it needs no other.
  await l.b.route('POST /automations/{bot}/{slug}/state', {
    ...{ params: { bot: 'primary', slug }, body: { clientOpId: 'off', state: 'disable' } },
  });
  assert.equal((await signs()).enabled.length, 1);
  assert.equal((await view()).waits, undefined);

  // After a restore the data are of another epoch, and what was signed before opens nothing.
  (l.b.f.store ?? assert.fail('store missing')).bumpEpoch('restore', 0);
  l.b.tx((x) => {
    x.prepare("UPDATE meta SET value = '0' WHERE key = 'paused'").run([]);
    l.b.port('triggerHost').holds.add(x, { bot: 'primary', slug }, 'restore');
  });
  const was = await view();
  assert.match(was.waits ?? '', /^Does not unlock the front door yet/);
  const [other] = (await signs('restore')).waits ?? [];
  const now = await view();
  assert.ok(other !== undefined && now.proposal === other.proposalId);
  assert.notEqual(now.holds.length, 0, 'it rests until its own card is signed');
  assert.deepEqual((await signs('restore')).waits, [other], 'one card, not two');
  await l.b.accept(other.proposalId);
  const after = await view();
  assert.deepEqual([after.enabled, after.holds, after.waits], [true, [], undefined]);
});

test('house.rules.arrival: what was signed for a rule goes with the rule', async (t) => {
  const l = await lab(t);
  const { id, slug } = l.wishes('Coming home', UNLOCK);
  await l.b.accept(id);
  const kept = () => l.b.read((r) => readMeta(r, `house_rule:primary/${slug}`, null));
  assert.notEqual(kept(), null);
  l.b.tx((x) =>
    (l.b.port('automations') as Versions).remove(
      x,
      { bot: 'primary', slug },
      { bot: 'primary', by: 'owner', labels: NO_LABELS },
    ),
  );
  assert.equal(kept(), null);
});

async function interruptedArrival(t: TestContext, away: number): Promise<void> {
  const l = await lab(t);
  await l.b.accept(l.wishes('Coming home', UNLOCK).id);
  await l.says('away');
  await l.passes(AWAY_MS, 5 * MINUTE);
  // The door is open, and the light does not answer, so the rule is still at work.
  l.driver.answers.set(prt(HALL), () => new Promise(() => undefined));
  await l.says('home');
  assert.deepEqual([l.is(DOOR, 'lock'), l.notices().map((n) => n.code)], ['unlocked', []]);
  const before = l.acts();
  await l.dies(away);
  await l.passes(2 * MINUTE, 10_000);
  assert.deepEqual(
    l.notices().flatMap((n) => (n.code === 'house_opened' ? [n.text] : [])),
    ['The front door is unlocked. “Coming home” did it because you arrived.'],
  );
  assert.equal(l.opened().length, 1);
  if (away > 0) assert.deepEqual(l.acts(), before, 'nothing else runs after the window');
}

test('house.rules.arrival: an opening that a restart cut off is told all the same', (t) =>
  interruptedArrival(t, 0));
test('house.rules.arrival: after its window the opening is still told without retrying the light', (t) =>
  interruptedArrival(t, 10 * MINUTE));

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
  await l.passes(AWAY_MS, 5 * MINUTE);
  await l.says('home');
  assert.deepEqual([l.opened(), l.is(DOOR, 'lock'), l.is(HALL, 'power')], [[], 'locked', 'on']);
  assert.match(l.houseCards().at(-1)?.line ?? '', /Only you unlock it/);
});

test('house.rules.arrival: what the owner takes back holds for the rule that they signed before', async (t) => {
  const l = await lab(t);
  await l.b.accept(l.wishes('Coming home', UNLOCK).id);
  l.b.tx((x) => l.b.port('house').edits.patchPart(x, prt(DOOR), { choice: 'never' }));
  await l.says('away');
  await l.passes(AWAY_MS, 5 * MINUTE);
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
  // The same rule in a mail that the owner only had read: one card, which says that they did not name it.
  const mail = await said('read my mail');
  make(UNLOCK, mail);
  const shown = l.b.cards('proposal').at(-1)?.body as { rule?: { overlaps: string[] }; diff?: string };
  assert.match(shown.rule?.overlaps[0] ?? '', /^You did not name this yourself\./);
  const [unnamed] = l.b.proposals('automation');
  assert.equal(l.b.proposals('automation').length, 1);
  assert.throws(() => make({ ...UNLOCK, do: UNLOCK.do.slice(0, 1) }, mail), codeIs('house_refused'));
  assert.equal(l.b.proposals('automation').length, 1);
  await assert.rejects(l.b.accept(unnamed?.id ?? '', { plain: true }), codeIs('needs_approval'));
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
  assert.equal(all.length, before, 'it takes the place of the one of its name');
  const own = l.b.cards('proposal').at(-1)?.body as { rule?: { overlaps: string[] } };
  assert.deepEqual(own.rule?.overlaps, []);
  await l.b.accept(all.at(-1)?.id ?? '');
});
