import type { ActionContent, HelperParams, VaultEnvelope, VaultWrap } from '@xinu/proto';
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
export type Given =
  | { fields: { name: string; value: string }[] }
  /** `isClear`: it said no, so it gave nothing. After any other end the answer may have been on its way. */
  | { refused: string; isClear: boolean };

/** The one call of `vault.release` in the daemon. */
export async function askHost(helper: Helper, w: Wish): Promise<Given> {
  const { content, envelope, hostWrap, authority, wrap, run, root, origin, isHeld } = w;
  try {
    const { fields } = await helper.call('vault.release', {
      ...{ content, payload: Buffer.from(w.payload).toString('base64'), envelope, run, origin, root },
      ...(authority === undefined ? {} : { authority }),
      ...(wrap === null ? {} : { wrap }),
      ...(authority !== undefined || hostWrap === null ? {} : { hostWrap }),
      ...(isHeld === undefined ? {} : { hold: true }),
    });
    return { fields };
  } catch (e) {
    const code = e instanceof XinuError ? e.code : '';
    return { refused: code, isClear: CLEAR.has(code) };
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
