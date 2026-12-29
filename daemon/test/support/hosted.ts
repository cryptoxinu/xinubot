import { createHmac } from 'node:crypto';
import type { HelperResults, JsonObject } from '@xinu/proto';
import { keyHashOf } from '@xinu/proto/keys';
import { canonicalJson, sha256Hex } from '@xinu/proto/signing';
import { proofText } from '../../src/gateway/pairing.ts';
import { deriveBundle } from '../../src/backup/recovery-key.ts';
import type { Answer, ScriptedDevice } from './scripted-client.ts';

type Record = NonNullable<HelperResults['system.record']['record']>;

/** What Xinu Host says to an installation that somebody else's computer holds. */
export const hostedBy = (operatorName: string, back?: Record['back']): Record => ({
  ...{ generation: 1, operatorName, nightlyHour: 4 },
  limits: { diskGB: 30, peakMB: 3500, runs: 2 },
  ...(back === undefined ? {} : { back }),
});

/** The words themselves are the app's. The daemon knows only their version. */
export const WORDS = sha256Hex('what the one who runs the computer could do');

/** What the owner signs with this phone, as the body of a request carries it. */
export const signs = (phone: ScriptedDevice, body: Parameters<ScriptedDevice['own']>[0]): JsonObject =>
  phone.own(body) as unknown as JsonObject;

export const signNotice = (
  phone: ScriptedDevice,
  host: string,
  change: JsonObject = {},
): Promise<JsonObject> =>
  phone.change('POST', '/installation/notice', {
    authority: signs(phone, {
      ...{ kind: 'hosted_notice', version: 1, textDigest: WORDS, host },
      ...{ daemonKeyHash: keyHashOf(phone.daemonPub), ...change },
    }),
  });

/** A claim without the answer of its owner. */
export async function claims(phone: ScriptedDevice, qr: string): Promise<JsonObject> {
  const claimed = await phone.raw('POST', '/pair/complete', phone.claim(qr), { unsigned: true });
  if (claimed.status === 200) phone.daemonPub = claimed.body['daemonPub'] as string;
  return claimed.body;
}

/** `key`: the recovery key as the person types it into the new phone. Without it the phone only asks. */
export async function proves(
  phone: ScriptedDevice,
  o: { challenge?: string; key?: Uint8Array } = {},
): Promise<Answer> {
  const signPub = phone.sign.publicKey;
  const daemonKeyHash = keyHashOf(phone.daemonPub);
  const proof =
    o.key === undefined
      ? undefined
      : createHmac('sha256', Buffer.from((await deriveBundle(o.key)).macKey, 'base64url'))
          .update(canonicalJson({ challenge: o.challenge ?? '', daemonKeyHash, signPub }))
          .digest('base64url');
  const signature = phone.sign.sign(proofText({ daemonKeyHash, signPub, proof }));
  return phone.raw(
    'POST',
    '/recovery/proof',
    { signPub, signature, ...(proof === undefined ? {} : { proof }) },
    { unsigned: true },
  );
}

/** The whole way in of a new phone at a bot that has lived: the code at the host, and the recovery key of the person. */
export async function joins(phone: ScriptedDevice, qr: string, key: Uint8Array): Promise<void> {
  const claimed = await claims(phone, qr);
  const answer = phone.answerPairing(claimed['deviceId'] as string, true);
  await phone.raw('POST', '/pair/complete', answer, { unsigned: true });
  const { body } = await proves(phone);
  if (body['needed'] === true) await proves(phone, { challenge: body['challenge'] as string, key });
  await phone.wait();
}

/**
 * What a person signs again after that: every device before this one has ended, and so has what it signed. The model of this
 * sign-in, with who pays for it, and the most that a day and a month may cost.
 */
export async function signsAgain(
  phone: ScriptedDevice,
  o: { profile: string; model: string; space: string; ceilingMicro: number },
): Promise<void> {
  for (const limit of ['day', 'month'])
    await phone.change('POST', '/limits/raise', {
      authority: signs(phone, { kind: 'limit', limit, ceilingMicro: o.ceilingMicro }),
    });
  await phone.change('POST', '/models/allow', {
    ...{ profile: o.profile, models: [o.model], spaces: [o.space] },
    ...{ trainsNot: true, payer: 'self' },
  });
  const { pending, policyVersion } = (await phone.call('GET', '/policy')) as unknown as {
    pending: { pendingId: string; diff: string }[];
    policyVersion: number;
  };
  for (const { pendingId, diff } of pending)
    await phone.change('POST', '/policy/confirm', {
      authority: signs(phone, { kind: 'policy', pendingId, diffDigest: sha256Hex(diff), policyVersion }),
    });
}
