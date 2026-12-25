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

/** The whole daemon with the owner's phone, and a Mac that somebody let in with it. */
export async function withStranger(
  t: TestContext,
  turns: Turn[],
  o: Parameters<typeof wholeDaemon>[2] = {},
): Promise<{ d: WholeDaemon; mac: ScriptedDevice; threadId: string }> {
  const d = await wholeDaemon(t, turns, o);
  const threadId = await d.thread();
  return { d, mac: await letIn(d, d.phone), threadId };
}

/** The card about this device, by which the phone says "This was not me". */
export const cardAbout = (d: WholeDaemon, about: ScriptedDevice): string =>
  String(
    d.rows(
      "SELECT id FROM cards WHERE json_extract(body, '$.code') = 'device_enrolled' AND json_extract(body, '$.device.id') = ?",
      about.id,
    )[0]?.['id'],
  );
export const notMe = (d: WholeDaemon, about: ScriptedDevice): Promise<JsonObject> =>
  d.phone.answer(cardAbout(d, about), NOT_ME);
/** What the card says of all that was taken back, line by line. */
export const told = (d: WholeDaemon): string[] =>
  d
    .rows("SELECT body FROM cards WHERE json_extract(body, '$.code') = 'device_ended' AND state = 'open'")
    .flatMap((c) => (JSON.parse(String(c['body'])) as { text: string }).text.split('\n'));

export const askFor = async (by: ScriptedDevice, ...items: JsonObject[]): Promise<PolicyPendingAnswer> =>
  (await by.change('POST', '/policy/pending', { items })) as unknown as PolicyPendingAnswer;
/** A change of the rules, asked for and signed on one device, through the routes that the apps use. */
export async function signs(d: WholeDaemon, by: ScriptedDevice, ...items: JsonObject[]): Promise<void> {
  const { pendingId, diffDigest, policyVersion } = await askFor(by, ...items);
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
