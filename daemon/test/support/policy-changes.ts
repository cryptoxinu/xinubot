import type { TestContext } from 'node:test';
import type { GrantBody, Json, JsonObject, PolicyPendingAnswer } from '@xinu/proto';
import type { Host } from '../../src/host.ts';
import { FakeDevices } from './devices.ts';
import { type PolicyTest, policyStart } from './policy-start.ts';
import type { Signer } from './signer.ts';

export const SEND = '*/*/fixture_send.send';
export const setting = (value: Json, key = SEND): JsonObject => ({ kind: 'thing_setting', key, value });

export async function changesStart(
  t: TestContext,
  wire: (h: Host) => void = () => undefined,
  more: Pick<NonNullable<Parameters<typeof policyStart>[1]>, 'tools'> = {},
) {
  const devices = new FakeDevices();
  const p = devices.of(
    await policyStart(t, {
      ...more,
      wire(h) {
        devices.wire(h);
        wire(h);
      },
    }),
  );
  p.known(p.mail, 'sam@known.example');
  p.thread();
  return { p, devices };
}
export const stage = (p: PolicyTest, ...items: JsonObject[]): Promise<PolicyPendingAnswer> =>
  p.route('POST /policy/pending', { body: { items } });
/** The signature of the owner on a change, as the sheet shows it. */
export const confirm = (
  p: PolicyTest,
  a: Pick<PolicyPendingAnswer, 'pendingId' | 'diffDigest' | 'policyVersion'>,
  more: JsonObject = {},
  by?: Signer,
) => {
  const { pendingId, diffDigest, policyVersion } = a;
  const body = { kind: 'policy', pendingId, diffDigest, policyVersion, ...more };
  return p.signedRoute('POST /policy/confirm', body, by === undefined ? {} : { by });
};
export const itemOf = (p: PolicyTest, key: string): string | null => {
  const row = p.read((r) =>
    r.prepare("SELECT value FROM policy_items WHERE key = ? AND state = 'in_force'").get([key]),
  );
  return row === undefined ? null : String(row['value']);
};
export const waiting = (p: PolicyTest): { diff: string; tainted: number; origin: string }[] =>
  p
    .read((r) =>
      r.prepare("SELECT diff, tainted, origin FROM proposals WHERE state = 'open' ORDER BY id").all(),
    )
    .map((x) => ({
      diff: String(x['diff']),
      tainted: Number(x['tainted']),
      origin: String(x['origin']),
    }));
/** The grant that waits for a signature, as the daemon has minted it. */
export function waitingGrant(p: PolicyTest): GrantBody {
  const row = p.read((r) =>
    r.prepare("SELECT source FROM proposals WHERE state = 'open' AND target LIKE 'grant:%'").get(),
  );
  return (JSON.parse(String(row?.['source'])) as { body: GrantBody }).body;
}
