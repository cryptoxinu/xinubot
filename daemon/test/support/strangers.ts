import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import type { Json, JsonObject, PolicyPendingAnswer } from '@xinu/proto';
import { canonicalJson } from '@xinu/proto/signing';
import type { ScriptedDevice } from './scripted-client.ts';
import type { Turn } from './scripted-provider/script.ts';
import { factsOf, fakeTool } from './tool-start.ts';
import { type WholeDaemon, wholeDaemon } from './whole-daemon.ts';

const NOT_ME = { action: 'not_me' };

/** A tool that writes to somebody, for which the owner is asked. */
export const posting = () =>
  fakeTool(
    'post',
    { send: { effect: 'external_effect' } },
    {
      facts: () =>
        Promise.resolve(
          factsOf({ target: { to: 'the board' }, payload: new TextEncoder().encode('See you at noon') }),
        ),
    },
  );
export const POSTS: Turn = {
  events: [{ tool_call: { name: 'post', args: { op: 'send', text: 'hi' } } }, { stop: 'tool_calls' }],
};
export const says = (text: string): Turn => ({ events: [{ text }, { stop: 'end' }] });

/** Another device lets this one in through its offer. */
export async function letIn(
  d: WholeDaemon,
  by: ScriptedDevice,
  kind: 'phone' | 'mac' = 'mac',
): Promise<ScriptedDevice> {
  const it = d.device(kind);
  it.daemonPub = d.phone.daemonPub;
  await by.enrol(it.offer({ approve: true }));
  await it.wait();
  await it.call('GET', '/inbox');
  return it;
}

/** A second phone that was paired at the Mac of Xinu Host, so nothing holds it up while the owner is asked. */
export async function pairAtHost(d: WholeDaemon): Promise<ScriptedDevice> {
  const it = d.device('phone');
  await it.pair(d.host.port('pairing').begin().qr);
  await it.call('GET', '/inbox');
  return it;
}

/** The whole daemon with the owner's phone, and a Mac that somebody let in with it. */
export async function withStranger(
  t: TestContext,
  turns: Parameters<typeof wholeDaemon>[1],
  o: Parameters<typeof wholeDaemon>[2] = {},
): Promise<{ d: WholeDaemon; mac: ScriptedDevice; threadId: string }> {
  const d = await wholeDaemon(t, turns, o);
  const threadId = await d.thread();
  return { d, mac: await letIn(d, d.phone), threadId };
}

/** The same with a phone that was paired at Xinu Host, and is not the owner's either. */
export async function withPaired(
  t: TestContext,
  turns: Parameters<typeof wholeDaemon>[1],
  o: Parameters<typeof wholeDaemon>[2] = {},
): Promise<{ d: WholeDaemon; other: ScriptedDevice; threadId: string }> {
  const d = await wholeDaemon(t, turns, o);
  const threadId = await d.thread();
  return { d, other: await pairAtHost(d), threadId };
}

/** The card about this device, by which the phone says "This was not me". */
export const cardAbout = (d: WholeDaemon, about: ScriptedDevice, state = '%'): string =>
  String(
    d.rows(
      "SELECT id FROM cards WHERE json_extract(body, '$.code') = 'device_enrolled' AND json_extract(body, '$.device.id') = ? AND state LIKE ?",
      about.id,
      state,
    )[0]?.['id'],
  );
export const notMe = (d: WholeDaemon, about: ScriptedDevice): Promise<JsonObject> =>
  d.phone.answer(cardAbout(d, about), NOT_ME);
/** The owner has the phone alone, so it answers for what came in through it. */
export async function itIsMine(d: WholeDaemon, about: ScriptedDevice): Promise<void> {
  // The device that signed the limits of the test is a row and nobody who could be asked.
  d.store.tx((t) =>
    t.prepare("UPDATE devices SET kind = 'node' WHERE vouched_at IS NULL AND is_owners = 1").run(),
  );
  await d.phone.answer(cardAbout(d, about), { action: 'ack' });
}
/** How each signature and each "yes" of this Mac is answered until the owner has said that it is theirs. */
export const SAY_FIRST = {
  code: 'policy_blocked',
  message: /"First say on your other device that this Mac is yours/,
};
/** What the card says of all that was taken back, line by line. */
export const told = (d: WholeDaemon): string[] =>
  d
    .rows("SELECT body FROM cards WHERE json_extract(body, '$.code') = 'device_ended' AND state = 'open'")
    .flatMap((c) => (JSON.parse(String(c['body'])) as { text: string }).text.split('\n'));

