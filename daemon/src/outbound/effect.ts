import type { SendTarget } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import type { Reader } from '../engine/rows.ts';
import { type Action, EffectNotApplied, type EffectSpec } from '../engine/types.ts';
import { XinuError } from '../errors.ts';
import { sameJson } from '../policy/case.ts';
import type { AccountKind, Policy } from '../policy/types.ts';
import type { Store } from '../store/index.ts';
import type { Drafts } from '../voices/drafts.ts';
import type { Draft } from '../voices/types.ts';
import { SEND } from './facts.ts';
import { holdBytes, refusalOf, senderOf, waysOf } from './senders.ts';

const TIMEOUT_MS = 60_000;

/** The bytes of a draft: its text and, a blank line below, its signature block. */
export const bytesIn = (text: string, d: Pick<Draft, 'withSignature' | 'context'>): Uint8Array =>
  new TextEncoder().encode(
    d.withSignature && d.context.signature !== undefined ? `${text}\n\n${d.context.signature}` : text,
  );

/** What goes out is what the card shows, to the place that it shows (R-105). Throws otherwise. */
export function mustBeAsShown(r: Reader, drafts: Drafts, d: Draft, a: Action): void {
  const isSame = sha256Hex(bytesIn(drafts.textOf(r, d), d)) === a.payloadBlob && sameJson(d.target, a.target);
  if (!isSame) throw new XinuError('approval_mismatch', 'the card shows another message than was approved');
}

export function draftOfAction(r: Reader, drafts: Drafts, actionId: string): Draft {
  const row = r.prepare('SELECT id FROM drafts WHERE action_id = ?').get([actionId]);
  if (row === undefined) throw new XinuError('conflict', 'no draft stands behind this send');
  return drafts.read(r, String(row['id']));
}
export function accountRow(
  r: Reader,
  id: string,
): { id: string; kind: AccountKind; label: string; binding: number; state: string } {
  const row = r.prepare('SELECT id, kind, label, binding, state FROM accounts WHERE id = ?').get([id]);
  if (row === undefined) throw new XinuError('needs_sign_in', 'this account is not connected any more');
  const { kind, label, binding, state } = row;
  return {
    ...{ id, kind: String(kind), label: String(label), binding: Number(binding), state: String(state) },
  };
}

/** The one way in which a message leaves for somebody else, and the only call of a `Sender.send` (R-105). */
export function sendEffect(o: {
  store: () => Store;
  drafts: () => Drafts;
  policy: () => Pick<Policy, 'authority'>;
}): EffectSpec {
  const kindOf = (a: Action): AccountKind => o.store().readTx((r) => accountRow(r, a.account ?? '').kind);
  return {
    ...SEND,
    ...{ timeoutMs: TIMEOUT_MS, by: 'engine', send: true },
    async precheck(a) {
      const { kind, state } = o.store().readTx((r) => {
        mustBeAsShown(r, o.drafts(), draftOfAction(r, o.drafts(), a.id), a);
        return accountRow(r, a.account ?? '');
      });
      if (state !== 'ok') throw new XinuError('needs_sign_in', 'this account needs you to sign in again');
      const ways = waysOf(kind);
      const target = a.target as unknown as SendTarget;
      const refusal = refusalOf(ways === null ? 'unsupported' : ((await ways.canSend?.(target)) ?? 'ok'));
      if (refusal !== null) throw refusal;
      const live = (await ways?.liveTarget?.(target)) ?? target;
      if (!sameJson(live, a.target))
        throw new XinuError('approval_mismatch', 'who gets this has changed since it was approved');
    },
    still: (r, a) => senderOf(accountRow(r, a.account ?? '').kind)?.mayLeave?.(r, a),
    async run(a, key, signal, payload) {
      const sender = senderOf(kindOf(a));
      if (sender === null) throw new EffectNotApplied('nobody can send there');
      holdBytes(a, payload);
      return sender.send(a, key, o.policy().authority(a.id), signal);
    },
    async lookup(a) {
      const found = await senderOf(kindOf(a))?.readBack?.(a);
      // That a service does not show it is no proof that it did not take it.
      return found === undefined || found === null ? 'unknown' : 'applied';
    },
  };
}
