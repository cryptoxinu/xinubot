import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Json } from '@xinu/proto';
import { cardAnswers } from '../../src/gateway/ports.ts';
import { visibleCard } from '../../src/gateway/routes/cards.ts';
import type { CallContext } from '../../src/ports.ts';
import type { Tx } from '../../src/store/index.ts';
import { ACK, NOT_ME } from '../support/newcomers.ts';
import { Refused, type ScriptedDevice } from '../support/scripted-client.ts';
import { agree, letIn, newKey, pairAtHost, setting, signs } from '../support/strangers.ts';
import { randomFrom } from '../support/temp-store.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';

// While the owner is asked whether a device is theirs, one of their devices can say it. Where none is left that could,
// the device in question says so itself, and says the way out. This holds after every step, whatever the steps are.

interface Question {
  card: string;
  about: string;
}
const questions = (d: WholeDaemon): Question[] =>
  d
    .rows(
      `SELECT id, json_extract(body, '$.device.id') AS about FROM cards
       WHERE state = 'open' AND json_extract(body, '$.code') = 'device_enrolled' ORDER BY id`,
    )
    .map((c) => ({ card: String(c['id']), about: String(c['about']) }));
const cardOf = (d: WholeDaemon, about: ScriptedDevice): string =>
  String(questions(d).find((q) => q.about === about.id)?.card);
/** Null: on this device "OK" would settle the card. Else what it is told. Nothing is answered. */
function refusal(d: WholeDaemon, card: string, on: ScriptedDevice): string | null {
  try {
    d.store.readTx((r) =>
      cardAnswers.get('notice')?.(r as unknown as Tx, visibleCard(r, card, on.id), ACK, {
        ...{ deviceId: on.id, kind: on.kind },
      } as CallContext),
    );
    return null;
  } catch (e) {
    return (e as Error).message;
  }
}
/** The devices that are paired, in the order in which they came. */
const paired = (d: WholeDaemon, all: readonly ScriptedDevice[]): ScriptedDevice[] => {
  const there = new Set(d.rows("SELECT id FROM devices WHERE state = 'enrolled'").map((x) => x['id']));
  return all.filter((x) => there.has(x.id));
};
const heldOf = (d: WholeDaemon): string[] =>
  d
    .rows("SELECT id FROM devices WHERE state = 'enrolled' AND is_owners = 0 ORDER BY id")
    .map((x) => String(x['id']));
const alone = (d: WholeDaemon): string[] =>
  d
    .rows(
      `SELECT json_extract(body, '$.device.id') AS id FROM cards
       WHERE state = 'open' AND json_extract(body, '$.code') = 'device_unanswered'`,
    )
    .map((c) => String(c['id']));

/** What holds after every step. */
async function holds(d: WholeDaemon, all: readonly ScriptedDevice[], after: string): Promise<void> {
  await agree(d, after);
  const here = paired(d, all);
  const asked = questions(d);
  const told = alone(d);
  const held = heldOf(d);
  for (const id of held)
    assert.ok(
      asked.some((q) => q.about === id),
      `${after}: nobody is asked about ${id}`,
    );
  for (const { card, about } of asked) {
    const why = here.map((x) => refusal(d, card, x));
    const isAnswered = why.includes(null);
    const words = `${after}: ${about}: ${why.join('; ')}`;
    assert.equal(told.includes(about), held.includes(about) && !isAnswered, words);
    const others = d.rows(
      `SELECT id FROM devices
       WHERE state = 'enrolled' AND is_owners = 1 AND kind IN ('phone', 'mac') AND id <> ?`,
      about,
    );
    if (!isAnswered) assert.deepEqual(others, [], words);
  }
}
/** The device that signed the limits of the test is a row, and nobody who could be asked. */
const withoutTheRow = (d: WholeDaemon): void =>
  void d.store.tx((t) =>
    t.prepare("UPDATE devices SET kind = 'node' WHERE vouched_at IS NULL AND is_owners = 1").run(),
  );

test('answers.new_key: two that gave each other a key hand the question to the one that the owner has called theirs', async (t) => {
  const d = await wholeDaemon(t, []);
  await d.thread();
  withoutTheRow(d);
  const one = d.phone;
  const two = await pairAtHost(d);
  const mac = await letIn(d, one);
  await newKey(two, one);
  const three = await pairAtHost(d);
  const all = [one, two, mac, three];
  // As long as no other is left, either of the two answers.
  await one.answer(cardOf(d, three), ACK);
  await holds(d, all, 'the third one is theirs');
  for (const x of [one, two])
    await assert.rejects(x.answer(cardOf(d, mac), ACK), {
      code: 'policy_blocked',
      message: /First say on your other device that this phone is yours/,
    });
  for (const x of [mac, one, two]) await three.answer(cardOf(d, x), ACK);
  assert.deepEqual(heldOf(d), []);
  await agree(d, 'all are theirs');
  await signs(d, mac, setting('*/*/post.send', 'block'));
});

