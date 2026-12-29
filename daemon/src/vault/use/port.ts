import type { VaultUseShown, VaultWrap } from '@xinu/proto';
import type { Reader } from '../../engine/rows.ts';
import type { Action, Run } from '../../engine/types.ts';
import type { ToolResult } from '../../tools/types.ts';

/** What the policy, the gateway and the executor know of a use of the vault. */
export interface VaultUsePort {
  /** Whether this action uses something that the owner keeps. */
  isUse(a: Pick<Action, 'tool' | 'target'>): boolean;
  /** Before a card is drawn: Xinu Host makes the offer that the owner's device answers. Nothing for any other action. */
  beforeCard(actionId: string): Promise<void>;
  /** What the card shows. Null: there is no offer, so the use can only be refused. */
  shown(r: Reader, a: Pick<Action, 'id' | 'tool' | 'target'>): VaultUseShown | null;
  /** The owner has said yes, and their device sent the key. Throws when the use could not happen with it. */
  allowed(a: Pick<Action, 'id' | 'tool' | 'target'>, wrap: VaultWrap | undefined): void;
  /** Whether the work of this run may have been given a value, and still goes on. */
  holds(run: Pick<Run, 'id' | 'rootId'>): boolean;
  /** The same content without any value that this work was given. What cannot be looked at is held back. */
  scrub(run: Pick<Run, 'id' | 'rootId'>, content: ToolResult['content']): Promise<ToolResult['content']>;
}

declare module '../../host.ts' {
  interface PortMap {
    vaultUse: VaultUsePort;
  }
}