export const askFor = async (by: ScriptedDevice, ...items: JsonObject[]): Promise<PolicyPendingAnswer> =>
  (await by.change('POST', '/policy/pending', { items })) as unknown as PolicyPendingAnswer;
/** A change of the rules, asked for and signed on one device, through the routes that the apps use. */
export async function signs(d: WholeDaemon, by: ScriptedDevice, ...items: JsonObject[]): Promise<void> {
  await confirms(d, by, await askFor(by, ...items));
}
/** The signature on a change that waits. */
export async function confirms(
  d: WholeDaemon,
  by: ScriptedDevice,
  waits: PolicyPendingAnswer,
): Promise<void> {
  const { pendingId, diffDigest, policyVersion } = waits;
  await by.change('POST', '/policy/confirm', {
    authority: signedBy(d, by, { kind: 'policy', pendingId, diffDigest, policyVersion }),
  });
}
/** What the owner has said goes for good, signed on this device. */
export const purges = (by: ScriptedDevice, ...refs: string[]): Promise<JsonObject> =>
  by.change('POST', '/memory/purge', {
    refs,
    authority: by.own({ kind: 'purge', refs }) as unknown as JsonObject,
  });
/** The most that one day may cost, raised on this device. */
export const raises = (d: WholeDaemon, by: ScriptedDevice, ceilingMicro: number): Promise<JsonObject> =>
  by.change('POST', '/limits/raise', {
    authority: signedBy(d, by, { kind: 'limit', limit: 'day', ceilingMicro }),
  });
function signedBy(d: WholeDaemon, by: ScriptedDevice, says: JsonObject): JsonObject {
  if (by.approve === null) throw new Error('this device cannot approve');
  const body = canonicalJson({
    ...{ v: 1, ...says, expiresAt: d.host.clock.now() + 60_000, deviceId: by.id, nonce: by.nonce() },
    epoch: Number(d.rows("SELECT value FROM meta WHERE key = 'epoch'")[0]?.['value'] ?? 0),
  });
  return { body, keyId: by.approve.keyId, signature: by.approve.sign(body) };
}
export const setting = (key: string, value: Json): JsonObject => ({ kind: 'thing_setting', key, value });
export const right = (key: string, value: Json): JsonObject => ({ kind: 'bot_permission', key, value });

/** Each device that is paired, as the daemon sees it and as Xinu Host does. */
export const sides = (d: WholeDaemon): { daemon: Json; host: Json } => {
  const all = d.rows("SELECT id, is_owners FROM devices WHERE state = 'enrolled' ORDER BY id");
  return {
    daemon: Object.fromEntries(all.map((x) => [String(x['id']), x['is_owners'] === 1])),
    host: Object.fromEntries(all.map((x) => [String(x['id']), !d.mac.memory.isAsked(String(x['id']))])),
  };
};
/** Xinu Host hears of an answer a moment after it was given. */
export async function agree(d: WholeDaemon, after: string): Promise<void> {
  const same = (): boolean => {
    const { daemon, host } = sides(d);
    return JSON.stringify(daemon) === JSON.stringify(host);
  };
  const end = Date.now() + 5_000;
  while (!same() && Date.now() < end) await new Promise((r) => setTimeout(r, 10));
  const { daemon, host } = sides(d);
  assert.deepEqual(host, daemon, after);
}
/** A device that is there already gets another approval key through this one. */
export async function newKey(by: ScriptedDevice, it: ScriptedDevice): Promise<void> {
  await by.enrol(it.offer({ approve: true }));
  await it.call('GET', '/inbox');
}
