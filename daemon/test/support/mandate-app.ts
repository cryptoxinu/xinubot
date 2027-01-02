import assert from 'node:assert/strict';
import type {
  ApprovalCard,
  JsonObject,
  MandateBody,
  MandateChangeAnswer,
  MandateOffer,
  MandateSelection,
  MandateView,
  MandatesAnswer,
} from '@xinu/proto';
import { canonicalJson, sha256Hex } from '@xinu/proto/signing';
import type { UsageReport } from '../../src/engine/types.ts';
import { signSheet } from './mandates.ts';
import type { ScriptedDevice } from './scripted-client.ts';
import type { Signer } from './signer.ts';
import type { WholeDaemon } from './whole-daemon.ts';

/** What the app of the owner does with mandates: every one of its routes, over HTTP, with the fields of the contract. */
export function mandateApp(d: Pick<WholeDaemon, 'host'>, phone: ScriptedDevice) {
  const key = phone.approve ?? assert.fail('this phone cannot approve');
  const sign: Signer['sign'] = (body) => {
    const text = canonicalJson(body as JsonObject);
    return { body: text, keyId: key.keyId, signature: key.sign(text) };
  };
  const signer: Signer = {
    ...{ deviceId: phone.id, keyId: key.keyId, pub: '', sign },
    authority: (kind, body) => ({ kind, ...sign(body) }),
  };
  const change = async <T>(path: string, body: object, by: ScriptedDevice = phone): Promise<T> =>
    (await by.change('POST', path, body as JsonObject)) as T;
  return {
    signer,
    all: async () => (await phone.call('GET', '/mandates')) as unknown as MandatesAnswer,
    stage: (draft: JsonObject) =>
      change<MandateOffer>('/mandates/pending', { draft: { bot: 'primary', space: 'personal', ...draft } }),
    sign: (offer: MandateOffer, sheet: Partial<MandateBody> = {}): MandateSelection =>
      signSheet(signer, offer, { now: d.host.clock.now(), sheet }),
    confirm: async (...selections: MandateSelection[]) =>
      (await change<{ mandates: MandateChangeAnswer[] }>('/mandates/confirm', { selections })).mandates,
    shrink: (m: MandateView | MandateChangeAnswer, less: JsonObject) =>
      change<MandateChangeAnswer>(`/mandates/${m.mandateId}/shrink`, { baseRevision: m.revision, ...less }),
    stop: (m: MandateChangeAnswer | MandateView) =>
      change<MandateChangeAnswer>(`/mandates/${m.mandateId}/stop`, {}),
    usage: async (query: string) => (await phone.call('GET', `/usage${query}`)) as unknown as UsageReport,
    /** "From now on" on the card of an act: one gesture over the act and the sheet. */
    async fromNowOn(card: ApprovalCard) {
      const { actionId, epoch, expiresAt, policyVersion, selection: offer } = card;
      if (offer === undefined) return assert.fail('this card offers no sheet');
      const authority = signer.authority('approval', {
        ...{ v: 1, kind: 'approval', actionId, digest: sha256Hex(card.digestInput), decision: 'always' },
        ...{ expiresAt, epoch, policyVersion, deviceId: phone.id, nonce: phone.nonce() },
      });
      const selection = signSheet(signer, offer, { now: d.host.clock.now() });
      await change(`/actions/${actionId}/decision`, { decision: 'always', authority, selection });
    },
  };
}
