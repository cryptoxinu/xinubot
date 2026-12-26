import assert from 'node:assert/strict';
import type { JsonObject } from '@xinu/proto';
import { canonicalJson, sha256Hex } from '@xinu/proto/signing';
import type { WholeDaemon } from './whole-daemon.ts';

/** Signs a body as the phone of the owner does and confirms it over HTTP. */
export async function sign(d: WholeDaemon, given: JsonObject): Promise<void> {
  const key = d.phone.approve ?? assert.fail('this phone cannot approve');
  const body = canonicalJson({
    ...{ v: 1, ...given, expiresAt: d.host.clock.now() + 60_000 },
    ...{ deviceId: d.phone.id, nonce: d.phone.nonce() },
    epoch: Number(d.rows("SELECT value FROM meta WHERE key = 'epoch'")[0]?.['value'] ?? 0),
  });
  await d.phone.change('POST', '/policy/confirm', {
    authority: { body, keyId: key.keyId, signature: key.sign(body) },
  });
}
export const choose = (d: WholeDaemon, value: JsonObject | string): Promise<JsonObject> =>
  d.phone.change('POST', '/policy/pending', {
    items: [{ kind: 'thing_setting', key: 'full_access', value }],
  });
/** The one signature: the sheet is shown, and what is signed is its digest. */
export async function turnOn(d: WholeDaemon): Promise<string> {
  const { fullAccess } = (await d.phone.call('GET', '/policy')) as { fullAccess: { manifest: string } };
  const shown = await choose(d, { choice: 'on', manifest: fullAccess.manifest });
  const { pendingId, diffDigest, policyVersion } = shown as Record<string, string | number>;
  assert.equal(sha256Hex(shown['diff'] as string), diffDigest);
  await sign(d, { kind: 'policy', pendingId, diffDigest, policyVersion } as JsonObject);
  return shown['diff'] as string;
}
