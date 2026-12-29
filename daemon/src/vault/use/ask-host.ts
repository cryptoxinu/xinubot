import type { ActionContent, HelperParams, Receipt, VaultEnvelope, VaultWrap } from '@xinu/proto';
import type { RunOrigin } from '../../engine/origin.ts';
import { XinuError } from '../../errors.ts';
import type { Helper } from '../../helper/client.ts';

/** One request for a value, with all that Xinu Host judges it by. */
export interface Wish {
  content: ActionContent;
  payload: Uint8Array;
  envelope: VaultEnvelope;
  hostWrap: VaultWrap | null;
  /** The owner's yes to this very act. Without it, it goes by their "Always". */
  authority: HelperParams['vault.release']['authority'];
  /** The key of the item, which the owner's device sent with their yes. */
  wrap: VaultWrap | null;
  /** The run with which the work began, and its bot. */
  run: string;
  root: string;
  origin: RunOrigin;
  /** Nothing comes out: Xinu Host only looks for the values in this work again. */
  isHeld?: true;
}
/** `isClear`: it said no, so it gave nothing. After any other end the answer may have been on its way. */
export interface Refused {
  refused: string;
  isClear: boolean;
}
export type Given = { fields: { name: string; value: string }[] } | Refused;

const paramsOf = (w: Wish): HelperParams['vault.release'] => {
  const { content, envelope, hostWrap, authority, wrap, run, root, origin, isHeld } = w;
  return {
    ...{ content, payload: Buffer.from(w.payload).toString('base64'), envelope, run, origin, root },
    ...(authority === undefined ? {} : { authority }),
    ...(wrap === null ? {} : { wrap }),
    ...(authority !== undefined || hostWrap === null ? {} : { hostWrap }),
    ...(isHeld === undefined ? {} : { hold: true }),
  };
};
const refusedBy = (e: unknown, clear: ReadonlySet<string>): Refused => {
  const code = e instanceof XinuError ? e.code : '';
  return { refused: code, isClear: clear.has(code) };
};

/** The one call of `vault.release` in the daemon. */
export async function askHost(helper: Helper, w: Wish): Promise<Given> {
  try {
    const { fields } = await helper.call('vault.release', paramsOf(w));
    return { fields };
  } catch (e) {
    return refusedBy(e, CLEAR);
  }
}

/** Xinu Host puts the value into a text itself and hands it to Messages, so nothing of it comes here. */
export async function askHostToText(
  helper: Helper,
  w: Wish,
  text: { id: string; chat: string; standIn: string },
): Promise<{ receipt: Receipt } | Refused> {
  try {
    return { receipt: await helper.call('apple.messages.give', { use: paramsOf(w), ...text }) };
  } catch (e) {
    return refusedBy(e, BEFORE_TEXT);
  }
}

const CLEAR: ReadonlySet<string> = new Set([
  ...[
    'policy_blocked',
    'needs_approval',
    'approval_mismatch',
    'approval_expired',
    'bad_signature',
    'conflict',
  ],
  ...['device_revoked', 'stale_epoch', 'invalid_argument', 'not_found', 'unsupported', 'host_locked'],
  'vault_unavailable',
]);
/** Of a text `conflict` can say that it was handed over before, so that is no proof. */
const BEFORE_TEXT: ReadonlySet<string> = new Set(
  [...CLEAR, 'permission_missing'].filter((code) => code !== 'conflict'),
);