const MOST = 5;
const STEPS = 60;
/** What the daemon may refuse at a step. Then nothing has happened. */
const REFUSALS = new Set(['policy_blocked', 'conflict', 'needs_approval', 'not_found', 'unsupported']);

/** Any order of what an owner and a stranger can do with devices. */
async function walk(d: WholeDaemon, seed: number): Promise<void> {
  const random = randomFrom(seed);
  const one = <T>(of: readonly T[]): T => of[random(of.length)] as T;
  const all: ScriptedDevice[] = [d.phone];
  const done: string[] = [];
  const answers = (by: ScriptedDevice): Record<string, () => Promise<unknown>> => {
    const others = paired(d, all).filter((x) => x !== by && x.kind !== 'cli' && by.approve !== null);
    const about = questions(d);
    return {
      ...(others.length === 0
        ? {}
        : {
            newKey: async () => {
              const it = one(others);
              const old = it.approve;
              try {
                await newKey(by, it);
              } catch (e) {
                it.approve = old;
                throw e;
              }
            },
          }),
      ...(about.length === 0
        ? {}
        : {
            mine: () => by.answer(one(about).card, ACK),
            notMe: () => by.answer(one(about).card, NOT_ME),
          }),
      remove: () => by.change('POST', `/devices/${one(paired(d, all)).id}/revoke`),
      leave: () =>
        by.change('POST', `/devices/${by.id}/revoke`, {
          about: heldOf(d).map((x): Json => ({ deviceId: x, is: one(['mine', 'not_me', 'later']) })),
        }),
      ...(by.approve === null
        ? {}
        : {
            dropKey: async () => {
              await by.change('POST', `/devices/${by.id}/drop-approval`, { keyId: by.approve?.keyId ?? '' });
              by.approve = null;
            },
          }),
    };
  };
  // Removals are rarer, or the walk would mostly begin anew.
  const often = ['letIn', 'letIn', 'newKey', 'newKey', 'newKey', 'mine', 'mine', 'atHost', 'atHost'];
  const seldom = ['notMe', 'remove', 'leave', 'lost', 'dropKey', 'cli'];
  for (let n = 0; n < STEPS; n++) {
    const here = paired(d, all);
    const step = one([...often, ...seldom]);
    const by = here.length === 0 ? null : one(here);
    const has = here.length < MOST;
    const what: Record<string, () => Promise<unknown>> = {
      ...(by === null ? {} : answers(by)),
      ...(has
        ? {
            atHost: async () => all.push(await pairAtHost(d)),
            cli: async () => {
              const it = d.device('cli');
              all.push(await it.pair(d.host.port('pairing').begin().qr));
            },
          }
        : {}),
      ...(has && by !== null && by.approve !== null
        ? { letIn: async () => all.push(await letIn(d, by, one(['phone', 'mac']))) }
        : {}),
      ...(here.length === 0
        ? {}
        : {
            lost: () => {
              d.host.port('devices').revoke(one(here).id, 'host');
              return Promise.resolve();
            },
          }),
    };
    const does = what[step];
    if (does === undefined) continue;
    done.push(`${by === null ? 'nobody' : all.indexOf(by)}:${step}`);
    try {
      await does();
    } catch (e) {
      if (!(e instanceof Refused) || !REFUSALS.has(e.code)) throw new Error(done.join(' '), { cause: e });
      done.push('(refused)');
    }
    await holds(d, all, `walk ${seed}: ${done.join(' ')}`);
  }

  // The way out that the sentence names: a phone that is paired at Xinu Host.
  if (alone(d).length > 0 || paired(d, all).length === 0) all.push(await pairAtHost(d));
  for (let left = heldOf(d); left.length > 0; left = heldOf(d)) {
    const card = questions(d).find((q) => q.about === left[0])?.card ?? '';
    const who = paired(d, all).find((x) => refusal(d, card, x) === null);
    assert.ok(who !== undefined, `walk ${seed}: ${done.join(' ')}`);
    await who.answer(card, ACK);
    await holds(d, all, `walk ${seed}, at its end: ${done.join(' ')}`);
  }
}

for (let seed = 1; seed <= 24; seed++)
  test(`answers.walk_${seed}: after every step somebody can say whose each device is, or it says so itself`, async (t) => {
    const d = await wholeDaemon(t, []);
    await d.thread();
    withoutTheRow(d);
    await walk(d, seed);
  });
