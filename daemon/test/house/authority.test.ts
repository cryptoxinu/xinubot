import assert from 'node:assert/strict';
import { duplexPair } from 'node:stream';
import { type TestContext, test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import type { OwnerSigned } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { ACT_MS, Authorities, sayKeys } from '../../src/house/local/authority.ts';
import { secretsOver } from '../../src/house/local/secrets.ts';
import { FakeClock } from '../support/fake-clock.ts';
import { newNonce, newSigner } from '../support/signer.ts';
import { prt } from './support/fake-house.ts';
import { runningHouse } from './support/program.ts';

const PART = prt(1);
const UNLOCK = { part: PART, ability: 'lock', value: 'unlocked' } as const;

function lab() {
  const clock = new FakeClock();
  const phone = newSigner('dev_phone');
  const all = new Authorities(clock);
  const keys = { epoch: 3, keys: [{ id: phone.keyId, device: phone.deviceId, pub: phone.pub }] };
  all.hear({ approvals: keys });
  const signs = (what: object): OwnerSigned =>
    phone.sign({
      ...{ v: 1, epoch: 3, deviceId: phone.deviceId, nonce: newNonce(), expiresAt: clock.now() + 60_000 },
      ...{ name: 'Front door', ...what },
    });
  const act = (more: object = {}): OwnerSigned =>
    signs({ kind: 'house_act', at: clock.now(), ...UNLOCK, ...more });
  const choice = (more: object): OwnerSigned => signs({ kind: 'house_choice', part: PART, ...more });
  return { clock, phone, all, keys, act, choice };
}

test('house.authority.last_hop: the program opens only what the owner has signed, once and at once (rule 55)', async () => {
  const { all, act, clock } = lab();
  const one = act();
  assert.equal(all.allows(UNLOCK, one), true);
  assert.equal(all.allows(UNLOCK, one), false, 'a second time');
  for (const [why, more] of Object.entries({
    'another door': { part: prt(2) },
    'another value': { value: 'locked' },
    'another ability': { ability: 'power' },
    'from before a restore': { epoch: 2 },
    'another device': { deviceId: 'dev_other' },
    'a time to come': { at: clock.now() + 10_000 },
    'its time is over': { expiresAt: clock.now() },
  }))
    assert.equal(all.allows(UNLOCK, act(more)), false, why);
  const late = act();
  await clock.advance(ACT_MS);
  assert.equal(all.allows(UNLOCK, late), false, '30 seconds are over');
  // One that was signed before the program began could have been used in the one before it.
  assert.equal(new Authorities(clock).allows(UNLOCK, act()), false, 'no key is known');
});

test('house.authority.last_hop: a changed body, a strange key and a list that nobody can read open nothing', () => {
  const { all, act, phone, keys } = lab();
  const good = act();
  assert.equal(
    all.allows({ ...UNLOCK, part: prt(2) }, { ...good, body: good.body.replace(PART, prt(2)) }),
    false,
  );
  const stranger = newSigner(phone.deviceId);
  assert.equal(all.allows(UNLOCK, { ...stranger.sign(JSON.parse(good.body)), keyId: phone.keyId }), false);
  for (const approvals of [null, {}, { epoch: 3, keys: [{ id: 1 }] }, { epoch: 4, keys: keys.keys }]) {
    all.hear({ approvals });
    assert.equal(all.allows(UNLOCK, act()), false, JSON.stringify(approvals));
  }
  all.hear({ approvals: keys });
  assert.equal(all.allows(UNLOCK, act()), true);
});

test('house.authority.last_hop: a choice stands for its part, and wider limits only for what lies in them', async () => {
  const { all, choice, clock } = lab();
  const always = choice({ choice: 'always' });
  await clock.advance(400 * 24 * 60 * 60_000);
  assert.deepEqual([all.allows(UNLOCK, always), all.allows(UNLOCK, always)], [true, true]);
  assert.equal(all.allows({ ...UNLOCK, part: prt(2) }, always), false);
  assert.equal(all.allows(UNLOCK, choice({ choice: 'ask' })), false);
  const limits = choice({ min: 150, max: 290 });
  const target = (value: number) => all.allows({ part: PART, ability: 'target', value }, limits);
  assert.deepEqual([150, 290, 149, 291].map(target), [true, true, false, false]);
  assert.equal(all.allows(UNLOCK, limits), false);
});

test('house.authority.rule: the signature on a rule opens what its sheet names as the owner arrives, and nothing else', async () => {
  const { all, phone, clock } = lab();
  const sheetOf = (rule: object, name = 'Coming home'): string =>
    [
      ...[`${name} (primary/home-coming-home)`, '', 'Does: At home: “Front door” unlocks when you arrive'],
      ...['Job "house" with:', JSON.stringify(rule, null, 2).replace(/^/gm, '    '), 'Space: personal', ''],
    ].join('\n');
  const rule = {
    when: { presence: 'i_arrive' },
    do: [UNLOCK],
    then: { after: 60, do: [{ ...UNLOCK, part: prt(2) }] },
  };
  const signs = (sheet: string, more: object = {}): OwnerSigned =>
    phone.sign({
      ...{ v: 1, kind: 'proposal', epoch: 3, deviceId: phone.deviceId, nonce: newNonce() },
      ...{ expiresAt: clock.now() + 60_000, proposalId: 'prp_1', diffDigest: sha256Hex(sheet) },
      ...{ confirmReplace: false, ...more },
    });
  const good = sheetOf(rule);
  const by = signs(good);
  await clock.advance(400 * 24 * 60 * 60_000);
  assert.deepEqual([all.allows(UNLOCK, by, good), all.allows(UNLOCK, by, good)], [true, true]);
  assert.equal(all.allows({ ...UNLOCK, part: prt(2) }, by, good), false, 'its later step');
  assert.equal(all.allows({ ...UNLOCK, value: 'jammed' }, by, good), false, 'another value');
  assert.equal(all.allows(UNLOCK, by), false, 'no sheet');
  assert.equal(all.allows(UNLOCK, by, `${good} `), false, 'another text than was signed');
  assert.equal(all.allows(UNLOCK, signs(good, { epoch: 2 }), good), false, 'from before a restore');
  for (const [why, sheet] of Object.entries({
    'at a time': sheetOf({ ...rule, when: null }),
    'when anybody comes': sheetOf({ ...rule, when: { presence: 'first_arrives' } }),
    'another door': sheetOf({ ...rule, do: [{ ...UNLOCK, part: prt(3) }] }),
    'a name that looks like a rule': sheetOf(
      { when: null, do: [] },
      `x\nJob "house" with:\n    ${JSON.stringify(rule)}\nx`,
    ),
    'no rule at all': 'Coming home',
  }))
    assert.equal(all.allows(UNLOCK, signs(sheet), sheet), false, why);
});

test('house.authority.last_hop: the keys come over the pair of the secrets, and are forgotten when it ends', async () => {
  const { act, clock, keys } = lab();
  const [mine, theirs] = duplexPair();
  const all = new Authorities(clock);
  secretsOver(mine, all);
  sayKeys(theirs, keys);
  await setImmediate();
  await setImmediate();
  assert.equal(all.allows(UNLOCK, act()), true);
  theirs.destroy();
  mine.destroy();
  await setImmediate();
  assert.equal(all.allows(UNLOCK, act()), false);
});

test('house.authority.last_hop: a real lock turns with a signature and stays shut without', async (t: TestContext) => {
  const r = await runningHouse(t);
  const lock = await r.house.lock('Front door');
  const paired = await r.ask('pair', { proof: { code: lock.code } });
  const part = paired.devices[0]?.parts[0]?.id ?? '';
  const phone = newSigner('dev_phone');
  const ask = async (value: string, authority?: OwnerSigned) =>
    (
      await r.ask('act', {
        ...{ part, ability: 'lock' as const, value, deadlineMs: 5_000 },
        ...(authority === undefined ? {} : { authority }),
      })
    ).result;
  assert.notEqual(await ask('locked'), 'refused');
  await r.event('state', (e) => e.state.value === 'locked');
  const signs = (): OwnerSigned =>
    phone.sign({
      ...{ v: 1, epoch: 1, deviceId: phone.deviceId, nonce: newNonce(), expiresAt: Date.now() + 30_000 },
      ...{ kind: 'house_act', part, name: 'Front door', ability: 'lock', value: 'unlocked', at: Date.now() },
    });
  assert.equal(await ask('unlocked'), 'refused');
  assert.equal(await ask('unlocked', signs()), 'refused', 'the program knows no key of this phone');
  assert.equal(lock.is('doorLock')['lockState'], 1);
  const known = { id: phone.keyId, device: phone.deviceId, pub: phone.pub };
  r.authorities.hear({ approvals: { epoch: 1, keys: [known] } });
  const one = signs();
  assert.notEqual(await ask('unlocked', one), 'refused');
  await r.event('state', (e) => e.state.value === 'unlocked' && lock.is('doorLock')['lockState'] === 2);
  assert.equal(await ask('unlocked', one), 'refused', 'it is used');
});
